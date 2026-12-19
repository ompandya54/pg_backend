import { Category, SubCategory, Product } from "../models/index.js";
import { subCategoryKey } from "../models/SubCategory.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { escapeRegex } from "../utils/queryHelper.js";
import { deleteProductsWhere } from "./productService.js";

const exactI = (s) => new RegExp(`^${escapeRegex(String(s).trim())}$`, "i");

export async function listCategories(shopId, { includeDeleted = false } = {}) {
  const filter = includeDeleted ? { shopId } : { shopId, isDeleted: false };
  const [categories, subcategories] = await Promise.all([
    Category.find(filter).select("-_id name isCustom isDeleted").sort({ nameLower: 1 }).lean(),
    SubCategory.find(filter).select("-_id categoryName name isCustom isDeleted").sort({ keyLower: 1 }).lean(),
  ]);
  if (!includeDeleted) {
    for (const c of categories) delete c.isDeleted;
    for (const s of subcategories) delete s.isDeleted;
  }
  return { categories, subcategories };
}

/** Upserts a category, or a subcategory when `categoryName` (or type: "sub") is given. */
export async function upsertCategory(shopId, body) {
  const input = pick(body, {
    name: t.str(60, { required: true }),
    categoryName: t.str(60, { alias: ["category", "parent"] }),
    type: t.enum(["category", "sub", "subcategory"], { lower: true }),
    isCustom: t.bool({ default: true }),
  });
  const isSub = input.type === "sub" || input.type === "subcategory" || input.categoryName !== undefined;

  if (isSub) {
    const categoryName = input.categoryName || "";
    const doc = await SubCategory.findOneAndUpdate(
      { shopId, keyLower: subCategoryKey(categoryName, input.name) },
      { $set: { categoryName, name: input.name, isCustom: input.isCustom, isDeleted: false } },
      { upsert: true, returnDocument: "after", projection: "-_id categoryName name isCustom" }
    ).lean();
    return { type: "subcategory", ...doc };
  }

  const doc = await Category.findOneAndUpdate(
    { shopId, nameLower: input.name.toLowerCase() },
    { $set: { name: input.name, isCustom: input.isCustom, isDeleted: false } },
    { upsert: true, returnDocument: "after", projection: "-_id name isCustom" }
  ).lean();
  return { type: "category", ...doc };
}

/**
 * Marks the category deleted (remembered so presets stay hidden), soft-deletes its
 * subcategories and deletes its products (mobile parity), case-insensitively.
 * `deactivate=true` deactivates products instead of deleting them.
 */
export async function deleteCategory(shopId, name, { deactivate = false } = {}) {
  const clean = String(name || "").trim();
  if (!clean) throw new AppError(400, "VALIDATION_ERROR", "Category name is required");
  const rx = exactI(clean);

  await Promise.all([
    Category.updateOne(
      { shopId, nameLower: clean.toLowerCase() },
      { $set: { isDeleted: true }, $setOnInsert: { name: clean, isCustom: false } },
      { upsert: true }
    ),
    SubCategory.updateMany({ shopId, categoryName: rx }, { $set: { isDeleted: true } }),
  ]);

  const productFilter = { shopId, category: rx };
  const affected = deactivate
    ? (await Product.updateMany(productFilter, { $set: { isActive: false } })).modifiedCount
    : await deleteProductsWhere(productFilter);
  return { name: clean, productsAffected: affected, mode: deactivate ? "deactivated" : "deleted" };
}

export async function deleteSubCategory(shopId, categoryName, name, { deactivate = false } = {}) {
  const sub = String(name || "").trim();
  const cat = String(categoryName || "").trim();
  if (!sub) throw new AppError(400, "VALIDATION_ERROR", "Subcategory name is required");

  await SubCategory.updateOne(
    { shopId, keyLower: subCategoryKey(cat, sub) },
    { $set: { isDeleted: true }, $setOnInsert: { categoryName: cat, name: sub, isCustom: false } },
    { upsert: true }
  );

  // "-" or "_" as categoryName means "any category" (mobile subcategories are often global).
  const productFilter = { shopId, subCategory: exactI(sub) };
  if (cat && cat !== "-" && cat !== "_") productFilter.category = exactI(cat);
  const affected = deactivate
    ? (await Product.updateMany(productFilter, { $set: { isActive: false } })).modifiedCount
    : await deleteProductsWhere(productFilter);
  return { categoryName: cat, name: sub, productsAffected: affected, mode: deactivate ? "deactivated" : "deleted" };
}
