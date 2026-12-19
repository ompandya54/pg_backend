import mongoose from "mongoose";

/**
 * activeBill is the raw mobile Bill map (Mixed, logoBase64 stripped).
 * itemCount/total are denormalised at write time for the ?summary=true list.
 * printedKot holds KOT-printed quantities keyed by kotItemKey (name::variant).
 * rev is an optimistic-concurrency counter used by KOT/merge/settle.
 */
const diningTableSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientId: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    nameLower: { type: String, required: true },
    section: { type: String, default: "Main Hall", trim: true, maxlength: 40 },
    seats: { type: Number, default: 4, min: 1 },
    sortOrder: { type: Number, default: 0 },
    status: { type: String, enum: ["available", "occupied", "billPrinted"], default: "available" },
    activeBill: { type: mongoose.Schema.Types.Mixed, default: null },
    occupiedAt: { type: Date, default: null },
    note: { type: String, default: null, maxlength: 300 },
    // Stored as [{ k, q }] (KOT keys may contain "." which Mongo maps reject); exposed as printedKotQuantities {}.
    printedKot: {
      type: [new mongoose.Schema({ k: { type: String, required: true }, q: { type: Number, required: true } }, { _id: false })],
      default: [],
    },
    kotCount: { type: Number, default: 0 },
    itemCount: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    rev: { type: Number, default: 0 },
  },
  { timestamps: true, minimize: false }
);

diningTableSchema.index({ shopId: 1, sortOrder: 1 });
diningTableSchema.index({ shopId: 1, clientId: 1 }, { unique: true });
diningTableSchema.index({ shopId: 1, nameLower: 1 }, { unique: true });
diningTableSchema.index({ shopId: 1, updatedAt: 1 });

export default mongoose.model("DiningTable", diningTableSchema);
