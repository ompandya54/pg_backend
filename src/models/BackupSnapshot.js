import mongoose from "mongoose";

/** Manifest for a stored `Printigo_Full_Backup` v2 file (always stored gzip-compressed). */
const backupSnapshotSchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true },
    kind: { type: String, enum: ["manual", "auto", "safety"], default: "manual" },
    // "s3" only for records written by the old AWS integration (no longer readable).
    storageType: { type: String, enum: ["cloudinary", "local", "s3"], required: true },
    storagePath: { type: String, required: true },
    sizeBytes: { type: Number, default: 0 },
    contentHash: { type: String, required: true },
    platform: { type: String, default: "" },
    shopName: { type: String, default: "" },
    productCount: { type: Number, default: 0 },
    salesCount: { type: Number, default: 0 },
    khataCount: { type: Number, default: 0 },
    dueBalance: { type: Number, default: 0 },
    isPinned: { type: Boolean, default: false },
    backupVersion: { type: Number, default: 2 },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

backupSnapshotSchema.index({ shopId: 1, createdAt: -1 });
backupSnapshotSchema.index({ shopId: 1, contentHash: 1 });

export default mongoose.model("BackupSnapshot", backupSnapshotSchema);
