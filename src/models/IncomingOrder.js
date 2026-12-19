import mongoose from "mongoose";

const incomingItemSchema = new mongoose.Schema(
  {
    productId: { type: String, default: null },
    variantId: { type: String, default: null },
    name: { type: String, required: true },
    variantName: { type: String, default: null },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const incomingOrderSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    channel: { type: String, enum: ["swiggy", "zomato"], required: true },
    externalOrderId: { type: String, required: true },
    customerName: { type: String, default: "Online Customer" },
    customerPhone: { type: String, default: "" },
    items: { type: [incomingItemSchema], default: [] },
    subtotal: { type: Number, default: 0 },
    packagingCharge: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, default: 0 },
    status: { type: String, enum: ["pending", "accepted", "rejected"], default: "pending" },
    saleId: { type: String, default: null },
    // Heavy: never returned by list endpoints.
    rawPayload: { type: mongoose.Schema.Types.Mixed, default: null, select: false },
  },
  { timestamps: true }
);

incomingOrderSchema.index({ shopId: 1, channel: 1, externalOrderId: 1 }, { unique: true });
incomingOrderSchema.index({ shopId: 1, status: 1, createdAt: -1 });

export default mongoose.model("IncomingOrder", incomingOrderSchema);
