import mongoose from "mongoose";

export const TXN_KEY_PATTERN = /^[A-Z0-9]{6,40}$/;

export function normalizeTxnReference(txn) {
  return String(txn || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const paymentRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    owner_name: { type: String, default: "", maxlength: 100 },
    shop_name: { type: String, default: "", maxlength: 100 },
    phone_number: { type: String, default: "", maxlength: 20 },
    country_code: { type: String, default: "", uppercase: true, maxlength: 3 },
    plan_type: { type: String, enum: ["monthly", "yearly", "lifetime"], required: true },
    plan_title: { type: String, default: "", maxlength: 60 },
    currency: { type: String, enum: ["INR", "USD"], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    payment_method: { type: String, enum: ["upi", "paypal"], required: true },
    txn_reference: { type: String, required: true, maxlength: 64 },
    txn_reference_key: { type: String, required: true, unique: true, match: TXN_KEY_PATTERN },
    include_printer: { type: Boolean, default: false },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    rejection_reason: { type: String, default: "", maxlength: 300 },
    reviewed_at: { type: Date, default: null },
    reviewed_by: { type: mongoose.Schema.Types.ObjectId, default: null },
  },
  { timestamps: true }
);

paymentRequestSchema.index({ userId: 1, createdAt: -1 });
paymentRequestSchema.index({ status: 1, createdAt: -1 });

export default mongoose.model("PaymentRequest", paymentRequestSchema);
