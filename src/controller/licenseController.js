import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as licenseService from "../service/licenseService.js";

const getMine = asyncHandler(async (req, res) => sendSuccess(res, await licenseService.getMyLicense(req.user)));
const ping = asyncHandler(async (req, res) => sendSuccess(res, await licenseService.ping(req.user, req.body)));
const updateProfile = asyncHandler(async (req, res) => sendSuccess(res, await licenseService.updateProfile(req.user, req.body), "Profile updated"));
const requestDeletion = asyncHandler(async (req, res) =>
  sendSuccess(res, await licenseService.requestDeletion(req.user, req.body), "Account deletion scheduled in 30 days")
);
const cancelDeletion = asyncHandler(async (req, res) => sendSuccess(res, await licenseService.cancelDeletion(req.user), "Deletion request cancelled"));

export { getMine, ping, updateProfile, requestDeletion, cancelDeletion };
