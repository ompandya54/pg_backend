import mongoose from "mongoose";

/** keyLower = `${categoryName.toLowerCase()}::${name.toLowerCase()}` */
const subCategorySchema = new mongoose.Schema(
  {
    shopId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    categoryName: { type: String, default: "", trim: true, maxlength: 60 },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    keyLower: { type: String, required: true },
    isCustom: { type: Boolean, default: true },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

subCategorySchema.index({ shopId: 1, keyLower: 1 }, { unique: true });

export function subCategoryKey(categoryName, name) {
  return `${String(categoryName || "").trim().toLowerCase()}::${String(name || "").trim().toLowerCase()}`;
}

export default mongoose.model("SubCategory", subCategorySchema);
