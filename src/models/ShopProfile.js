import mongoose from "mongoose";

/**
 * NOTE: taxRate is a DECIMAL (0..1, e.g. 0.05 = 5%) to match mobile ShopProfile.
 * lastBillDateKey/lastBillSequence drive the daily `<DD><MM><seq>` bill counter.
 */
const shopProfileSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    name: { type: String, default: "My Store", trim: true },
    address: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true },
    footerMessage: { type: String, default: "Thank you for shopping with us! Visit again.", trim: true },
    gstNumber: { type: String, default: "", trim: true },
    taxRate: { type: Number, default: 0, min: 0, max: 1 },
    taxLabel: { type: String, default: "GST", trim: true },
    taxIdLabel: { type: String, default: "GSTIN", trim: true },
    taxInclusive: { type: Boolean, default: true },
    splitGstCgstSgst: { type: Boolean, default: true },
    currencySymbol: { type: String, default: "₹", trim: true },
    printerCurrencySymbol: { type: String, default: "Rs.", trim: true },
    currencyCode: { type: String, default: "INR", trim: true },
    countryCode: { type: String, default: "IN", trim: true },
    dialCode: { type: String, default: "91", trim: true },
    locale: { type: String, default: "en-IN", trim: true },
    useLocalTimezone: { type: Boolean, default: false },
    logoPath: { type: String, default: "" },
    logoBase64: { type: String, default: null },
    upiId: { type: String, default: "", trim: true },
    socialHandle: { type: String, default: "", trim: true },
    // Receipt / print settings
    showOrderTokenSlip: { type: Boolean, default: false },
    kitchenSlipMode: { type: String, enum: ["combined", "separate"], default: "combined" },
    showUpiQrCode: { type: Boolean, default: true },
    showBillBarcode: { type: Boolean, default: false },
    showGstDetails: { type: Boolean, default: false },
    showCustomerInfo: { type: Boolean, default: true },
    showStoreLogo: { type: Boolean, default: true },
    showStoreName: { type: Boolean, default: true },
    receiptTemplate: { type: String, enum: ["modern", "classic", "cafe"], default: "modern" },
    paperSize: { type: String, enum: ["58mm", "80mm"], default: "58mm" },
    // Defaults & billing counters
    defaultCustomerName: { type: String, default: "Walk-in Customer", trim: true },
    defaultCustomerPhone: { type: String, default: "", trim: true },
    stockPolicy: { type: String, enum: ["block", "warn"], default: "block" },
    lastBillDateKey: { type: String, default: "" },
    lastBillSequence: { type: Number, default: 0 },
    // UrbanPiper aggregator (Swiggy / Zomato)
    swiggyEnabled: { type: Boolean, default: false },
    swiggyOutletId: { type: String, default: "", trim: true },
    zomatoEnabled: { type: Boolean, default: false },
    zomatoOutletId: { type: String, default: "", trim: true },
    urbanPiperLocationId: { type: String, default: "", trim: true },
    defaultPackagingCharge: { type: Number, default: 0, min: 0 },
    chargesTaxExcluded: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Webhook store lookups.
shopProfileSchema.index({ urbanPiperLocationId: 1 }, { sparse: true });
shopProfileSchema.index({ swiggyOutletId: 1 }, { sparse: true });
shopProfileSchema.index({ zomatoOutletId: 1 }, { sparse: true });

export default mongoose.model("ShopProfile", shopProfileSchema);
