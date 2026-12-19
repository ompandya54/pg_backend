import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as paymentService from "../service/paymentService.js";

const createRequest = asyncHandler(async (req, res) =>
  sendSuccess(res, await paymentService.createPaymentRequest(req.user, req.body), "Payment submitted for verification", 201)
);
const latest = asyncHandler(async (req, res) => sendSuccess(res, await paymentService.getLatestRequest(req.user)));
const mine = asyncHandler(async (req, res) => sendSuccess(res, await paymentService.listMyRequests(req.user, req.query)));

export { createRequest, latest, mine };
