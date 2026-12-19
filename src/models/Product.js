import mongoose from "mongoose";

/**
 * NOTE: Product.taxRate is a PERCENT (0..100, e.g. 5 = 5%), unlike bills (decimal).
 * stockQty === null means inventory is not tracked (mobile `stockQuantity == null`).
 */
const variantSchema = new mongoose.Schema(
  {
    clientId: { type: String, default: undefined },
    name: { type: String, required: true, trim: true },
    sku: { type: String, default: "", trim: true },
    barcode: { type: String, default: "", trim: true },
    price: { type: Number, required: true, min: 0 },
    costPrice: { type: Number, default: null, min: 0 },
    stockQty: { type: Number, default: null },
    lowStockThreshold: { type: Number, default: 5, min: 0 },
  },
  { _id: true }
);

const productSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, default: undefined },
    name: { type: String, required: true, trim: true },
    sku: { type: String, default: "", trim: true },
    barcode: { type: String, default: "", trim: true },
    price: { type: Number, required: true, min: 0 },
    costPrice: { type: Number, default: null, min: 0 },
    taxRate: { type: Number, default: null, min: 0, max: 100 },
    category: { type: String, default: "General", trim: true },
    subCategory: { type: String, default: "", trim: true },
    unit: { type: String, default: "item", trim: true },
    imagePath: { type: String, default: "" },
    imageBase64: { type: String, default: null },
    // Denormalised at write time so list APIs never need to touch imageBase64.
    hasImage: { type: Boolean, default: false },
    trackInventory: { type: Boolean, default: false },
    stockQty: { type: Number, default: null },
    lowStockThreshold: { type: Number, default: 5, min: 0 },
    isActive: { type: Boolean, default: true },
    variants: { type: [variantSchema], default: [] },
  },
  { timestamps: true }
);

const clientIdPartial = { partialFilterExpression: { clientId: { $type: "string" } } };

productSchema.index({ shopId: 1, isActive: 1, name: 1 });
productSchema.index({ shopId: 1, category: 1, isActive: 1 });
productSchema.index({ shopId: 1, sku: 1 });
productSchema.index({ shopId: 1, barcode: 1 });
productSchema.index({ shopId: 1, "variants.barcode": 1 });
productSchema.index({ shopId: 1, "variants.sku": 1 });
productSchema.index({ shopId: 1, clientId: 1 }, { unique: true, ...clientIdPartial });
productSchema.index({ shopId: 1, trackInventory: 1, stockQty: 1 });
productSchema.index({ shopId: 1, updatedAt: 1 });

export default mongoose.model("Product", productSchema);
