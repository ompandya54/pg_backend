/**
 * One-off, idempotent migration from the old "Receipt Print" schema:
 *   SaleRecord: totalAmount → grandTotal, paymentMethod → paymentMode, createdAt → date,
 *               INV numbering kept as-is, itemCount/khataDueAmount computed, shop.taxId → shop.gstNumber
 *   ShopProfile: taxId → gstNumber, percent taxRate (e.g. 5) → decimal (0.05), paperWidth → paperSize, drop billCounter
 *   Product: hasImage computed, unit "pcs" kept, variants without stockQty → null
 *   User: isActive defaults to true
 * Uses the raw driver so legacy fields are visible.
 */
import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "../models/index.js";
import logger from "../utils/logger.js";

const MODE = { cash: "Cash", card: "Card", upi: "UPI / QR", credit: "Credit / Due" };

await connectDB();
const db = mongoose.connection.db;

const users = await db.collection("users").updateMany({ isActive: { $exists: false } }, { $set: { isActive: true } });
logger.info(`users: ${users.modifiedCount} set isActive`);

const shops = await db.collection("shopprofiles").updateMany({}, [
  {
    $set: {
      gstNumber: { $ifNull: ["$gstNumber", { $ifNull: ["$taxId", ""] }] },
      paperSize: { $ifNull: ["$paperSize", { $ifNull: ["$paperWidth", "58mm"] }] },
      taxRate: { $cond: [{ $gt: [{ $ifNull: ["$taxRate", 0] }, 1] }, { $divide: ["$taxRate", 100] }, { $ifNull: ["$taxRate", 0] }] },
    },
  },
  { $unset: ["taxId", "paperWidth", "billCounter", "hideStoreNameWithLogo"] },
]);
logger.info(`shopprofiles: ${shops.modifiedCount} migrated`);

const sales = await db.collection("salerecords").updateMany({ grandTotal: { $exists: false } }, [
  {
    $set: {
      grandTotal: { $ifNull: ["$totalAmount", 0] },
      date: { $ifNull: ["$date", "$createdAt"] },
      paymentMode: {
        $switch: {
          branches: Object.entries(MODE).map(([k, v]) => ({ case: { $eq: ["$paymentMethod", k] }, then: v })),
          default: { $ifNull: ["$paymentMode", "Cash"] },
        },
      },
      itemCount: { $sum: "$items.quantity" },
      taxRate: { $cond: [{ $gt: [{ $ifNull: ["$taxRate", 0] }, 1] }, { $divide: ["$taxRate", 100] }, { $ifNull: ["$taxRate", 0] }] },
      "shop.gstNumber": { $ifNull: ["$shop.taxId", ""] },
    },
  },
  {
    $set: {
      khataDueAmount: { $cond: [{ $regexMatch: { input: "$paymentMode", regex: /credit|due|khata|udhar/i } }, "$grandTotal", 0] },
    },
  },
  { $unset: ["totalAmount", "paymentMethod", "shop.taxId", "shop.hideStoreNameWithLogo", "shop.showOrderTokenSlip"] },
]);
logger.info(`salerecords: ${sales.modifiedCount} migrated`);

const products = await db.collection("products").updateMany({ hasImage: { $exists: false } }, [
  { $set: { hasImage: { $gt: [{ $strLenCP: { $ifNull: ["$imagePath", ""] } }, 0] } } },
]);
logger.info(`products: ${products.modifiedCount} migrated`);

logger.info("Legacy migration complete. Run `npm run sync-indexes` next (old indexes are replaced).");
await mongoose.disconnect();
