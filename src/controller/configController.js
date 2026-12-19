import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as configService from "../service/configService.js";

const getAppControl = asyncHandler(async (_req, res) => {
  res.set("Cache-Control", "public, max-age=60");
  return sendSuccess(res, await configService.getAppControl());
});

export { getAppControl };
