/**
 * Converters between server documents and the Printigo mobile JSON shapes
 * (lib/models/*.dart toMap/fromMap). Used by backup export/restore and sync.
 *
 * Export = mobile keys first (so the mobile app restores it as-is) + a few
 * server-only extras (serverId, barcode, costPrice per item, ...) that mobile
 * ignores but make server → server round-trips lossless.
 */
import mongoose from "mongoose";
import { isObjectId } from "../utils/queryHelper.js";
import {
  round2,
  ymd,
  totalQuantity,
  khataDueAmount,
  normalizePaymentMode,
  customerKeyOf,
  estimateMobileBill,
} from "../utils/billMath.js";
import { sanitizeBill } from "../utils/mobileBill.js";
import { normalizeProductInput, buildInsert } from "./productService.js";
import { normalizeKhataInput } from "./khataService.js";

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const numOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const strOrNull = (v, max = 200) => (v === null || v === undefined || v === "" ? null : String(v).trim().slice(0, max));
const date = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const bit = (b) => (b ? 1 : 0);

/** Picks Mongo _id / clientId from a mobile `id` (+ optional server `serverId`). */
function identity(raw) {
  const out = {};
  const sid = raw?.serverId && isObjectId(String(raw.serverId)) ? String(raw.serverId) : null;
  const id = raw?.id !== undefined && raw?.id !== null ? String(raw.id) : null;
  if (sid) out._id = new mongoose.Types.ObjectId(sid);
  else if (id && isObjectId(id)) out._id = new mongoose.Types.ObjectId(id);
  const cid = raw?.clientId ? String(raw.clientId) : id && !isObjectId(id) ? id : null;
  if (cid) out.clientId = cid.slice(0, 64);
  return out;
}

/* ------------------------------ shop ------------------------------ */

export function shopToMobile(s = {}) {
  return {
    name: s.name ?? "",
    address: s.address ?? "",
    phone: s.phone ?? "",
    footerMessage: s.footerMessage ?? "",
    taxRate: s.taxRate ?? 0,
    logoBase64: s.logoBase64 ?? null,
    currencySymbol: s.currencySymbol ?? "₹",
    showOrderTokenSlip: bit(s.showOrderTokenSlip),
    kitchen_slip_mode: s.kitchenSlipMode ?? "combined",
    upiId: s.upiId ?? "",
    socialHandle: s.socialHandle ?? "",
    gstNumber: s.gstNumber ?? "",
    showUpiQrCode: bit(s.showUpiQrCode !== false),
    showBillBarcode: bit(s.showBillBarcode),
    showGstDetails: bit(s.showGstDetails),
    showCustomerInfo: bit(s.showCustomerInfo !== false),
    showStoreLogo: bit(s.showStoreLogo !== false),
    showStoreName: bit(s.showStoreName !== false),
    receipt_template: s.receiptTemplate ?? "modern",
    paper_size: s.paperSize ?? "58mm",
    country_code: s.countryCode ?? "IN",
    currency_code: s.currencyCode ?? "INR",
    printer_currency_symbol: s.printerCurrencySymbol ?? "Rs.",
    dial_code: s.dialCode ?? "91",
    tax_label: s.taxLabel ?? "GST",
    tax_id_label: s.taxIdLabel ?? "GSTIN",
    split_gst_cgst_sgst: bit(s.splitGstCgstSgst !== false),
    use_local_timezone: bit(s.useLocalTimezone),
    // server extras
    email: s.email ?? "",
    locale: s.locale ?? "en-IN",
    taxInclusive: s.taxInclusive ?? true,
    logoPath: s.logoPath ?? "",
    defaultCustomerName: s.defaultCustomerName ?? "Walk-in Customer",
    defaultCustomerPhone: s.defaultCustomerPhone ?? "",
    stockPolicy: s.stockPolicy ?? "block",
    swiggyEnabled: Boolean(s.swiggyEnabled),
    swiggyOutletId: s.swiggyOutletId ?? "",
    zomatoEnabled: Boolean(s.zomatoEnabled),
    zomatoOutletId: s.zomatoOutletId ?? "",
    urbanPiperLocationId: s.urbanPiperLocationId ?? "",
    defaultPackagingCharge: s.defaultPackagingCharge ?? 0,
    chargesTaxExcluded: s.chargesTaxExcluded !== false,
  };
}

