import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as aggregatorService from "../service/aggregatorService.js";

const urbanPiperWebhook = asyncHandler(async (req, res) => {
  aggregatorService.verifyWebhookSecret(req.get("x-webhook-secret") || req.query.secret);
  const order = await aggregatorService.handleUrbanPiperWebhook(req.body);
  return sendSuccess(res, order, "Webhook order received", 201);
});
const listOrders = asyncHandler(async (req, res) => sendSuccess(res, await aggregatorService.listPendingOrders(req.shopId, req.query)));
const acceptOrder = asyncHandler(async (req, res) => sendSuccess(res, await aggregatorService.acceptOrder(req.shopId, req.params.id), "Order accepted and billed"));
const rejectOrder = asyncHandler(async (req, res) => sendSuccess(res, await aggregatorService.rejectOrder(req.shopId, req.params.id), "Order rejected"));
const simulateOrder = asyncHandler(async (req, res) => sendSuccess(res, await aggregatorService.simulateOrder(req.shopId, req.body?.channel), "Test order created", 201));

export { urbanPiperWebhook, listOrders, acceptOrder, rejectOrder, simulateOrder };
