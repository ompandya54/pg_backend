import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, default: null, select: false },
    passwordChangedAt: { type: Date, default: null },
    googleId: { type: String, default: null, index: true },
    avatar: { type: String, default: "" },
    authProvider: { type: String, enum: ["local", "google"], default: "local" },
    role: { type: String, enum: ["owner", "cashier", "admin"], default: "owner", index: true },
    isVerified: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    otpCode: { type: String, default: null, select: false },
    otpExpiresAt: { type: Date, default: null, select: false },
    resetOtpCode: { type: String, default: null, select: false },
    resetOtpExpiresAt: { type: Date, default: null, select: false },
    // Optional: lets users migrated from Firebase keep a stable reference.
    firebaseUid: { type: String, default: undefined },
  },
  { timestamps: true }
);

userSchema.index({ firebaseUid: 1 }, { unique: true, sparse: true });

export default mongoose.model("User", userSchema);
