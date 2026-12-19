import cors from "cors";
import env from "../config/index.js";
import { AppError } from "./commonFun.js";

const allowedOrigins = env.corsOrigin
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Native mobile apps send no Origin header and are always allowed.
const corsMiddleware = cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new AppError(403, "CORS_FORBIDDEN", `Origin ${origin} not allowed by CORS`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "x-device-time", "x-app-version", "x-upload-folder"],
  exposedHeaders: ["Content-Disposition", "RateLimit", "RateLimit-Policy"],
  maxAge: 600,
});

export default corsMiddleware;
