import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import { parseBool } from "../utils/queryHelper.js";
import * as shopService from "../service/shopService.js";

const getProfile = asyncHandler(async (req, res) =>
  sendSuccess(res, await shopService.getProfile(req.shopId, { omitLogo: parseBool(req.query.omitLogo) }))
);
const saveProfile = asyncHandler(async (req, res) => sendSuccess(res, await shopService.saveProfile(req.shopId, req.body), "Shop profile saved"));

export { getProfile, saveProfile };
