import crypto from "crypto";
import { UserLicense, TrialClaim, User } from "../models/index.js";
import { isLifetime } from "../models/UserLicense.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { getAppControl } from "./configService.js";

const DAY_MS = 86400000;

/** Fields a merchant may see (never audit_log / deletion_reason). */
export const MERCHANT_LICENSE_FIELDS =
  "userId owner_name email phone_number shop_name address plan_type trial_days subscription_expires_at " +
  "is_active app_version country_code last_active_at personal_notice personal_notice_at " +
  "deletion_requested_at deletion_scheduled_for createdAt";

export function isLicenseExpired(lic) {
  if (!lic || isLifetime(lic)) return false;
  return Date.now() > new Date(lic.subscription_expires_at).getTime();
}

export function emailHash(email) {
  return crypto.createHash("sha256").update(String(email || "").trim().toLowerCase()).digest("hex");
}

function toMerchantDto(lic) {
  const { _id, __v, userId, createdAt, updatedAt, audit_log, deletion_reason, ...rest } = lic;
  return { uid: String(userId), ...rest, created_at: createdAt, serverTime: new Date().toISOString() };
}

/* ---------------------- tiny in-memory state cache ---------------------- */

const STATE_TTL_MS = 30 * 1000;
const STATE_MAX = 5000;
const stateCache = new Map();

export function invalidateLicense(userId) {
  stateCache.delete(String(userId));
}

/** Minimal license state for licenseMiddleware (cached 30s per user). */
export async function getLicenseState(user) {
  const key = String(user._id);
  const hit = stateCache.get(key);
  if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.value;

  let lic = await UserLicense.findOne({ userId: user._id })
    .select("is_active plan_type subscription_expires_at server_seen_at")
    .lean();
  if (!lic) lic = await ensureLicense(user);

  const value = {
    is_active: lic.is_active,
    plan_type: lic.plan_type,
    subscription_expires_at: lic.subscription_expires_at,
    server_seen_at: lic.server_seen_at,
  };
  if (stateCache.size >= STATE_MAX) stateCache.delete(stateCache.keys().next().value);
  stateCache.set(key, { at: Date.now(), value });
  return value;
}

/* ------------------------------ lifecycle ------------------------------ */

/**
 * Creates the license on first use. Trial is granted only if no TrialClaim
 * exists for this user id, email hash or device hash (claims survive purges).
 */
