import mongoose from "mongoose";

/** customerKey = phone || name.toLowerCase().trim() (computed on every write). */
const khataEntrySchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, default: undefined },
    customerName: { type: String, required: true, trim: true, maxlength: 100 },
    customerPhone: { type: String, default: "", trim: true, maxlength: 20 },
    customerKey: { type: String, required: true },
    type: { type: String, enum: ["debit", "credit"], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    billNumber: { type: String, default: null },
    note: { type: String, default: null, maxlength: 300 },
    date: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

khataEntrySchema.index({ shopId: 1, customerKey: 1, date: -1 });
khataEntrySchema.index({ shopId: 1, date: -1 });
khataEntrySchema.index({ shopId: 1, billNumber: 1, type: 1 });
khataEntrySchema.index(
  { shopId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);
khataEntrySchema.index({ shopId: 1, updatedAt: 1 });

export default mongoose.model("KhataEntry", khataEntrySchema);
