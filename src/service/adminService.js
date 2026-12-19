import { User, UserLicense, PaymentRequest, ShopProfile } from "../models/index.js";
import { LIFETIME_EXPIRY, isLifetime } from "../models/UserLicense.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { parseLimit, parseBool, searchRegex, isObjectId, applyDescCursor, pageOf, toDto } from "../utils/queryHelper.js";
import { ensureLicense, invalidateLicense } from "./licenseService.js";
import { wipeAccountData } from "./accountService.js";

const DAY_MS = 86400000;
const PLAN_DAYS = { monthly: 30, yearly: 365 };
const LIST_LICENSE_PROJECTION = "-audit_log -deletion_reason -__v";

function assertId(id, label = "id") {
  if (!isObjectId(id)) throw new AppError(400, "INVALID_ID", `Invalid ${label}`);
}

/* -------------------------------- stats -------------------------------- */

export async function getStats() {
  const now = new Date();
  const soon = new Date(now.getTime() + 5 * DAY_MS);
  const notLifetime = { plan_type: { $ne: "lifetime" }, subscription_expires_at: { $lt: new Date("2090-01-01") } };
  const [totalUsers, activePaid, trial, expiringSoon, pendingPayments, pendingDeletions] = await Promise.all([
    User.countDocuments({ role: { $ne: "admin" } }),
    UserLicense.countDocuments({
      is_active: true,
      $or: [{ plan_type: "lifetime" }, { plan_type: { $in: ["monthly", "yearly"] }, subscription_expires_at: { $gt: now } }],
    }),
    UserLicense.countDocuments({ plan_type: "trial", subscription_expires_at: { $gt: now } }),
    UserLicense.countDocuments({ ...notLifetime, subscription_expires_at: { $gt: now, $lte: soon } }),
    PaymentRequest.countDocuments({ status: "pending" }),
    UserLicense.countDocuments({ deletion_scheduled_for: { $ne: null } }),
  ]);
  return { totalUsers, activePaid, trial, expiringSoon, pendingPayments, pendingDeletions, serverTime: now.toISOString() };
}

/* -------------------------------- users -------------------------------- */

export async function listUsers(q = {}) {
  const query = {};
  if (q.plan_type) query.plan_type = String(q.plan_type);
  if (q.is_active !== undefined && q.is_active !== "") query.is_active = parseBool(q.is_active);
  if (q.country_code) query.country_code = String(q.country_code).toUpperCase();
  if (parseBool(q.pendingDeletion)) query.deletion_scheduled_for = { $ne: null };
  if (parseBool(q.expired)) query.subscription_expires_at = { $lt: new Date() };
  const rx = searchRegex(q.search);
  if (rx) query.$or = [{ email: rx }, { shop_name: rx }, { owner_name: rx }, { phone_number: rx }];

  const limit = parseLimit(q.limit, 50, 200);
  applyDescCursor(query, "createdAt", q.cursor);
  const rows = await UserLicense.find(query).select(LIST_LICENSE_PROJECTION).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  return pageOf(rows, limit, "createdAt", (r) => ({ ...toDto(r), userId: String(r.userId) }));
}

