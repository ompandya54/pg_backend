import cors from "cors";
import env from "../config/index.js";
import { AppError } from "./commonFun.js";

/**
 * Origins of the Printigo desktop app (Tauri webview). Always allowed so the
 * desktop app works without touching CORS_ORIGIN on the server:
 *   macOS / Linux: tauri://localhost   Windows: http(s)://tauri.localhost
 */
export const DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

const allowedOrigins = [
  ...DESKTOP_ORIGINS,
  ...env.corsOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
];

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
  allowedHeaders: ["Content-Type", "Authorization", "x-device-time", "x-app-version", "x-upload-folder", "x-platform"],
  exposedHeaders: ["Content-Disposition", "RateLimit", "RateLimit-Policy"],
  maxAge: 600,
});

export default corsMiddleware;
