import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import compression from "compression";

import config from "./config/index.js";
import corsMiddleware from "./utils/cors.js";
import { getApiPrefix } from "./utils/versionHelper.js";
import errorHandler from "./middleware/errorHandler.js";
import apiRouter from "./router/index.js";

const BACKUP_UPLOAD_PATH = new RegExp(`^${getApiPrefix()}/backup/snapshots/?$`);

/** Builds the Express app (no DB / listen) — imported by src/index.js and the smoke tests. */
export function createApp() {
  const app = express();
  if (config.trustProxy) app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");
  app.set("etag", false);

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(corsMiddleware);
  app.use(compression({ threshold: 1024 }));

  // JSON parser everywhere except the raw backup upload route (it has its own, larger limit).
  const json = express.json({ limit: config.jsonLimit });
  app.use((req, res, next) => (req.method === "POST" && BACKUP_UPLOAD_PATH.test(req.path) ? next() : json(req, res, next)));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  if (config.logRequests) app.use(morgan(config.isProduction ? "tiny" : "dev"));

  app.use("/uploads", express.static(config.uploadDir, { maxAge: "7d", index: false, dotfiles: "deny" }));
  app.use(getApiPrefix(), apiRouter);

  app.use((_req, res) => {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "Route not found", details: null });
  });
  app.use(errorHandler);
  return app;
}

export default createApp;
