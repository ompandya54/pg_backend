import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as saleService from "../service/saleService.js";
import { parseBool } from "../utils/queryHelper.js";

const createSale = asyncHandler(async (req, res) => {
  const sale = await saleService.createSale(req.shopId, req.body);
  return sendSuccess(res, sale, sale.created ? "Sale created" : "Sale updated", sale.created ? 201 : 200);
});
const listSales = asyncHandler(async (req, res) => sendSuccess(res, await saleService.listSales(req.shopId, req.query)));
const getSale = asyncHandler(async (req, res) => sendSuccess(res, await saleService.getSale(req.shopId, req.params.id)));
const updateSalePayment = asyncHandler(async (req, res) =>
  sendSuccess(res, await saleService.updateSalePayment(req.shopId, req.params.id, req.body), "Payment updated")
);
const voidSale = asyncHandler(async (req, res) => sendSuccess(res, await saleService.voidSale(req.shopId, req.params.id), "Sale voided"));

const clearHistory = asyncHandler(async (req, res) => {
  const confirm = parseBool(req.query.confirm) || req.body?.confirm === true;
  return sendSuccess(res, await saleService.clearSalesHistory(req.shopId, { confirm }), "All sales history cleared");
});

export { createSale, listSales, getSale, updateSalePayment, voidSale, clearHistory };
