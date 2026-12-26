import mongoose from "mongoose";

const stockMovementSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    variantId: { type: String, default: null },
    changeQty: { type: Number, required: true },
    previousStock: { type: Number, required: true },
    newStock: { type: Number, required: true },
    reason: {
      type: String,
      enum: ["sale", "restock", "adjustment", "damage", "return", "import", "void"],
      required: true,
    },
    referenceId: { type: String, default: "" },
    note: { type: String, default: "" },
    // Device-generated id of an offline movement pushed through /sync/push (idempotency key).
    clientId: { type: String, default: undefined },
  },
  { timestamps: true }
);

stockMovementSchema.index({ shopId: 1, productId: 1, createdAt: -1 });
stockMovementSchema.index(
  { shopId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);

export default mongoose.model("StockMovement", stockMovementSchema);
