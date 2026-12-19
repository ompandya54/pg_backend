import mongoose from "mongoose";

/**
 * Replaces Firestore `users/{uid}`. Snake_case field names are kept on purpose
 * so the mobile `UserLicense.fromMap` can consume responses unchanged.
 * `subscription_expires_at.year >= 2090` or plan_type "lifetime" = lifetime.
 */
const auditSchema = new mongoose.Schema(
  { message: { type: String, maxlength: 300 }, at: { type: Date, default: Date.now } },
  { _id: false }
);

const userLicenseSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    owner_name: { type: String, default: "", maxlength: 100 },
    email: { type: String, default: "", lowercase: true, maxlength: 254 },
    phone_number: { type: String, default: "", maxlength: 20 },
    shop_name: { type: String, default: "", maxlength: 100 },
    address: { type: String, default: "", maxlength: 300 },
    plan_type: { type: String, enum: ["trial", "monthly", "yearly", "lifetime"], default: "trial" },
    trial_days: { type: Number, default: 7, min: 0 },
    subscription_expires_at: { type: Date, required: true },
    is_active: { type: Boolean, default: true },
    app_version: { type: String, default: "", maxlength: 20 },
    // Write-once for merchants (set on first ping, never overwritten by merchant APIs).
    country_code: { type: String, default: "", uppercase: true, maxlength: 3 },
    last_active_at: { type: Date, default: Date.now },
    server_seen_at: { type: Date, default: Date.now },
    personal_notice: { type: String, default: "", maxlength: 1000 },
    personal_notice_at: { type: Date, default: null },
    deletion_requested_at: { type: Date, default: null },
    deletion_scheduled_for: { type: Date, default: null },
    deletion_reason: { type: String, default: "", maxlength: 500 },
    // Append-only ($push only). Never returned by merchant or list APIs.
    audit_log: { type: [auditSchema], default: [], select: false },
  },
  { timestamps: true }
);

userLicenseSchema.index({ plan_type: 1, subscription_expires_at: 1 });
userLicenseSchema.index({ is_active: 1 });
userLicenseSchema.index({ deletion_scheduled_for: 1 }, { sparse: true });
userLicenseSchema.index({ country_code: 1 });
userLicenseSchema.index({ createdAt: -1 });

export const LIFETIME_EXPIRY = new Date("2099-12-31T23:59:59.000Z");

export function isLifetime(lic) {
  return lic?.plan_type === "lifetime" || new Date(lic?.subscription_expires_at).getUTCFullYear() >= 2090;
}

export default mongoose.model("UserLicense", userLicenseSchema);
