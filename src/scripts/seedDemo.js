/**
 * Idempotent demo seed:
 *   - admin user + demo owner (active yearly UserLicense)
 *   - default AppControlConfig ("app_control")
 *   - starter categories/subcategories, products (variant + taxRate), table_1..table_8
 *   - sample sales (cash, UPI, split with credit, full credit) + matching khata entries
 *
 * Credentials can be overridden with SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD /
 * SEED_DEMO_EMAIL / SEED_DEMO_PASSWORD.
 */
import "dotenv/config";
import mongoose from "mongoose";
import {
  connectDB,
  User,
  UserLicense,
  TrialClaim,
  ShopProfile,
  Category,
  SubCategory,
  Product,
  SaleRecord,
  KhataEntry,
} from "../models/index.js";
import { subCategoryKey } from "../models/SubCategory.js";
import { hashPassword } from "../utils/passwordCheck.js";
import logger from "../utils/logger.js";
import { getAppControl } from "../service/configService.js";
import { emailHash } from "../service/licenseService.js";
import { batchUpsertProducts } from "../service/productService.js";
import { seedDefaultTables } from "../service/tableService.js";
import { createSale } from "../service/saleService.js";
import { addEntry } from "../service/khataService.js";

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || "admin@printigo.local";
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "admin1234";
const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL || "demo@printigo.local";
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || "demo1234";

async function ensureUser({ email, password, name, role }) {
  let user = await User.findOne({ email }).lean();
  if (!user) {
    user = (
      await User.create({ name, email, passwordHash: await hashPassword(password), role, isVerified: true, authProvider: "local" })
    ).toObject();
    logger.info(`Created ${role}: ${email} / ${password}`);
  }
  return user;
}

