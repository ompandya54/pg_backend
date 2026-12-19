import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as reportService from "../service/reportService.js";

const overview = asyncHandler(async (req, res) => sendSuccess(res, await reportService.overview(req.shopId, req.query)));
const trend = asyncHandler(async (req, res) => sendSuccess(res, await reportService.trend(req.shopId, req.query)));
const topItems = asyncHandler(async (req, res) => sendSuccess(res, await reportService.topItems(req.shopId, req.query)));
const lowStock = asyncHandler(async (req, res) => sendSuccess(res, await reportService.lowStock(req.shopId, req.query)));

export { overview, trend, topItems, lowStock };
