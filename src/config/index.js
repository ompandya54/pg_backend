import "dotenv/config";
import path from "path";

const nodeEnv = process.env.NODE_ENV || "development";
const isProduction = nodeEnv === "production";

const DEV_JWT_SECRET = "printigo_dev_secret_key_change_me";
const WEAK_SECRETS = new Set([
  DEV_JWT_SECRET,
  "receipt_print_dev_secret_key_2026",
  "receipt_print_super_secret_change_me",
  "changeme",
  "secret",
]);

function bool(value, fallback) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const jwtSecret = process.env.JWT_SECRET || DEV_JWT_SECRET;

// Fail fast: never boot production with a missing or well-known JWT secret.
if (isProduction && (!process.env.JWT_SECRET || WEAK_SECRETS.has(jwtSecret) || jwtSecret.length < 32)) {
  // eslint-disable-next-line no-console
  console.error("[FATAL] JWT_SECRET must be set to a strong value (>= 32 chars) when NODE_ENV=production");
  process.exit(1);
}

const rootDir = path.resolve(import.meta.dirname, "../..");

/** CLOUDINARY_CLOUD_NAME / _API_KEY / _API_SECRET, or a single CLOUDINARY_URL=cloudinary://key:secret@cloud */
function cloudinaryConfig() {
  let cloudName = process.env.CLOUDINARY_CLOUD_NAME || "";
  let apiKey = process.env.CLOUDINARY_API_KEY || "";
  let apiSecret = process.env.CLOUDINARY_API_SECRET || "";
  const url = process.env.CLOUDINARY_URL || "";
  if (url && !(cloudName && apiKey && apiSecret)) {
    const m = url.match(/^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)/);
    if (m) [, apiKey, apiSecret, cloudName] = m.map(decodeURIComponent);
  }
  return {
    cloudName,
    apiKey,
    apiSecret,
    folder: (process.env.CLOUDINARY_FOLDER || "printigo").replace(/^\/+|\/+$/g, "") || "printigo",
    // Optional API base override (proxies / tests). Leave empty in production.
    uploadPrefix: process.env.CLOUDINARY_UPLOAD_PREFIX || "",
  };
}

const config = {
  port: int(process.env.PORT, 5000),
  nodeEnv,
  isProduction,
  rootDir,
  mongoUri: process.env.DATABASE_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/printigo",
  mongoAutoIndex: bool(process.env.MONGO_AUTO_INDEX, true),
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "30d",
  corsOrigin: process.env.CORS_ORIGIN || "http://localhost:3000",
  apiVersion: process.env.API_VERSION || "v1",
  trustProxy: int(process.env.TRUST_PROXY, 0),
  logRequests: bool(process.env.LOG_REQUESTS, !isProduction),
  jsonLimit: process.env.JSON_LIMIT || "5mb",
  backupUploadLimit: process.env.BACKUP_UPLOAD_LIMIT || "50mb",
  backupDir: path.resolve(rootDir, process.env.BACKUP_DIR || "storage/backups"),
  uploadDir: path.resolve(rootDir, "public/uploads"),
  licenseEnforcement: bool(process.env.LICENSE_ENFORCEMENT, true),
  rateLimit: {
    enabled: bool(process.env.RATE_LIMIT_ENABLED, true),
    windowMs: int(process.env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    max: int(process.env.RATE_LIMIT_MAX, 50),
    paymentMax: int(process.env.RATE_LIMIT_PAYMENT_MAX, 10),
    webhookMax: int(process.env.RATE_LIMIT_WEBHOOK_MAX, 300),
  },
  cloudinary: cloudinaryConfig(),
  urbanPiper: {
    apiUrl: process.env.URBANPIPER_API_URL || "https://staging.urbanpiper.com",
    username: process.env.URBANPIPER_USERNAME || "",
    apiKey: process.env.URBANPIPER_API_KEY || "",
    webhookSecret: process.env.URBANPIPER_WEBHOOK_SECRET || "",
  },
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  zepto: {
    url: process.env.ZEPTO_URL || "api.zeptomail.in/",
    apiKey: process.env.ZEPTO_API_KEY || "",
    fromEmail: process.env.ZEPTO_FROM_EMAIL || "noreply@trackhabit.in",
    fromName: process.env.ZEPTO_FROM_NAME || "Printigo",
  },
};

export default config;