export async function seed({ disconnect = true } = {}) {
  if (mongoose.connection.readyState !== 1) await connectDB();

  await getAppControl(); // creates the "app_control" singleton with mobile defaults

  await ensureUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: "Printigo Admin", role: "admin" });
  const owner = await ensureUser({ email: DEMO_EMAIL, password: DEMO_PASSWORD, name: "Demo Store Owner", role: "owner" });
  const shopId = owner._id;

  await TrialClaim.updateOne(
    { userId: shopId },
    { $setOnInsert: { userId: shopId, emailHash: emailHash(DEMO_EMAIL), claimed_at: new Date() } },
    { upsert: true }
  );
  await UserLicense.updateOne(
    { userId: shopId },
    {
      $setOnInsert: {
        userId: shopId,
        email: DEMO_EMAIL,
        owner_name: "Demo Store Owner",
        phone_number: "+91 98765 43210",
        shop_name: "Fresh Mart & Cafe",
        address: "123 Market Road, Ahmedabad",
        plan_type: "yearly",
        trial_days: 7,
        subscription_expires_at: new Date(Date.now() + 365 * 86400000),
        is_active: true,
        app_version: "1.0.4+10",
        country_code: "IN",
      },
    },
    { upsert: true }
  );

  await ShopProfile.updateOne(
    { shopId },
    {
      $setOnInsert: {
        shopId,
        name: "Fresh Mart & Cafe",
        address: "123 Market Road, Ahmedabad",
        phone: "+91 98765 43210",
        email: DEMO_EMAIL,
        gstNumber: "24ABCDE1234F1Z5",
        taxRate: 0.05, // DECIMAL
        taxLabel: "GST",
        taxIdLabel: "GSTIN",
        taxInclusive: false, // mobile math: tax added on top
        upiId: "freshmart@upi",
        paperSize: "80mm",
      },
    },
    { upsert: true, setDefaultsOnInsert: true }
  );

  for (const name of ["Beverages", "Snacks", "Bakery"]) {
    await Category.updateOne({ shopId, nameLower: name.toLowerCase() }, { $setOnInsert: { name, isCustom: true, isDeleted: false } }, { upsert: true });
  }
  for (const [categoryName, name] of [["Beverages", "Hot"], ["Beverages", "Cold"]]) {
    await SubCategory.updateOne(
      { shopId, keyLower: subCategoryKey(categoryName, name) },
      { $setOnInsert: { categoryName, name, isCustom: true, isDeleted: false } },
      { upsert: true }
    );
  }

  // taxRate on products is a PERCENT. Only seeded once so re-runs never reset stock.
  if ((await Product.countDocuments({ shopId })) === 0) await batchUpsertProducts(shopId, {
    products: [
      { clientId: "prod_chai", name: "Masala Chai", sku: "BEV-001", barcode: "8901001001", price: 30, costPrice: 12, taxRate: 5, category: "Beverages", subCategory: "Hot", unit: "cup", stockQty: 120, lowStockThreshold: 15 },
      {
        clientId: "prod_cold_coffee",
        name: "Cold Coffee",
        sku: "BEV-002",
        barcode: "8901001002",
        price: 90,
        costPrice: 35,
        taxRate: 5,
        category: "Beverages",
        subCategory: "Cold",
        unit: "glass",
        stockQty: 45,
        lowStockThreshold: 10,
        variants: [
          { id: "var_cc_regular", name: "Regular", sku: "BEV-002-R", barcode: "89010010021", price: 90, costPrice: 35 },
          { id: "var_cc_large", name: "Large", sku: "BEV-002-L", barcode: "89010010022", price: 130, costPrice: 48 },
        ],
      },
      { clientId: "prod_sandwich", name: "Veg Sandwich", sku: "SNK-001", barcode: "8901002001", price: 80, costPrice: 32, taxRate: 12, category: "Snacks", unit: "pcs", stockQty: 30, lowStockThreshold: 8 },
      { clientId: "prod_croissant", name: "Butter Croissant", sku: "BAK-001", barcode: "8901003001", price: 110, costPrice: 45, category: "Bakery", unit: "pcs", stockQty: 18, lowStockThreshold: 5 },
      { clientId: "prod_water", name: "Mineral Water", sku: "BEV-003", price: 20, costPrice: 8, category: "Beverages", unit: "bottle" },
    ],
  });

  await seedDefaultTables(shopId);

  if ((await SaleRecord.countDocuments({ shopId })) === 0) {
    const day = (n) => new Date(Date.now() - n * 86400000);
    await createSale(shopId, {
      clientId: "sale_seed_1",
      date: day(2),
      items: [
        { productId: "prod_chai", name: "Masala Chai", quantity: 2, unitPrice: 30 },
        { productId: "prod_sandwich", name: "Veg Sandwich", quantity: 1, unitPrice: 80 },
      ],
      paymentMode: "Cash",
    });
    await createSale(shopId, {
      clientId: "sale_seed_2",
      date: day(1),
      customerName: "Rahul Sharma",
      customerPhone: "9876500011",
      items: [{ productId: "prod_cold_coffee", variantId: "var_cc_large", name: "Cold Coffee", variantName: "Large", quantity: 2, unitPrice: 130 }],
      paymentMode: "UPI / QR",
    });
    // Split with a credit part → khata debit for the credit portion only.
    const splitTotal = 2 * 110 * 1.05; // croissant has no own rate → shop 5%
    await createSale(shopId, {
      clientId: "sale_seed_3",
      customerName: "Priya Patel",
      customerPhone: "9876500022",
      items: [{ productId: "prod_croissant", name: "Butter Croissant", quantity: 2, unitPrice: 110 }],
      splitPayments: [
        { mode: "Cash", amount: 100 },
        { mode: "Credit / Due", amount: Math.round((splitTotal - 100) * 100) / 100 },
      ],
    });
    // Full credit sale → khata debit for the whole bill.
    await createSale(shopId, {
      clientId: "sale_seed_4",
      customerName: "Rahul Sharma",
      customerPhone: "9876500011",
      items: [{ productId: "prod_water", name: "Mineral Water", quantity: 3, unitPrice: 20 }],
      paymentMode: "Credit / Due",
    });
    await addEntry(shopId, {
      clientId: "khata_seed_payment_1",
      customerName: "Rahul Sharma",
      customerPhone: "9876500011",
      type: "credit",
      amount: 20,
      note: "Part payment (cash)",
    });
    logger.info("Seeded sample sales + khata");
  }

  const counts = {
    products: await Product.countDocuments({ shopId }),
    sales: await SaleRecord.countDocuments({ shopId }),
    khata: await KhataEntry.countDocuments({ shopId }),
  };
  logger.info(`Seed complete: ${JSON.stringify(counts)}`);
  if (disconnect) await mongoose.disconnect();
  return { shopId, counts };
}

// Run directly: `npm run seed`
if (process.argv[1] && import.meta.filename === (await import("path")).resolve(process.argv[1])) {
  seed().catch((err) => {
    logger.error("Seed error:", err);
    process.exit(1);
  });
}
