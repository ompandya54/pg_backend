import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as adminService from "../service/adminService.js";
import * as configService from "../service/configService.js";

const stats = asyncHandler(async (_req, res) => sendSuccess(res, await adminService.getStats()));
const listUsers = asyncHandler(async (req, res) => sendSuccess(res, await adminService.listUsers(req.query)));
const getUser = asyncHandler(async (req, res) => sendSuccess(res, await adminService.getUserDetail(req.params.userId)));
const updateLicense = asyncHandler(async (req, res) =>
  sendSuccess(res, await adminService.updateUserLicense(req.params.userId, req.body, req.user), "License updated")
);
const listPayments = asyncHandler(async (req, res) => sendSuccess(res, await adminService.listPayments(req.query)));
const approvePayment = asyncHandler(async (req, res) => {
  const result = await adminService.approvePayment(req.params.id, req.user);
  return sendSuccess(res, result, result.alreadyProcessed ? "Payment was already approved" : "Payment approved and license extended");
});
const rejectPayment = asyncHandler(async (req, res) => sendSuccess(res, await adminService.rejectPayment(req.params.id, req.body, req.user), "Payment rejected"));
const updateAppControl = asyncHandler(async (req, res) => sendSuccess(res, await configService.updateAppControl(req.body), "App control updated"));
const listDeletions = asyncHandler(async (req, res) => sendSuccess(res, await adminService.listDeletions(req.query)));
const purgeUser = asyncHandler(async (req, res) => sendSuccess(res, await adminService.purgeUser(req.params.userId, req.user), "User purged"));

export { stats, listUsers, getUser, updateLicense, listPayments, approvePayment, rejectPayment, updateAppControl, listDeletions, purgeUser };