export async function ensureLicense(user, { deviceHash, shopName } = {}) {
  const existing = await UserLicense.findOne({ userId: user._id }).select(MERCHANT_LICENSE_FIELDS).lean();
  if (existing) return existing;

  const cfg = await getAppControl();
  const eHash = emailHash(user.email);
  const or = [{ userId: user._id }, { emailHash: eHash }];
  if (deviceHash) or.push({ deviceHash });

  let trialDays = Number(cfg.default_trial_days ?? 7);
  const prior = await TrialClaim.findOne({ $or: or }).select("userId").lean();
  if (prior && String(prior.userId) !== String(user._id)) {
    trialDays = 0;
  } else if (!prior) {
    try {
      await TrialClaim.create({ userId: user._id, emailHash: eHash, deviceHash: deviceHash || undefined });
    } catch (err) {
      // A concurrent claim for the SAME user is fine; any other key collision means "already claimed".
      if (err?.code !== 11000 || !err.keyPattern?.userId) {
        if (err?.code === 11000) trialDays = 0;
        else throw err;
      }
    }
  }

  const now = new Date();
  return UserLicense.findOneAndUpdate(
    { userId: user._id },
    {
      $setOnInsert: {
        userId: user._id,
        email: user.email,
        owner_name: user.name || "",
        shop_name: shopName || "",
        plan_type: "trial",
        trial_days: trialDays,
        subscription_expires_at: new Date(now.getTime() + trialDays * DAY_MS),
        last_active_at: now,
        server_seen_at: now,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, projection: MERCHANT_LICENSE_FIELDS }
  ).lean();
}

async function loadUserOr404(userId) {
  const user = await User.findById(userId).select("_id email name").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  return user;
}

export async function getMyLicense(user) {
  let lic = await UserLicense.findOne({ userId: user._id }).select(MERCHANT_LICENSE_FIELDS).lean();
  if (!lic) lic = await ensureLicense(user);
  return toMerchantDto(lic);
}

const pingSchema = {
  app_version: t.str(20, { alias: ["appVersion"] }),
  country_code: t.str(3, { upper: true, pattern: /^[A-Z]{2,3}$/, alias: ["countryCode"] }),
  device_hash: t.str(128, { alias: ["deviceHash"] }),
};

/** Heartbeat: server_seen_at is ALWAYS server time; country_code is write-once. */
export async function ping(user, body) {
  const input = pick(body, pingSchema, { partial: true });
  const now = new Date();
  const set = { last_active_at: now, server_seen_at: now };
  if (input.app_version) set.app_version = { $literal: input.app_version };
  if (input.country_code) {
    set.country_code = {
      $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$country_code", ""] } }, 0] }, "$country_code", input.country_code],
    };
  }

  let lic = await UserLicense.findOneAndUpdate({ userId: user._id }, [{ $set: set }], {
    updatePipeline: true,
    returnDocument: "after",
    projection: "is_active subscription_expires_at plan_type",
  }).lean();
  if (!lic) {
    await ensureLicense(user, { deviceHash: input.device_hash });
    lic = await UserLicense.findOneAndUpdate({ userId: user._id }, [{ $set: set }], {
      updatePipeline: true,
      returnDocument: "after",
      projection: "is_active subscription_expires_at plan_type",
    }).lean();
  }
  invalidateLicense(user._id);
  return {
    serverTime: now.toISOString(),
    is_active: lic.is_active,
    subscription_expires_at: lic.subscription_expires_at,
    plan_type: lic.plan_type,
  };
}

const profileSchema = {
  owner_name: t.str(100, { alias: ["ownerName"] }),
  phone_number: t.str(20, { alias: ["phoneNumber"] }),
  shop_name: t.str(100, { alias: ["shopName"] }),
  address: t.str(300),
};

export async function updateProfile(user, body) {
  const update = pick(body, profileSchema, { partial: true });
  if (!Object.keys(update).length) throw new AppError(400, "VALIDATION_ERROR", "No profile fields provided");
  await ensureLicense(user);
  const lic = await UserLicense.findOneAndUpdate(
    { userId: user._id },
    { $set: update },
    { returnDocument: "after", projection: MERCHANT_LICENSE_FIELDS }
  ).lean();
  return toMerchantDto(lic);
}

export async function requestDeletion(user, body) {
  const { reason = "" } = pick(body, { reason: t.str(500, { alias: ["deletion_reason"] }) }, { partial: true });
  await ensureLicense(user);
  const now = new Date();
  const scheduled = new Date(now.getTime() + 30 * DAY_MS);
  const lic =
    (await UserLicense.findOneAndUpdate(
      { userId: user._id, deletion_scheduled_for: null },
      {
        $set: { deletion_requested_at: now, deletion_scheduled_for: scheduled, deletion_reason: reason },
        $push: { audit_log: { message: `Deletion requested (scheduled ${scheduled.toISOString().slice(0, 10)})`, at: now } },
      },
      { returnDocument: "after", projection: MERCHANT_LICENSE_FIELDS }
    ).lean()) || (await UserLicense.findOne({ userId: user._id }).select(MERCHANT_LICENSE_FIELDS).lean());
  return toMerchantDto(lic);
}

export async function cancelDeletion(user) {
  await ensureLicense(user);
  const now = new Date();
  const lic =
    (await UserLicense.findOneAndUpdate(
      { userId: user._id, deletion_scheduled_for: { $ne: null } },
      {
        $set: { deletion_requested_at: null, deletion_scheduled_for: null, deletion_reason: "" },
        $push: { audit_log: { message: "Deletion request cancelled", at: now } },
      },
      { returnDocument: "after", projection: MERCHANT_LICENSE_FIELDS }
    ).lean()) || (await UserLicense.findOne({ userId: user._id }).select(MERCHANT_LICENSE_FIELDS).lean());
  return toMerchantDto(lic);
}

export { loadUserOr404 };
