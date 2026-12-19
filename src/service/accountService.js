import fs from "fs/promises";
import {
  User,
  UserLicense,
  PaymentRequest,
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
} from "../models/index.js";
import { invalidateLicense } from "./licenseService.js";
import { isS3Configured, deletePrivateObject } from "./awsService.js";
import logger from "../utils/logger.js";

/**
 * Permanently removes an account and every piece of shop data it owns.
 * Shared by the admin purge and the user's own "delete my account".
 *
 * Kept on purpose:
 * - TrialClaim (so a re-registered email does not get a second free trial)
 * - PaymentRequest records, with personal fields scrubbed (financial audit trail)
 */
export async function wipeAccountData(userId) {
  const shopId = userId;
  const snapshots = await BackupSnapshot.find({ shopId }).select("storageType storagePath").lean();
  const [products, , sales, khata] = await Promise.all([
    Product.deleteMany({ shopId }),
    StockMovement.deleteMany({ shopId }),
    SaleRecord.deleteMany({ shopId }),
    KhataEntry.deleteMany({ shopId }),
    DiningTable.deleteMany({ shopId }),
    HeldOrder.deleteMany({ shopId }),
    Category.deleteMany({ shopId }),
    SubCategory.deleteMany({ shopId }),
    IncomingOrder.deleteMany({ shopId }),
    SyncTombstone.deleteMany({ shopId }),
    BackupSnapshot.deleteMany({ shopId }),
    ShopProfile.deleteMany({ shopId }),
    UserLicense.deleteMany({ userId }),
    PaymentRequest.updateMany({ userId }, { $set: { owner_name: "", shop_name: "", phone_number: "" } }),
  ]);
  await Promise.all(
    snapshots.map((s) =>
      (s.storageType === "s3" && isS3Configured() ? deletePrivateObject(s.storagePath) : fs.unlink(s.storagePath)).catch((err) =>
        logger.warn("Backup file cleanup failed", err.message)
      )
    )
  );
  // Deleting the user last also invalidates every token it holds (auth middleware looks the user up).
  await User.deleteOne({ _id: userId });
  invalidateLicense(userId);
  return {
    userId: String(userId),
    removed: {
      products: products.deletedCount,
      sales: sales.deletedCount,
      khataEntries: khata.deletedCount,
      backups: snapshots.length,
    },
    trialClaimKept: true,
  };
}