/* ----------------------------- products ----------------------------- */

export function productToMobile(p) {
  const out = {
    id: p.clientId || String(p._id),
    name: p.name,
    price: p.price,
    category: p.category,
    subCategory: p.subCategory,
    unit: p.unit,
    sku: p.sku,
    variants: (p.variants || []).map((v) => ({
      id: v.clientId || String(v._id),
      name: v.name,
      price: v.price,
      serverId: String(v._id),
      sku: v.sku,
      barcode: v.barcode,
      costPrice: v.costPrice,
      stockQty: v.stockQty,
      lowStockThreshold: v.lowStockThreshold,
    })),
    lowStockThreshold: p.lowStockThreshold ?? 5,
    serverId: String(p._id),
    barcode: p.barcode,
    isActive: p.isActive !== false,
    imagePath: p.imagePath || "",
  };
  if (p.costPrice !== null && p.costPrice !== undefined) out.costPrice = p.costPrice;
  if (p.taxRate !== null && p.taxRate !== undefined) out.taxRate = p.taxRate;
  if (p.trackInventory && p.stockQty !== null && p.stockQty !== undefined) out.stockQuantity = p.stockQty;
  if (p.imageBase64) out.imageBase64 = p.imageBase64;
  return out;
}

/** Returns a full insert doc, or null (with a reason) for unusable rows. */
export function productFromMobile(shopId, raw) {
  const errors = [];
  const ids = identity(raw);
  const prepared = {
    ...raw,
    id: ids._id ? String(ids._id) : undefined,
    clientId: ids.clientId,
    variants: Array.isArray(raw?.variants)
      ? raw.variants.map((v) => ({ ...v, id: v.serverId || v.id, clientId: v.clientId || (v.id && !isObjectId(String(v.id)) ? v.id : undefined) }))
      : undefined,
  };
  if (prepared.category === "" && prepared.subCategory) prepared.category = prepared.subCategory;
  const input = normalizeProductInput(prepared, { errors });
  if (!input.name) return { error: "missing name" };
  if (input.price === undefined) input.price = 0;
  try {
    return { doc: buildInsert(shopId, input) };
  } catch (err) {
    return { error: err.message || (errors[0] && errors[0].message) };
  }
}

/* ------------------------------- sales ------------------------------- */

export function saleToMobile(s) {
  const out = {
    id: s.clientId || String(s._id),
    billNumber: s.billNumber,
    date: new Date(s.date).toISOString(),
    items: (s.items || []).map((i) => {
      const it = { name: i.name, quantity: i.quantity, price: i.unitPrice };
      if (i.category) it.category = i.category;
      if (i.subCategory) it.subCategory = i.subCategory;
      if (i.variantName) it.variant = i.variantName;
      if (i.notes) it.notes = i.notes;
      if (i.taxRate !== null && i.taxRate !== undefined) it.taxRate = i.taxRate;
      if (i.productId) it.productId = i.productId;
      if (i.variantId) it.variantId = i.variantId;
      if (i.costPrice !== null && i.costPrice !== undefined) it.costPrice = i.costPrice;
      return it;
    }),
    subtotal: s.subtotal,
    taxAmount: s.taxAmount,
    discountAmount: s.discountAmount,
    grandTotal: s.grandTotal,
    customerName: s.customerName,
    customerPhone: s.customerPhone,
    paymentMode: s.paymentMode,
    serverId: String(s._id),
    billDate: s.billDate,
    taxRate: s.taxRate,
    taxLabel: s.taxLabel,
    taxInclusive: s.taxInclusive,
    packagingCharge: s.packagingCharge,
    orderChannel: s.orderChannel,
    externalOrderId: s.externalOrderId,
    shop: s.shop,
  };
  if (s.splitPayments?.length) out.splitPayments = s.splitPayments;
  if (s.tableOrToken) out.tableOrToken = s.tableOrToken;
  return out;
}

