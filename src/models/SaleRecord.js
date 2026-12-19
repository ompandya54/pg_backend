import mongoose from "mongoose";

/**
 * Bill numbers follow mobile `<DD><MM><seq>` (daily reset, IST by default).
 * items[].taxRate and taxRate are DECIMALS (0..1). itemCount/khataDueAmount are
 * denormalised at write time so list endpoints never read items[].
 */
const saleItemSchema = new mongoose.Schema(
  {
    productId: { type: String, default: null },
    variantId: { type: String, default: null },
    name: { type: String, required: true },
    variantName: { type: String, default: null },
    category: { type: String, default: "" },
    subCategory: { type: String, default: "" },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    costPrice: { type: Number, default: null },
    notes: { type: String, default: null },
    taxRate: { type: Number, default: null },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const splitSchema = new mongoose.Schema(
  { mode: { type: String, required: true }, amount: { type: Number, required: true, min: 0 } },
  { _id: false }
);

// Lightweight receipt snapshot (never includes logoBase64).
const shopSnapshotSchema = new mongoose.Schema(
  {
    name: { type: String, default: "" },
    address: { type: String, default: "" },
    phone: { type: String, default: "" },
    gstNumber: { type: String, default: "" },
    footerMessage: { type: String, default: "" },
    currencySymbol: { type: String, default: "₹" },
    splitGstCgstSgst: { type: Boolean, default: true },
    taxLabel: { type: String, default: "GST" },
    taxIdLabel: { type: String, default: "GSTIN" },
  },
  { _id: false }
);

const saleRecordSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, default: undefined },
    billNumber: { type: String, required: true },
    billDate: { type: String, required: true },
    date: { type: Date, required: true, default: Date.now },
    customerName: { type: String, default: "Walk-in Customer", trim: true },
    customerPhone: { type: String, default: "", trim: true },
    items: { type: [saleItemSchema], default: [] },
    itemCount: { type: Number, default: 0 },
    subtotal: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    taxRate: { type: Number, default: 0, min: 0 },
    taxLabel: { type: String, default: "GST" },
    taxInclusive: { type: Boolean, default: false },
    taxAmount: { type: Number, default: 0, min: 0 },
    packagingCharge: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    paymentMode: { type: String, default: "Cash" },
    splitPayments: { type: [splitSchema], default: undefined },
    khataDueAmount: { type: Number, default: 0 },
    tableOrToken: { type: String, default: null },
    orderChannel: { type: String, enum: ["direct", "takeaway", "swiggy", "zomato"], default: "direct" },
    externalOrderId: { type: String, default: "", trim: true },
    shop: { type: shopSnapshotSchema, default: () => ({}) },
  },
  { timestamps: true }
);

saleRecordSchema.index({ shopId: 1, billNumber: 1 }, { unique: true });
saleRecordSchema.index({ shopId: 1, date: -1 });
saleRecordSchema.index({ shopId: 1, billDate: -1, paymentMode: 1 });
saleRecordSchema.index({ shopId: 1, customerPhone: 1 }, { sparse: true });
saleRecordSchema.index(
  { shopId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);
saleRecordSchema.index({ shopId: 1, updatedAt: 1 });

export default mongoose.model("SaleRecord", saleRecordSchema);
