import mongoose from "mongoose";

/** itemCount/estimatedTotal are stored at write time; list APIs never parse bill.items. */
const heldOrderSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, default: undefined },
    tag: { type: String, default: "Order", trim: true, maxlength: 60 },
    note: { type: String, default: null, maxlength: 300 },
    bill: { type: mongoose.Schema.Types.Mixed, required: true },
    itemCount: { type: Number, default: 0 },
    estimatedTotal: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: false, updatedAt: true } }
);

heldOrderSchema.index({ shopId: 1, createdAt: -1 });
heldOrderSchema.index(
  { shopId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);
heldOrderSchema.index({ shopId: 1, updatedAt: 1 });

export default mongoose.model("HeldOrder", heldOrderSchema);
