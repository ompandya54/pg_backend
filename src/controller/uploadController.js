import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as uploadService from "../service/uploadService.js";

const uploadImage = asyncHandler(async (req, res) => {
  const result = await uploadService.storeImage(req.file, req.uploadFolder);
  return sendSuccess(res, result, "Image uploaded", 201);
});

export { uploadImage };
