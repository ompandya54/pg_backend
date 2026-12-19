import mongoose from "mongoose";

const categorySchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    nameLower: { type: String, required: true },
    isCustom: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

categorySchema.index({ shopId: 1, nameLower: 1 }, { unique: true });

export default mongoose.model("Category", categorySchema);