/** Full detail (the ONLY endpoint returning audit_log / deletion_reason). */
export async function getUserDetail(userId) {
  assertId(userId, "userId");
  const [user, license, shop, payments] = await Promise.all([
    User.findById(userId).select("name email avatar role authProvider isVerified isActive createdAt").lean(),
    UserLicense.findOne({ userId }).select("+audit_log -__v").lean(),
    ShopProfile.findOne({ shopId: userId }).select("name phone address countryCode currencyCode updatedAt").lean(),
    PaymentRequest.find({ userId }).select("-__v -userId").sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  return {
    user: toDto(user),
    license: license ? { ...toDto(license), userId: String(license.userId) } : null,
    shop: shop ? toDto(shop) : null,
    payments: payments.map((p) => toDto(p)),
  };
}

const licenseUpdateSchema = {
  plan_type: t.enum(["trial", "monthly", "yearly", "lifetime"], { lower: true }),
  subscription_expires_at: t.date(),
  extend_days: t.int({ min: -3650, max: 3650 }),
  trial_days: t.int({ min: 0, max: 365 }),
  is_active: t.bool(),
  personal_notice: t.str(1000),
};

export async function updateUserLicense(userId, body, admin) {
  assertId(userId, "userId");
  const input = pick(body, licenseUpdateSchema, { partial: true });
  if (!Object.keys(input).length) throw new AppError(400, "VALIDATION_ERROR", "No license fields provided");

  const user = await User.findById(userId).select("_id email name").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  const current = await ensureLicense(user);

  const now = new Date();
  const set = {};
  const notes = [];
  if (input.plan_type) {
    set.plan_type = input.plan_type;
    notes.push(`plan → ${input.plan_type}`);
    if (input.plan_type === "lifetime") set.subscription_expires_at = LIFETIME_EXPIRY;
  }
  if (input.subscription_expires_at) {
    set.subscription_expires_at = input.subscription_expires_at;
    notes.push(`expiry → ${input.subscription_expires_at.toISOString().slice(0, 10)}`);
  }
  if (input.extend_days) {
    const base = Math.max(now.getTime(), new Date(set.subscription_expires_at || current.subscription_expires_at).getTime());
    set.subscription_expires_at = new Date(base + input.extend_days * DAY_MS);
    notes.push(`extended ${input.extend_days}d`);
  }
  if (input.trial_days !== undefined) set.trial_days = input.trial_days;
  if (input.is_active !== undefined) {
    set.is_active = input.is_active;
    notes.push(input.is_active ? "unsuspended" : "suspended");
  }
  if (input.personal_notice !== undefined) {
    set.personal_notice = input.personal_notice;
    set.personal_notice_at = input.personal_notice ? now : null;
    notes.push("notice updated");
  }

  const lic = await UserLicense.findOneAndUpdate(
    { userId },
    { $set: set, $push: { audit_log: { message: `Admin ${admin?.email || ""}: ${notes.join(", ") || "updated"}`.slice(0, 300), at: now } } },
    { returnDocument: "after", runValidators: true, projection: LIST_LICENSE_PROJECTION }
  ).lean();
  invalidateLicense(userId);
  return { ...toDto(lic), userId: String(lic.userId) };
}

/* ------------------------------ payments ------------------------------ */

export async function listPayments(q = {}) {
  const query = {};
  if (["pending", "approved", "rejected"].includes(q.status)) query.status = q.status;
  if (q.userId && isObjectId(q.userId)) query.userId = q.userId;
  const limit = parseLimit(q.limit, 50, 200);
  applyDescCursor(query, "createdAt", q.cursor);
  const rows = await PaymentRequest.find(query).select("-__v").sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  return pageOf(rows, limit, "createdAt", (r) => ({ ...toDto(r), userId: String(r.userId) }));
}

/**
 * Atomic pending → approved transition is the idempotency gate: only the call
 * that wins it extends the license, so double-clicks can never double-extend.
 * The extension itself is a single pipeline update (max(now, expiry) + days).
 */
export async function approvePayment(paymentId, admin) {
  assertId(paymentId, "payment id");
  const now = new Date();
  const payment = await PaymentRequest.findOneAndUpdate(
    { _id: paymentId, status: "pending" },
    { $set: { status: "approved", reviewed_at: now, reviewed_by: admin._id, rejection_reason: "" } },
    { returnDocument: "after" }
  ).lean();

  if (!payment) {
    const existing = await PaymentRequest.findById(paymentId).select("status userId").lean();
    if (!existing) throw new AppError(404, "NOT_FOUND", "Payment request not found");
    if (existing.status === "approved") {
      const lic = await UserLicense.findOne({ userId: existing.userId }).select("plan_type subscription_expires_at is_active").lean();
      return { alreadyProcessed: true, payment: { id: paymentId, status: "approved" }, license: lic ? toDto(lic) : null };
    }
    throw new AppError(409, "ALREADY_PROCESSED", `Payment request already ${existing.status}`);
  }

  try {
    const user = await User.findById(payment.userId).select("_id email name").lean();
    if (!user) throw new AppError(404, "NOT_FOUND", "User for this payment no longer exists");
    await ensureLicense(user);

    const message = `Payment ${payment.txn_reference_key} approved: ${payment.plan_type} (${payment.currency} ${payment.amount})`;
    const audit = { $concatArrays: [{ $ifNull: ["$audit_log", []] }, [{ message: { $literal: message }, at: now }]] };
    const isLife = { $or: [{ $eq: ["$plan_type", "lifetime"] }, { $gte: [{ $year: "$subscription_expires_at" }, 2090] }] };
    const stage =
      payment.plan_type === "lifetime"
        ? { plan_type: "lifetime", subscription_expires_at: LIFETIME_EXPIRY, is_active: true, audit_log: audit }
        : {
            plan_type: { $cond: [isLife, "$plan_type", payment.plan_type] },
            subscription_expires_at: {
              $cond: [
                isLife,
                "$subscription_expires_at",
                { $add: [{ $max: [{ $ifNull: ["$subscription_expires_at", now] }, now] }, PLAN_DAYS[payment.plan_type] * DAY_MS] },
              ],
            },
            is_active: true,
            audit_log: audit,
          };

    const lic = await UserLicense.findOneAndUpdate({ userId: payment.userId }, [{ $set: stage }], {
      updatePipeline: true,
      returnDocument: "after",
      projection: "plan_type subscription_expires_at is_active",
    }).lean();
    invalidateLicense(payment.userId);
    return { alreadyProcessed: false, payment: { id: String(payment._id), status: "approved", reviewed_at: now }, license: toDto(lic) };
  } catch (err) {
    // Compensate so the admin can retry.
    await PaymentRequest.updateOne({ _id: payment._id, status: "approved" }, { $set: { status: "pending", reviewed_at: null, reviewed_by: null } });
    throw err;
  }
}

export async function rejectPayment(paymentId, body, admin) {
  assertId(paymentId, "payment id");
  const { rejection_reason = "" } = pick(body, { rejection_reason: t.str(300, { alias: ["reason"] }) }, { partial: true });
  const payment = await PaymentRequest.findOneAndUpdate(
    { _id: paymentId, status: "pending" },
    { $set: { status: "rejected", rejection_reason, reviewed_at: new Date(), reviewed_by: admin._id } },
    { returnDocument: "after", projection: "status rejection_reason reviewed_at" }
  ).lean();
  if (!payment) {
    const existing = await PaymentRequest.findById(paymentId).select("status").lean();
    if (!existing) throw new AppError(404, "NOT_FOUND", "Payment request not found");
    throw new AppError(409, "ALREADY_PROCESSED", `Payment request already ${existing.status}`);
  }
  return toDto(payment);
}

/* ------------------------------ deletions ------------------------------ */

export async function listDeletions(q = {}) {
  const limit = parseLimit(q.limit, 50, 200);
  const rows = await UserLicense.find({ deletion_scheduled_for: { $ne: null } })
    .select("userId email owner_name shop_name deletion_requested_at deletion_scheduled_for deletion_reason")
    .sort({ deletion_scheduled_for: 1 })
    .limit(limit)
    .lean();
  const now = Date.now();
  return rows.map((r) => ({ ...toDto(r), userId: String(r.userId), isDue: new Date(r.deletion_scheduled_for).getTime() <= now }));
}

/**
 * Permanently deletes the user and all shop data. TrialClaim is intentionally
 * KEPT (anti-abuse); payment requests are kept for accounting but stripped of PII.
 */
export async function purgeUser(userId, admin) {
  assertId(userId, "userId");
  const user = await User.findById(userId).select("_id role").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  if (user.role === "admin") throw new AppError(403, "FORBIDDEN", "Admin accounts cannot be purged");
  if (String(admin?._id) === String(userId)) throw new AppError(403, "FORBIDDEN", "You cannot purge yourself");

  return { purged: true, ...(await wipeAccountData(user._id)) };
}

export { isLifetime };
