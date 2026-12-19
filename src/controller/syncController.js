import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as syncService from "../service/syncService.js";

const push = asyncHandler(async (req, res) => sendSuccess(res, await syncService.push(req.shopId, req.body), "Changes applied"));
const pull = asyncHandler(async (req, res) => sendSuccess(res, await syncService.pull(req.shopId, req.query)));

export { push, pull };
