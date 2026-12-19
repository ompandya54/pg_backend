import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as productService from "../service/productService.js";

const listProducts = asyncHandler(async (req, res) => sendSuccess(res, await productService.listProducts(req.shopId, req.query)));
const getProduct = asyncHandler(async (req, res) => sendSuccess(res, await productService.getProduct(req.shopId, req.params.id)));
const listCategories = asyncHandler(async (req, res) => sendSuccess(res, await productService.listCategories(req.shopId)));
const upsertProduct = asyncHandler(async (req, res) => {
  const product = await productService.upsertProduct(req.shopId, req.body);
  return sendSuccess(res, product, "Product saved", product.created ? 201 : 200);
});
const batchUpsert = asyncHandler(async (req, res) => sendSuccess(res, await productService.batchUpsertProducts(req.shopId, req.body), "Products imported"));
const deleteProducts = asyncHandler(async (req, res) => sendSuccess(res, await productService.deleteProducts(req.shopId, req.body), "Products deleted"));
const setProductsActive = asyncHandler(async (req, res) => sendSuccess(res, await productService.setProductsActive(req.shopId, req.body), "Products updated"));
const findProductByCode = asyncHandler(async (req, res) => sendSuccess(res, await productService.findProductByCode(req.shopId, req.query.code)));
const adjustStock = asyncHandler(async (req, res) => sendSuccess(res, await productService.adjustStock(req.shopId, req.body), "Stock adjusted"));
const listStockMovements = asyncHandler(async (req, res) =>
  sendSuccess(res, await productService.listStockMovements(req.shopId, req.params.productId, req.query))
);

export {
  listProducts,
  getProduct,
  listCategories,
  upsertProduct,
  batchUpsert,
  deleteProducts,
  setProductsActive,
  findProductByCode,
  adjustStock,
  listStockMovements,
};
