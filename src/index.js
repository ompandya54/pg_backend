import mongoose from "mongoose";
import env from "./config/index.js";
import { connectDB } from "./models/index.js";
import { createApp } from "./app.js";
import { getApiPrefix } from "./utils/versionHelper.js";
import logger from "./utils/logger.js";

const app = createApp();

connectDB().then(() => {
  const server = app.listen(env.port, () => {
    logger.info(`Printigo API running on http://localhost:${env.port}${getApiPrefix()}`);
  });
  server.keepAliveTimeout = 65 * 1000; // above typical load-balancer idle timeouts
  server.headersTimeout = 66 * 1000;

  const shutdown = (signal) => {
    logger.info(`${signal} received, shutting down`);
    server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
});
