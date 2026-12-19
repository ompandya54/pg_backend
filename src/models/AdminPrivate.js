import mongoose from "mongoose";

/** Admin-only secrets/settings (hashed PIN etc.). Never exposed by any public or merchant API. */
const adminPrivateSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "admin_private" },
    pinHash: { type: String, default: null, select: false },
    settings: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

export default mongoose.model("AdminPrivate", adminPrivateSchema);
