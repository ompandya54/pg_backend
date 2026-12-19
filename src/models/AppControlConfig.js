import mongoose from "mongoose";

/** Singleton (key = "app_control"). Defaults mirror mobile AppConstants. */
const appControlConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "app_control" },
    min_app_version: { type: String, default: "1.0.0" },
    latest_app_version: { type: String, default: "1.0.0" },
    is_maintenance_mode: { type: Boolean, default: false },
    maintenance_message: { type: String, default: "" },
    is_announcement_active: { type: Boolean, default: false },
    announcement_title: { type: String, default: "" },
    announcement_message: { type: String, default: "" },
    support_phone_number: { type: String, default: "+917016653952" },
    admin_upi_id: { type: String, default: "growoora@postbank" },
    paypal_me_handle: { type: String, default: "printigopos" },
    monthly_price: { type: Number, default: 149 },
    monthly_original_price: { type: Number, default: 300 },
    yearly_price: { type: Number, default: 1499 },
    yearly_original_price: { type: Number, default: 3000 },
    lifetime_price: { type: Number, default: 19999 },
    lifetime_original_price: { type: Number, default: 39999 },
    printer_price: { type: Number, default: 2000 },
    monthly_price_usd: { type: Number, default: 15 },
    monthly_original_price_usd: { type: Number, default: 29 },
    yearly_price_usd: { type: Number, default: 119 },
    yearly_original_price_usd: { type: Number, default: 249 },
    lifetime_price_usd: { type: Number, default: 399 },
    lifetime_original_price_usd: { type: Number, default: 799 },
    default_trial_days: { type: Number, default: 7, min: 0, max: 365 },
  },
  { timestamps: true }
);

export const APP_CONTROL_KEY = "app_control";

export default mongoose.model("AppControlConfig", appControlConfigSchema);
