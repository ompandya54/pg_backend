/** Builds/updates every collection index (drops indexes no longer declared). Run on deploy. */
import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "../models/index.js";
import logger from "../utils/logger.js";

await connectDB();
for (const name of mongoose.modelNames()) {
  try {
    const dropped = await mongoose.model(name).syncIndexes();
    logger.info(`${name}: indexes in sync${dropped.length ? ` (dropped: ${dropped.join(", ")})` : ""}`);
  } catch (err) {
    logger.error(`${name}: index sync failed — ${err.message}`);
    process.exitCode = 1;
  }
}
await mongoose.disconnect();
