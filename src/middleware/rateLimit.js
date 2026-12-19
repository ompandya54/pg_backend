import rateLimit from "express-rate-limit";
import config from "../config/index.js";
import { sendError } from "../utils/commonFun.js";

function build(max, windowMs = config.rateLimit.windowMs) {
  if (!config.rateLimit.enabled) return (_req, _res, next) => next();
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMITED", "Too many requests. Please try again later."),
  });
}

export const authLimiter = build(config.rateLimit.max);
export const paymentLimiter = build(config.rateLimit.paymentMax);
export const webhookLimiter = build(config.rateLimit.webhookMax, 60 * 1000);