/** Mobile SalesRecord.fromMap (camel + snake) → SaleRecord doc. Totals are kept as recorded. */
export function saleFromMobile(raw) {
  const billNumber = str(raw?.billNumber ?? raw?.bill_number, 30);
  if (!billNumber) return { error: "missing billNumber" };
  const d = date(raw.date) || new Date();

  let splits = raw.splitPayments;
  if (!Array.isArray(splits) && typeof raw.split_payments === "string" && raw.split_payments) {
    try {
      splits = JSON.parse(raw.split_payments);
    } catch {
      splits = null;
    }
  }
  const splitPayments = Array.isArray(splits) && splits.length
    ? splits.slice(0, 10).map((s) => ({ mode: normalizePaymentMode(s?.mode), amount: round2(num(s?.amount)) })).filter((s) => s.amount > 0)
    : undefined;

  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 500).map((i) => {
    const quantity = Math.max(0, num(i?.quantity, 1));
    const unitPrice = Math.max(0, num(i?.unitPrice ?? i?.price));
    return {
      productId: strOrNull(i?.productId, 64),
      variantId: strOrNull(i?.variantId, 64),
      name: str(i?.name, 160) || "Item",
      variantName: strOrNull(i?.variantName ?? i?.variant, 80),
      category: str(i?.category, 60),
      subCategory: str(i?.subCategory ?? i?.sub_category, 60),
      quantity,
      unitPrice,
      costPrice: numOrNull(i?.costPrice),
      notes: strOrNull(i?.notes),
      taxRate: numOrNull(i?.taxRate),
      lineTotal: round2(quantity * unitPrice),
    };
  });

  const grandTotal = round2(Math.max(0, num(raw.grandTotal ?? raw.grand_total ?? raw.totalAmount)));
  const paymentMode = normalizePaymentMode(raw.paymentMode ?? raw.payment_mode ?? raw.paymentMethod);
  const subtotal = round2(Math.max(0, num(raw.subtotal, items.reduce((s, i) => s + i.lineTotal, 0))));
  const doc = {
    ...identity(raw),
    billNumber,
    billDate: str(raw.billDate, 10) || ymd(d),
    date: d,
    customerName: str(raw.customerName ?? raw.customer_name, 100) || "Walk-in Customer",
    customerPhone: str(raw.customerPhone ?? raw.customer_phone, 20),
    items,
    itemCount: totalQuantity(items),
    subtotal,
    discountAmount: round2(Math.max(0, num(raw.discountAmount ?? raw.discount_amount))),
    taxRate: Math.min(1, Math.max(0, num(raw.taxRate))),
    taxLabel: str(raw.taxLabel, 20) || "GST",
    taxInclusive: raw.taxInclusive === true,
    taxAmount: round2(Math.max(0, num(raw.taxAmount ?? raw.tax_amount))),
    packagingCharge: round2(Math.max(0, num(raw.packagingCharge))),
    grandTotal,
    paymentMode,
    khataDueAmount: khataDueAmount({ paymentMode, splitPayments, grandTotal }),
    tableOrToken: strOrNull(raw.tableOrToken ?? raw.table_or_token, 60),
    orderChannel: ["direct", "takeaway", "swiggy", "zomato"].includes(raw.orderChannel) ? raw.orderChannel : "direct",
    externalOrderId: str(raw.externalOrderId, 64),
    shop: raw.shop && typeof raw.shop === "object" ? raw.shop : {},
  };
  if (splitPayments?.length) doc.splitPayments = splitPayments;
  return { doc };
}

/* ------------------------------- khata ------------------------------- */

export function khataToMobile(k) {
  return {
    id: k.clientId || String(k._id),
    customer_name: k.customerName,
    customer_phone: k.customerPhone,
    type: k.type,
    amount: k.amount,
    bill_number: k.billNumber ?? null,
    note: k.note ?? null,
    date: new Date(k.date).toISOString(),
    serverId: String(k._id),
  };
}

