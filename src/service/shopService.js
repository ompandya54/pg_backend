import { ShopProfile } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t, validateBase64Image } from "../utils/validate.js";

const HIDDEN = "-__v -shopId -lastBillDateKey -lastBillSequence -createdAt -billCounter";

/**
 * Accepts mobile camelCase AND snake_case aliases (ShopProfile.toMap mixes both),
 * plus legacy backend names (taxId, paperWidth). taxRate is a DECIMAL 0..1.
 */
export const shopSchema = {
  name: t.str(100),
  address: t.str(300),
  phone: t.str(30),
  email: t.str(254, { lower: true }),
  footerMessage: t.str(300, { alias: ["footer_message"] }),
  gstNumber: t.str(30, { alias: ["taxId", "gst_number"] }),
  taxRate: t.num({ min: 0, max: 1, alias: ["tax_rate"] }),
  taxLabel: t.str(20, { alias: ["tax_label"] }),
  taxIdLabel: t.str(20, { alias: ["tax_id_label"] }),
  taxInclusive: t.bool({ alias: ["tax_inclusive"] }),
  splitGstCgstSgst: t.bool({ alias: ["split_gst_cgst_sgst"] }),
  currencySymbol: t.str(8, { alias: ["currency_symbol"] }),
  printerCurrencySymbol: t.str(8, { alias: ["printer_currency_symbol"] }),
  currencyCode: t.str(3, { upper: true, alias: ["currency_code"] }),
  countryCode: t.str(3, { upper: true, alias: ["country_code"] }),
  dialCode: t.str(5, { alias: ["dial_code"] }),
  locale: t.str(10),
  useLocalTimezone: t.bool({ alias: ["use_local_timezone"] }),
  logoPath: t.str(500, { alias: ["logo_path"] }),
  logoBase64: t.any({ nullable: true, alias: ["logo_base64"] }),
  upiId: t.str(100, { alias: ["upi_id"] }),
  socialHandle: t.str(100, { alias: ["social_handle"] }),
  showOrderTokenSlip: t.bool({ alias: ["show_order_token_slip"] }),
  kitchenSlipMode: t.enum(["combined", "separate"], { lower: true, alias: ["kitchen_slip_mode"] }),
  showUpiQrCode: t.bool({ alias: ["show_upi_qr_code"] }),
  showBillBarcode: t.bool({ alias: ["show_bill_barcode"] }),
  showGstDetails: t.bool({ alias: ["show_gst_details"] }),
  showCustomerInfo: t.bool({ alias: ["show_customer_info"] }),
  showStoreLogo: t.bool({ alias: ["show_store_logo"] }),
  showStoreName: t.bool({ alias: ["show_store_name"] }),
  receiptTemplate: t.enum(["modern", "classic", "cafe"], { lower: true, alias: ["receipt_template"] }),
  paperSize: t.enum(["58mm", "80mm"], { lower: true, alias: ["paper_size", "paperWidth"] }),
  defaultCustomerName: t.str(100, { alias: ["default_customer_name"] }),
  defaultCustomerPhone: t.str(20, { alias: ["default_customer_phone"] }),
  stockPolicy: t.enum(["block", "warn"], { lower: true, alias: ["stock_policy"] }),
  swiggyEnabled: t.bool(),
  swiggyOutletId: t.str(60),
  zomatoEnabled: t.bool(),
  zomatoOutletId: t.str(60),
  urbanPiperLocationId: t.str(60),
  defaultPackagingCharge: t.num({ min: 0, max: 100000 }),
  chargesTaxExcluded: t.bool(),
};

/**
 * Normalises a shop payload. lenient=true (backup restore) drops invalid
 * fields instead of rejecting the whole request.
 */
export function normalizeShopInput(payload, { lenient = false } = {}) {
  const errors = lenient ? [] : undefined;
  const update = pick(payload, shopSchema, { partial: true, errors });
  if (update.logoBase64 !== undefined) {
    try {
      update.logoBase64 = validateBase64Image(update.logoBase64, "logoBase64", 1024 * 1024);
    } catch (err) {
      if (!lenient) throw err;
      delete update.logoBase64;
    }
  }
  return update;
}

/** Lean shop settings for internal use (bill math, snapshots). Creates the doc if missing. */
export async function ensureShopProfile(shopId, select = "-logoBase64") {
  const doc = await ShopProfile.findOne({ shopId }).select(select).lean();
  if (doc) return doc;
  return ShopProfile.findOneAndUpdate(
    { shopId },
    { $setOnInsert: { shopId } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, projection: select }
  ).lean();
}

function toDto(doc) {
  const { _id, ...rest } = doc;
  return rest;
}

export async function getProfile(shopId, { omitLogo = false } = {}) {
  const select = omitLogo ? `${HIDDEN} -logoBase64` : HIDDEN;
  return toDto(await ensureShopProfile(shopId, select));
}

export async function saveProfile(shopId, payload) {
  const update = normalizeShopInput(payload);
  if (!Object.keys(update).length) throw new AppError(400, "VALIDATION_ERROR", "No profile fields provided");
  const profile = await ShopProfile.findOneAndUpdate(
    { shopId },
    { $set: update },
    { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true, projection: `${HIDDEN} -logoBase64` }
  ).lean();
  return toDto(profile);
}
