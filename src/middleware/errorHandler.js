import { AppError, sendError } from "../utils/commonFun.js";
import logger from "../utils/logger.js";
import config from "../config/index.js";

function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return sendError(res, err.statusCode, err.code, err.message, err.details);
  }

  // body-parser errors
  if (err?.type === "entity.too.large") {
    return sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  }
  if (err?.type === "entity.parse.failed") {
    return sendError(res, 400, "INVALID_JSON", "Request body is not valid JSON");
  }

  if (err?.name === "MulterError") {
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return sendError(res, status, "UPLOAD_ERROR", err.message);
  }

  if (err && err.code === 11000) {
    const fields = Object.keys(err.keyPattern || {}).filter((f) => f !== "shopId");
    return sendError(res, 409, "DUPLICATE_ENTRY", `Duplicate value for ${fields.join(", ") || "unique field"}`, err.keyValue || null);
  }

  if (err?.name === "ValidationError") {
    const details = Object.values(err.errors || {}).map((e) => ({ field: e.path, message: e.message }));
    return sendError(res, 400, "VALIDATION_ERROR", err.message, details);
  }

  if (err?.name === "CastError") {
    return sendError(res, 400, "INVALID_ID", `Invalid ${err.path}: ${err.value}`);
  }

  logger.error("Unhandled error:", err);
  return sendError(res, 500, "INTERNAL", config.isProduction ? "Internal server error" : err?.message || "Internal server error");
}

export default errorHandler;
