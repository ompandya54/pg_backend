import mongoose from "mongoose";

/** Records hard deletes so `GET /sync/pull` can report them. Auto-expires after 90 days. */
const syncTombstoneSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, required: true },
    entity: { type: String, enum: ["product", "sale", "khata", "table", "heldOrder"], required: true },
    refId: { type: String, required: true },
    clientId: { type: String, default: null },
    deletedAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

syncTombstoneSchema.index({ shopId: 1, deletedAt: 1 });
syncTombstoneSchema.index({ deletedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export default mongoose.model("SyncTombstone", syncTombstoneSchema);
