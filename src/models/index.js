import mongoose from "mongoose";
import config from "../config/index.js";
import logger from "../utils/logger.js";

import User from "./User.js";
import UserLicense from "./UserLicense.js";
import TrialClaim from "./TrialClaim.js";
import PaymentRequest from "./PaymentRequest.js";
import AppControlConfig from "./AppControlConfig.js";
import AdminPrivate from "./AdminPrivate.js";
import ShopProfile from "./ShopProfile.js";
import Category from "./Category.js";
import SubCategory from "./SubCategory.js";
import Product from "./Product.js";
import StockMovement from "./StockMovement.js";
import SaleRecord from "./SaleRecord.js";
import KhataEntry from "./KhataEntry.js";
import DiningTable from "./DiningTable.js";
import HeldOrder from "./HeldOrder.js";
import BackupSnapshot from "./BackupSnapshot.js";
import SyncTombstone from "./SyncTombstone.js";
import IncomingOrder from "./IncomingOrder.js";

mongoose.set("strictQuery", true);

export async function connectDB(uri = config.mongoUri) {
  try {
    const conn = await mongoose.connect(uri, {
      autoIndex: config.mongoAutoIndex,
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 10000,
    });
    logger.info(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (err) {
    logger.error("MongoDB connection failed", err.message);
    process.exit(1);
  }
}

export {
  User,
  UserLicense,
  TrialClaim,
  PaymentRequest,
  AppControlConfig,
  AdminPrivate,
  ShopProfile,
  Category,
  SubCategory,
  Product,
  StockMovement,
  SaleRecord,
  KhataEntry,
  DiningTable,
  HeldOrder,
  BackupSnapshot,
  SyncTombstone,
  IncomingOrder,
};
