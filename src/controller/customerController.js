import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as customerService from "../service/customerService.js";

const listCustomers = asyncHandler(async (req, res) => sendSuccess(res, await customerService.listCustomers(req.shopId, req.query)));

export { listCustomers };