export function khataFromMobile(raw) {
  const errors = [];
  const input = normalizeKhataInput({ ...raw, id: undefined }, { partial: true, errors });
  const name = input.customerName || "Walk-in Customer";
  if (!(input.amount > 0)) return { error: "invalid amount" };
  return {
    doc: {
      ...identity(raw),
      customerName: name,
      customerPhone: input.customerPhone || "",
      customerKey: customerKeyOf(name, input.customerPhone),
      type: input.type === "debit" ? "debit" : "credit",
      amount: round2(input.amount),
      billNumber: input.billNumber ?? null,
      note: input.note ?? null,
      date: input.date || new Date(),
    },
  };
}

/* ------------------------------- tables ------------------------------- */

export function tableToMobile(tb) {
  const out = {
    id: tb.clientId,
    name: tb.name,
    section: tb.section,
    seats: tb.seats,
    status: tb.status,
    serverId: String(tb._id),
    sortOrder: tb.sortOrder,
  };
  if (tb.activeBill) out.activeBill = tb.activeBill;
  if (tb.occupiedAt) out.occupiedAt = new Date(tb.occupiedAt).toISOString();
  if (tb.note) out.note = tb.note;
  if (tb.printedKot?.length) out.printedKotQuantities = Object.fromEntries(tb.printedKot.map((e) => [e.k, e.q]));
  if (tb.kotCount > 0) out.kotCount = tb.kotCount;
  return out;
}

export function tableFromMobile(raw, index = 0) {
  const name = str(raw?.name, 40) || `Table ${index + 1}`;
  let bill = null;
  try {
    bill = raw?.activeBill ? sanitizeBill(raw.activeBill, "activeBill") : null;
  } catch {
    bill = null;
  }
  const ids = identity(raw);
  const est = estimateMobileBill(bill);
  const status = ["available", "occupied", "billPrinted"].includes(raw?.status) ? raw.status : "available";
  const kot = raw?.printedKotQuantities && typeof raw.printedKotQuantities === "object" ? raw.printedKotQuantities : {};
  return {
    doc: {
      ...ids,
      clientId: ids.clientId || (ids._id ? `table_${String(ids._id)}` : `table_${index + 1}`),
      name,
      nameLower: name.toLowerCase(),
      section: str(raw?.section, 40) || "Main Hall",
      seats: Math.max(1, Math.round(num(raw?.seats, 4))),
      sortOrder: Number.isFinite(Number(raw?.sortOrder)) ? Number(raw.sortOrder) : index,
      status: bill ? (status === "available" ? "occupied" : status) : "available",
      activeBill: bill,
      occupiedAt: bill ? date(raw?.occupiedAt) || new Date() : null,
      note: bill ? strOrNull(raw?.note, 300) : null,
      printedKot: bill
        ? Object.entries(kot).map(([k, q]) => ({ k: String(k).slice(0, 200), q: num(q) })).filter((e) => e.q > 0)
        : [],
      kotCount: bill ? Math.max(0, Math.round(num(raw?.kotCount))) : 0,
      itemCount: est.itemCount,
      total: est.total,
    },
  };
}

/* ---------------------------- held orders ---------------------------- */

export function heldToMobile(h) {
  const out = { id: h.clientId || String(h._id), tag: h.tag, createdAt: new Date(h.createdAt).toISOString(), bill: h.bill };
  if (h.note) out.note = h.note;
  return JSON.stringify(out); // mobile stores held orders as a list of JSON strings
}

export function heldFromMobile(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { error: "invalid JSON" };
    }
  }
  let bill;
  try {
    bill = sanitizeBill(obj?.bill, "bill");
  } catch (err) {
    return { error: err.message };
  }
  if (!bill?.items?.length) return { error: "empty bill" };
  const est = estimateMobileBill(bill);
  return {
    doc: {
      ...identity(obj),
      tag: str(obj.tag, 60) || "Order",
      note: strOrNull(obj.note, 300),
      bill,
      itemCount: est.itemCount,
      estimatedTotal: est.total,
      createdAt: date(obj.createdAt) || new Date(),
    },
  };
}
