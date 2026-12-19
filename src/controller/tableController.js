import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import { parseBool } from "../utils/queryHelper.js";
import * as tableService from "../service/tableService.js";

const list = asyncHandler(async (req, res) => sendSuccess(res, await tableService.listTables(req.shopId, req.query)));
const get = asyncHandler(async (req, res) => sendSuccess(res, await tableService.getTable(req.shopId, req.params.id)));
const seedDefaults = asyncHandler(async (req, res) => sendSuccess(res, await tableService.seedDefaultTables(req.shopId), "Default tables ready"));
const create = asyncHandler(async (req, res) => sendSuccess(res, await tableService.createTable(req.shopId, req.body), "Table created", 201));
const update = asyncHandler(async (req, res) => sendSuccess(res, await tableService.updateTable(req.shopId, req.params.id, req.body), "Table updated"));
const remove = asyncHandler(async (req, res) =>
  sendSuccess(res, await tableService.deleteTable(req.shopId, req.params.id, { force: parseBool(req.query.force) }), "Table deleted")
);
const kot = asyncHandler(async (req, res) => {
  const result = await tableService.printKot(req.shopId, req.params.id, req.body);
  return sendSuccess(res, result, result.kotNumber ? `KOT #${result.kotNumber} ready` : "No new items for the kitchen");
});
const merge = asyncHandler(async (req, res) => {
  const result = await tableService.mergeTables(req.shopId, req.body);
  return sendSuccess(res, result, result.mode === "shift" ? "Order shifted" : "Tables merged");
});
const settle = asyncHandler(async (req, res) => sendSuccess(res, await tableService.settleTable(req.shopId, req.params.id, req.body), "Table settled", 201));

export { list, get, seedDefaults, create, update, remove, kot, merge, settle };
