import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as heldOrderService from "../service/heldOrderService.js";

const list = asyncHandler(async (req, res) => sendSuccess(res, await heldOrderService.listHeldOrders(req.shopId, req.query)));
const get = asyncHandler(async (req, res) => sendSuccess(res, await heldOrderService.getHeldOrder(req.shopId, req.params.id)));
const save = asyncHandler(async (req, res) => sendSuccess(res, await heldOrderService.saveHeldOrder(req.shopId, req.body), "Order held", 201));
const remove = asyncHandler(async (req, res) => sendSuccess(res, await heldOrderService.deleteHeldOrder(req.shopId, req.params.id), "Held order removed"));

export { list, get, save, remove };
