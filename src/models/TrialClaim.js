import mongoose from "mongoose";

/**
 * Write-once anti-abuse marker. NEVER deleted (not even on account purge), so
 * re-registering with the same email or device cannot claim a second trial.
 */
const trialClaimSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, immutable: true },
    emailHash: { type: String, default: undefined, immutable: true },
    deviceHash: { type: String, default: undefined, immutable: true },
    claimed_at: { type: Date, default: Date.now, immutable: true },
  },
  { versionKey: false }
);

trialClaimSchema.index({ emailHash: 1 }, { unique: true, sparse: true });
trialClaimSchema.index({ deviceHash: 1 }, { sparse: true });

export default mongoose.model("TrialClaim", trialClaimSchema);
