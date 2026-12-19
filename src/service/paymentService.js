import { PaymentRequest } from "../models/index.js";
import { TXN_KEY_PATTERN, normalizeTxnReference } from "../models/PaymentRequest.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { parseLimit, applyDescCursor, pageOf, toDto } from "../utils/queryHelper.js";

export const PAYMENT_FIELDS =
  "plan_type plan_title currency amount payment_method txn_reference include_printer status rejection_reason reviewed_at createdAt";

const requestSchema = {
  owner_name: t.str(100, { alias: ["ownerName"] }),
  shop_name: t.str(100, { alias: ["shopName"] }),
  phone_number: t.str(20, { alias: ["phoneNumber"] }),
  country_code: t.str(3, { upper: true, alias: ["countryCode"] }),
  plan_type: t.enum(["monthly", "yearly", "lifetime"], { required: true, lower: true, alias: ["planType"] }),
  plan_title: t.str(60, { alias: ["planTitle"] }),
  currency: t.enum(["INR", "USD"], { required: true }),
  amount: t.num({ gt: 0, max: 10_000_000, required: true }),
  payment_method: t.enum(["upi", "paypal"], { required: true, lower: true, alias: ["paymentMethod"] }),
  txn_reference: t.str(64, { required: true, alias: ["txnReference"] }),
  include_printer: t.bool({ default: false, alias: ["includePrinter"] }),
};

const dto = (r) => {
  const { createdAt, userId, ...rest } = toDto(r);
  return { ...rest, created_at: createdAt };
};

/** Status is always forced to "pending"; duplicate normalized txn reference → 409 DUPLICATE_TXN_REF. */
export async function createPaymentRequest(user, body) {
  const input = pick(body, requestSchema);
  const key = normalizeTxnReference(input.txn_reference);
  if (!TXN_KEY_PATTERN.test(key)) {
    throw new AppError(400, "INVALID_TXN_REF", "Transaction reference must be 6-40 letters/digits");
  }
  try {
    const created = await PaymentRequest.create({
      ...input,
      userId: user._id,
      txn_reference_key: key,
      status: "pending",
      rejection_reason: "",
      reviewed_at: null,
      reviewed_by: null,
    });
    const obj = created.toObject();
    return dto({ _id: obj._id, ...Object.fromEntries(PAYMENT_FIELDS.split(" ").map((f) => [f, obj[f]])) });
  } catch (err) {
    if (err?.code === 11000 && err.keyPattern?.txn_reference_key) {
      throw new AppError(409, "DUPLICATE_TXN_REF", "This transaction reference has already been submitted");
    }
    throw err;
  }
}

export async function getLatestRequest(user) {
  const row = await PaymentRequest.findOne({ userId: user._id }).select(PAYMENT_FIELDS).sort({ createdAt: -1 }).lean();
  return row ? dto(row) : null;
}

export async function listMyRequests(user, q = {}) {
  const limit = parseLimit(q.limit, 20, 100);
  const query = applyDescCursor({ userId: user._id }, "createdAt", q.cursor);
  const rows = await PaymentRequest.find(query).select(PAYMENT_FIELDS).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  return pageOf(rows, limit, "createdAt", dto);
}
