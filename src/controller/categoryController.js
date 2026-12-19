import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import { parseBool } from "../utils/queryHelper.js";
import * as categoryService from "../service/categoryService.js";

const list = asyncHandler(async (req, res) =>
  sendSuccess(res, await categoryService.listCategories(req.shopId, { includeDeleted: parseBool(req.query.includeDeleted) }))
);
const upsert = asyncHandler(async (req, res) => sendSuccess(res, await categoryService.upsertCategory(req.shopId, req.body), "Category saved"));
const remove = asyncHandler(async (req, res) =>
  sendSuccess(res, await categoryService.deleteCategory(req.shopId, req.params.name, { deactivate: parseBool(req.query.deactivate) }), "Category deleted")
);
const removeSub = asyncHandler(async (req, res) =>
  sendSuccess(
    res,
    await categoryService.deleteSubCategory(req.shopId, req.params.categoryName, req.params.name, { deactivate: parseBool(req.query.deactivate) }),
    "Subcategory deleted"
  )
);

export { list, upsert, remove, removeSub };
