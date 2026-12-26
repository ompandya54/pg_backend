import { SaleRecord, Product, StockMovement, ShopProfile, KhataEntry, SyncTombstone } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import logger from "../utils/logger.js";
import { pick, t } from "../utils/validate.js";
import {
  parseLimit,
  parseBool,
  searchRegex,
  escapeRegex,
  isObjectId,
  applyDescCursor,
  pageOf,
} from "../utils/queryHelper.js";
import {
  round2,
  computeTotals,
  normalizeDecimalRate,
  normalizePaymentMode,
  khataDueAmount,
  splitMismatch,
  resolveOffset,
  dateKeyDDMM,
  formatBillNumber,
  ymd,
  rangeBounds,
  totalQuantity,
  customerKeyOf,
} from "../utils/billMath.js";
import { ensureShopProfile } from "./shopService.js";

const SHOP_SALE_FIELDS =
  "name address phone gstNumber footerMessage currencySymbol splitGstCgstSgst taxLabel taxIdLabel taxRate " +
  "taxInclusive chargesTaxExcluded stockPolicy useLocalTimezone defaultCustomerName";
const LIST_FIELDS = "clientId billNumber date customerName customerPhone grandTotal paymentMode tableOrToken itemCount orderChannel";
const PRODUCT_STOCK_FIELDS =
  "_id clientId name category subCategory costPrice taxRate trackInventory stockQty " +
  "variants._id variants.clientId variants.name variants.costPrice variants.stockQty";
const MAX_BILL_RETRIES = 6;

/* ----------------------------- validation ----------------------------- */

const itemSchema = {
  productId: t.str(64, { nullable: true }),
  variantId: t.str(64, { nullable: true }),
  name: t.str(160, { required: true }),
  variantName: t.str(80, { nullable: true, alias: ["variant"] }),
  category: t.str(60, { nullable: true }),
  subCategory: t.str(60, { nullable: true, alias: ["sub_category"] }),
  quantity: t.num({ gt: 0, max: 1e6, required: true }),
  unitPrice: t.num({ min: 0, max: 1e8, required: true, alias: ["price"] }),
  costPrice: t.num({ min: 0, max: 1e8, nullable: true }),
  notes: t.str(200, { nullable: true }),
  // DECIMAL (0..1). Omitted → product.taxRate/100 → bill rate.
  taxRate: t.num({ min: 0, max: 1, nullable: true }),
};

const splitRule = t.arr({ type: "object", schema: { mode: t.str(40, { required: true }), amount: t.num({ min: 0, max: 1e9, required: true }) } }, {
  max: 10,
  nullable: true,
  alias: ["split_payments"],
});

const saleSchema = {
  clientId: t.str(64, { alias: ["id"] }),
  billNumber: t.str(30, { alias: ["bill_number"], pattern: /^[A-Za-z0-9#\-/_.]+$/ }),
  date: t.date(),
  customerName: t.str(100, { alias: ["customer_name"] }),
  customerPhone: t.str(20, { alias: ["customer_phone"] }),
  items: t.arr({ type: "object", schema: itemSchema }, { required: true, min: 1, max: 500 }),
  discount: t.any({ alias: ["discountAmount", "discount_amount"] }),
  taxRate: t.num({ min: 0, max: 1, alias: ["tax_rate"] }),
  taxInclusive: t.bool({ alias: ["tax_inclusive"] }),
  packagingCharge: t.num({ min: 0, max: 1e6 }),
  paymentMode: t.str(40, { alias: ["paymentMethod", "payment_mode"] }),
  splitPayments: splitRule,
  tableOrToken: t.str(60, { nullable: true, alias: ["table_or_token"] }),
  orderChannel: t.enum(["direct", "takeaway", "swiggy", "zomato"], { lower: true }),
  externalOrderId: t.str(64),
  tzOffsetMinutes: t.int({ min: -720, max: 840 }),
  // Optional client expectation; rejected if it disagrees with server math by >= 0.05.
  grandTotal: t.num({ min: 0, alias: ["totalAmount", "grand_total"] }),
};

function parseDiscount(raw, subtotal) {
  if (raw === undefined || raw === null || raw === "") return 0;
  if (typeof raw === "object") {
    const value = Number(raw.value);
    if (!Number.isFinite(value) || value < 0) throw new AppError(400, "VALIDATION_ERROR", "Invalid discount value");
    return raw.kind === "percent" ? (subtotal * Math.min(value, 100)) / 100 : value;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new AppError(400, "VALIDATION_ERROR", "Invalid discount");
  return n;
}

function normalizeSplits(splits) {
  if (!Array.isArray(splits) || splits.length === 0) return undefined;
  return splits.filter((s) => s.amount > 0).map((s) => ({ mode: normalizePaymentMode(s.mode), amount: round2(s.amount) }));
}

/* ------------------------------ stock ------------------------------ */

/** Inventory key for a line: variant stock if the variant tracks its own stock, else product stock. */
function stockTarget(product, variant) {
  if (!product || !product.trackInventory) return null;
  if (variant && typeof variant.stockQty === "number") {
    return { key: `${product._id}:${variant._id}`, productId: product._id, variantId: variant._id, name: `${product.name} (${variant.name})`, available: variant.stockQty };
  }
  if (typeof product.stockQty === "number") {
    return { key: `${product._id}:`, productId: product._id, variantId: null, name: product.name, available: product.stockQty };
  }
  return null;
}

function resolveRefs(productById, item) {
  const product = item.productId ? productById.get(String(item.productId)) || null : null;
  const variant = product && item.variantId
    ? (product.variants || []).find((v) => String(v._id) === String(item.variantId) || v.clientId === item.variantId) || null
    : null;
  return { product, variant };
}

function accumulate(map, target, qty) {
  if (!target) return;
  const cur = map.get(target.key) || { ...target, qty: 0 };
  cur.qty += qty;
  map.set(target.key, cur);
}

async function fetchProducts(shopId, refs) {
  const unique = [...new Set(refs.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const ids = unique.filter(isObjectId);
  const cids = unique.filter((r) => !isObjectId(r));
  const rows = await Product.find({ shopId, $or: [{ _id: { $in: ids } }, { clientId: { $in: cids } }] })
    .select(PRODUCT_STOCK_FIELDS)
    .lean();
  const map = new Map();
  for (const p of rows) {
    map.set(String(p._id), p);
    if (p.clientId) map.set(p.clientId, p);
  }
  return map;
}

function stockUpdate(shopId, d, block) {
  const dec = d.qty > 0;
  const filter = { _id: d.productId, shopId };
  if (d.variantId) {
    filter.variants = dec && block ? { $elemMatch: { _id: d.variantId, stockQty: { $gte: d.qty } } } : { $elemMatch: { _id: d.variantId } };
    return { filter, update: { $inc: { "variants.$.stockQty": -d.qty } }, projection: { variants: { $elemMatch: { _id: d.variantId } } } };
  }
  if (dec && block) filter.stockQty = { $gte: d.qty };
  return { filter, update: { $inc: { stockQty: -d.qty } }, projection: { stockQty: 1 } };
}

async function rollbackStock(shopId, applied) {
  if (!applied.length) return;
  await Promise.all(
    applied.map((a) => {
      const { filter, update } = stockUpdate(shopId, { ...a.d, qty: -a.d.qty }, false);
      return Product.updateOne(filter, update).catch((err) => logger.error("Stock rollback failed", err.message));
    })
  );
}

/**
 * Applies stock deltas (qty > 0 = decrement) with one atomic conditional
 * findOneAndUpdate per product, all in parallel. If any decrement cannot be
 * satisfied (policy "block"), every applied change is compensated and 409 is thrown.
 * Works on standalone MongoDB (no transactions needed).
 */
export async function applyStockDeltas(shopId, deltas, { block = true } = {}) {
  const list = deltas.filter((d) => d.qty !== 0);
  if (!list.length) return { applied: [], warnings: [] };

  const results = await Promise.all(
    list.map(async (d) => {
      const { filter, update, projection } = stockUpdate(shopId, d, block);
      try {
        const after = await Product.findOneAndUpdate(filter, update, { returnDocument: "after", projection }).lean();
        if (!after) return { d, ok: false };
        const newStock = d.variantId ? after.variants?.[0]?.stockQty ?? 0 : after.stockQty ?? 0;
        return { d, ok: true, newStock, previousStock: newStock + d.qty };
      } catch (error) {
        return { d, ok: false, error };
      }
    })
  );

  const applied = results.filter((r) => r.ok);
  const errored = results.find((r) => r.error);
  if (errored) {
    await rollbackStock(shopId, applied);
    throw errored.error;
  }
  const failed = results.filter((r) => !r.ok && r.d.qty > 0);
  if (failed.length) {
    await rollbackStock(shopId, applied);
    throw new AppError(
      409,
      "INSUFFICIENT_STOCK",
      `Out of stock: ${failed.map((f) => `${f.d.name} (only ${f.d.available} left)`).join(", ")}`,
      failed.map((f) => ({ name: f.d.name, productId: String(f.d.productId), variantId: f.d.variantId ? String(f.d.variantId) : null, requested: f.d.qty, available: f.d.available }))
    );
  }
  const warnings = applied.filter((a) => a.newStock < 0).map((a) => ({ name: a.d.name, stock: a.newStock }));
  return { applied, warnings };
}

async function recordMovements(shopId, applied, referenceId, reasonFor) {
  if (!applied.length) return;
  try {
    await StockMovement.insertMany(
      applied.map((a) => ({
        shopId,
        productId: a.d.productId,
        variantId: a.d.variantId ? String(a.d.variantId) : null,
        changeQty: -a.d.qty,
        previousStock: a.previousStock,
        newStock: a.newStock,
        reason: reasonFor(a.d),
        referenceId,
        note: `Bill ${referenceId}`,
      })),
      { ordered: false }
    );
  } catch (err) {
    logger.error("StockMovement insert failed", err.message);
  }
}

/* --------------------------- bill numbering --------------------------- */

/** Atomic daily counter: `<DD><MM><seq>`, reset when the shop-local date key changes. */
async function nextBillNumber(shopId, date, offset) {
  const key = dateKeyDDMM(date, offset);
  const doc = await ShopProfile.findOneAndUpdate(
    { shopId },
    [
      {
        $set: {
          lastBillSequence: {
            $cond: [{ $eq: ["$lastBillDateKey", key] }, { $add: [{ $ifNull: ["$lastBillSequence", 0] }, 1] }, 1],
          },
          lastBillDateKey: key,
        },
      },
    ],
    { updatePipeline: true, returnDocument: "after", projection: { lastBillSequence: 1 } }
  ).lean();
  return formatBillNumber(date, doc.lastBillSequence, offset);
}

/** After a collision (restored / client-numbered / last year's bills), move the counter past existing numbers. */
async function bumpSequencePastExisting(shopId, date, offset) {
  const key = dateKeyDDMM(date, offset);
  const rows = await SaleRecord.find({ shopId, billNumber: new RegExp(`^${escapeRegex(key)}\\d+$`) })
    .select("-_id billNumber")
    .lean();
  const max = rows.reduce((m, r) => Math.max(m, Number(r.billNumber.slice(key.length)) || 0), 0);
  await ShopProfile.updateOne({ shopId }, [
    {
      $set: {
        lastBillSequence: { $max: [{ $cond: [{ $eq: ["$lastBillDateKey", key] }, "$lastBillSequence", 0] }, max] },
        lastBillDateKey: key,
      },
    },
  ], { updatePipeline: true });
}

/* ------------------------------- khata ------------------------------- */

/**
 * Keeps EXACTLY ONE auto debit entry per bill (mobile recordBillKhataEntry):
 * `{ billNumber, type: "debit", note: "Bill <no>" }` — upsert when due > 0, delete when 0.
 */
export async function syncBillKhata(shopId, sale, { mayExist = true } = {}) {
  const note = `Bill ${sale.billNumber}`;
  const filter = { shopId, billNumber: sale.billNumber, type: "debit", note };
  const due = round2(sale.khataDueAmount || 0);

  if (!(due > 0)) {
    if (!mayExist) return;
    const stale = await KhataEntry.find(filter).select("_id clientId").lean();
    if (stale.length) {
      await KhataEntry.deleteMany({ shopId, _id: { $in: stale.map((s) => s._id) } });
      await SyncTombstone.insertMany(stale.map((s) => ({ shopId, entity: "khata", refId: String(s._id), clientId: s.clientId || null })));
    }
    return;
  }

  const customerName = (sale.customerName || "").trim() || "Walk-in Customer";
  const customerPhone = (sale.customerPhone || "").trim();
  const kept = await KhataEntry.findOneAndUpdate(
    filter,
    { $set: { customerName, customerPhone, customerKey: customerKeyOf(customerName, customerPhone), amount: due, date: sale.date } },
    { upsert: true, returnDocument: "after", projection: { _id: 1 } }
  ).lean();
  if (mayExist) await KhataEntry.deleteMany({ ...filter, _id: { $ne: kept._id } }); // older duplicates
}

/* ------------------------------- DTOs ------------------------------- */

function compact(sale, extra = {}) {
  const out = {
    id: String(sale._id),
    billNumber: sale.billNumber,
    billDate: sale.billDate,
    date: sale.date,
    subtotal: sale.subtotal,
    discountAmount: sale.discountAmount,
    taxAmount: sale.taxAmount,
    packagingCharge: sale.packagingCharge,
    grandTotal: sale.grandTotal,
    paymentMode: sale.paymentMode,
    khataDueAmount: sale.khataDueAmount,
    itemCount: sale.itemCount,
    ...extra,
  };
  if (sale.clientId) out.clientId = sale.clientId;
  if (sale.splitPayments?.length) out.splitPayments = sale.splitPayments;
  return out;
}

export function saleDto(s) {
  if (!s) return null;
  const { _id, __v, shopId, createdAt, ...rest } = s;
  return { id: String(_id), ...rest };
}

/* ------------------------------- create ------------------------------- */

/**
 * Create OR idempotent upsert (by billNumber / clientId).
 * opts.allowOversell: internal callers (aggregator) skip the stock block.
 */
export async function createSale(shopId, body, opts = {}) {
  const input = pick(body, saleSchema);
  const shop = await ensureShopProfile(shopId, SHOP_SALE_FIELDS);
  const offset = resolveOffset(shop, input.tzOffsetMinutes);

  // 0) existing bill (idempotent upsert target)
  const or = [];
  if (input.billNumber) or.push({ billNumber: input.billNumber });
  if (input.clientId) or.push({ clientId: input.clientId });
  const existing = or.length
    ? await SaleRecord.findOne({ shopId, $or: or }).select("_id billNumber clientId date items.productId items.variantId items.quantity").lean()
    : null;

  // 1) ALL referenced products (new + previous lines) in ONE query
  const productById = await fetchProducts(shopId, [
    ...input.items.map((i) => i.productId),
    ...(existing?.items || []).map((i) => i.productId),
  ]);

  // 2) lines
  const lines = input.items.map((it) => {
    const { product, variant } = resolveRefs(productById, it);
    return {
      productId: product ? String(product._id) : it.productId ?? null,
      variantId: variant ? String(variant._id) : it.variantId ?? null,
      name: it.name,
      variantName: it.variantName ?? variant?.name ?? null,
      category: it.category ?? product?.category ?? "",
      subCategory: it.subCategory ?? product?.subCategory ?? "",
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      costPrice: it.costPrice ?? variant?.costPrice ?? product?.costPrice ?? null,
      notes: it.notes ?? null,
      // Unit gotcha: product taxRate is a percent; bill items are decimals.
      taxRate: it.taxRate !== undefined ? it.taxRate : product && product.taxRate != null ? product.taxRate / 100 : null,
      _target: stockTarget(product, variant),
    };
  });

  // 3) totals (exact mobile math)
  const subtotalRaw = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const totals = computeTotals({
    items: lines,
    discount: parseDiscount(input.discount, subtotalRaw),
    taxRate: input.taxRate ?? normalizeDecimalRate(shop.taxRate),
    taxInclusive: input.taxInclusive ?? Boolean(shop.taxInclusive),
    packagingCharge: input.packagingCharge ?? 0,
    chargesTaxExcluded: shop.chargesTaxExcluded !== false,
  });
  if (input.grandTotal !== undefined && Math.abs(input.grandTotal - totals.grandTotal) >= 0.05) {
    throw new AppError(409, "TOTAL_MISMATCH", "Bill total does not match server calculation", {
      expected: totals.grandTotal,
      received: input.grandTotal,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
    });
  }

  // 4) payment
  const splitPayments = normalizeSplits(input.splitPayments);
  if (splitPayments) {
    const sum = splitMismatch(splitPayments, totals.grandTotal);
    if (sum !== null) {
      throw new AppError(400, "SPLIT_MISMATCH", `Split payments (${sum}) must add up to the bill total (${totals.grandTotal})`, {
        splitTotal: sum,
        grandTotal: totals.grandTotal,
      });
    }
  }
  const paymentMode = normalizePaymentMode(input.paymentMode ?? (splitPayments ? "Split" : "Cash"));
  const due = khataDueAmount({ paymentMode, splitPayments, grandTotal: totals.grandTotal });

  // 5) stock deltas = new needs - previously consumed (edit-safe, replay-safe)
  const needs = new Map();
  for (const l of lines) accumulate(needs, l._target, l.quantity);
  for (const it of existing?.items || []) {
    const { product, variant } = resolveRefs(productById, it);
    accumulate(needs, stockTarget(product, variant), -it.quantity);
  }
  const block = !opts.allowOversell && shop.stockPolicy !== "warn";
  const { applied, warnings } = await applyStockDeltas(shopId, [...needs.values()], { block });

  // 6) persist
  const date = input.date || existing?.date || new Date();
  const doc = {
    shopId,
    date,
    billDate: ymd(date, offset),
    customerName: input.customerName || shop.defaultCustomerName || "Walk-in Customer",
    customerPhone: input.customerPhone || "",
    items: totals.lines.map(({ _target, ...l }) => l),
    itemCount: totalQuantity(lines),
    subtotal: totals.subtotal,
    discountAmount: totals.discountAmount,
    taxRate: totals.taxRate,
    taxLabel: shop.taxLabel || "GST",
    taxInclusive: input.taxInclusive ?? Boolean(shop.taxInclusive),
    taxAmount: totals.taxAmount,
    packagingCharge: totals.packagingCharge,
    grandTotal: totals.grandTotal,
    paymentMode,
    khataDueAmount: due,
    tableOrToken: input.tableOrToken || null,
    orderChannel: input.orderChannel || "direct",
    externalOrderId: input.externalOrderId || "",
    shop: {
      name: shop.name || "",
      address: shop.address || "",
      phone: shop.phone || "",
      gstNumber: shop.gstNumber || "",
      footerMessage: shop.footerMessage || "",
      currencySymbol: shop.currencySymbol || "₹",
      splitGstCgstSgst: shop.splitGstCgstSgst !== false,
      taxLabel: shop.taxLabel || "GST",
      taxIdLabel: shop.taxIdLabel || "GSTIN",
    },
  };
  if (input.clientId) doc.clientId = input.clientId;

  let saved;
  try {
    if (existing) {
      const update = { $set: { ...doc, billNumber: input.billNumber || existing.billNumber } };
      if (splitPayments) update.$set.splitPayments = splitPayments;
      else update.$unset = { splitPayments: 1 };
      saved = await SaleRecord.findOneAndUpdate({ _id: existing._id, shopId }, update, { returnDocument: "after", projection: "-items -shop" }).lean();
    } else {
      if (splitPayments) doc.splitPayments = splitPayments;
      for (let attempt = 0; ; attempt++) {
        doc.billNumber = input.billNumber || (await nextBillNumber(shopId, date, offset));
        try {
          saved = (await SaleRecord.create(doc)).toObject();
          break;
        } catch (err) {
          const billClash = err?.code === 11000 && err.keyPattern?.billNumber && !input.billNumber;
          if (!billClash || attempt >= MAX_BILL_RETRIES) throw err;
          await bumpSequencePastExisting(shopId, date, offset);
        }
      }
    }
  } catch (err) {
    await rollbackStock(shopId, applied);
    throw err;
  }

  await recordMovements(shopId, applied, saved.billNumber, (d) => (d.qty > 0 ? "sale" : "return"));
  await syncBillKhata(shopId, saved, { mayExist: Boolean(existing) });

  const extra = { created: !existing };
  if (warnings.length) extra.stockWarnings = warnings;
  return compact(saved, extra);
}

/* ------------------------------- reads ------------------------------- */

function saleFilter(shopId, idOrNumber) {
  const key = String(idOrNumber || "").trim();
  if (!key) throw new AppError(400, "VALIDATION_ERROR", "id is required");
  return isObjectId(key) ? { shopId, _id: key } : { shopId, $or: [{ clientId: key }, { billNumber: key }] };
}

export async function listSales(shopId, q = {}) {
  const query = { shopId };
  const offset = Number.isFinite(Number(q.tzOffsetMinutes)) ? Number(q.tzOffsetMinutes) : undefined;
  const { start, end } = rangeBounds(q.from, q.to, offset ?? undefined);
  if (start || end) {
    query.date = {};
    if (start) query.date.$gte = start;
    if (end) query.date.$lte = end;
  }

  const mode = q.paymentMode || q.paymentMethod;
  if (mode && mode !== "all") {
    query.paymentMode = String(mode).toLowerCase() === "credit" ? /credit|due|khata|udhar/i : normalizePaymentMode(mode);
  }
  if (q.orderChannel && q.orderChannel !== "all") query.orderChannel = String(q.orderChannel).toLowerCase();

  const rx = searchRegex(q.search);
  if (rx) query.$or = [{ billNumber: rx }, { customerName: rx }, { customerPhone: rx }];

  const includeItems = parseBool(q.includeItems);
  const limit = parseLimit(q.limit, 50, includeItems ? 500 : 200);
  const countQuery = { ...query };
  applyDescCursor(query, "date", q.cursor);

  const projection = includeItems ? "-__v -shopId -createdAt -updatedAt" : LIST_FIELDS;
  const [rows, total] = await Promise.all([
    SaleRecord.find(query).select(projection).sort({ date: -1, _id: -1 }).limit(limit + 1).lean(),
    parseBool(q.withCount) ? SaleRecord.countDocuments(countQuery) : Promise.resolve(undefined),
  ]);
  const page = pageOf(rows, limit, "date", saleDto);
  if (total !== undefined) page.total = total;
  return page;
}

export async function getSale(shopId, id) {
  const sale = await SaleRecord.findOne(saleFilter(shopId, id)).select("-__v -shopId").lean();
  if (!sale) throw new AppError(404, "NOT_FOUND", "Sale record not found");
  return saleDto(sale);
}

/* ------------------------------ updates ------------------------------ */

export async function updateSalePayment(shopId, id, body) {
  const input = pick(body, { paymentMode: t.str(40, { alias: ["paymentMethod", "payment_mode"] }), splitPayments: splitRule });
  const sale = await SaleRecord.findOne(saleFilter(shopId, id)).select("_id billNumber grandTotal paymentMode").lean();
  if (!sale) throw new AppError(404, "NOT_FOUND", "Sale record not found");

  const splitPayments = normalizeSplits(input.splitPayments);
  if (splitPayments) {
    const sum = splitMismatch(splitPayments, sale.grandTotal);
    if (sum !== null) {
      throw new AppError(400, "SPLIT_MISMATCH", `Split payments (${sum}) must add up to the bill total (${sale.grandTotal})`);
    }
  }
  const paymentMode = normalizePaymentMode(input.paymentMode ?? (splitPayments ? "Split" : sale.paymentMode));
  const due = khataDueAmount({ paymentMode, splitPayments, grandTotal: sale.grandTotal });

  const update = { $set: { paymentMode, khataDueAmount: due } };
  if (splitPayments) update.$set.splitPayments = splitPayments;
  else update.$unset = { splitPayments: 1 }; // switching to a single mode clears old splits

  const saved = await SaleRecord.findOneAndUpdate({ _id: sale._id, shopId }, update, { returnDocument: "after", projection: "-items -shop" }).lean();
  await syncBillKhata(shopId, saved, { mayExist: true });
  return compact(saved);
}

/** Void: deletes the bill, restores tracked stock and removes its auto khata debit. */
export async function voidSale(shopId, id) {
  const sale = await SaleRecord.findOneAndDelete(saleFilter(shopId, id), {
    projection: { _id: 1, clientId: 1, billNumber: 1, items: 1 },
  }).lean();
  if (!sale) throw new AppError(404, "NOT_FOUND", "Sale record not found");

  const productById = await fetchProducts(shopId, sale.items.map((i) => i.productId));
  const restore = new Map();
  for (const it of sale.items) {
    const { product, variant } = resolveRefs(productById, it);
    accumulate(restore, stockTarget(product, variant), -it.quantity);
  }
  const { applied } = await applyStockDeltas(shopId, [...restore.values()], { block: false });
  await Promise.all([
    recordMovements(shopId, applied, sale.billNumber, () => "void"),
    syncBillKhata(shopId, { billNumber: sale.billNumber, khataDueAmount: 0 }, { mayExist: true }),
    SyncTombstone.create({ shopId, entity: "sale", refId: String(sale._id), clientId: sale.clientId || null }),
  ]);
  return { id: String(sale._id), billNumber: sale.billNumber, restoredItems: applied.length };
}

/* ------------------------------ import ------------------------------ */

/**
 * Sync/import mode: stores client-computed records as-is (no stock, no khata
 * side-effects — the device already applied them). Upserts by billNumber.
 */
/**
 * Sync import (no stock/khata side effects). A sale is identified by its device
 * `clientId` (legacy rows without one: by `billNumber`).
 *
 * Bill numbers are allocated offline on each device (`<DD><MM><seq>`), so two
 * devices — or the same day a year later — can produce the same number. A new
 * sale whose number already belongs to a *different* sale is stored as
 * `<billNumber>-2`, `-3`, … and listed in `renamed` so the device can update its
 * copy. A sale already on the server keeps the number the server gave it.
 */
export async function importSaleDocs(shopId, docs) {
  const out = { inserted: 0, updated: 0, failed: [], renamed: [] };
  if (!docs.length) return out;

  const clientIds = docs.map((d) => d.clientId).filter(Boolean);
  const existing = await SaleRecord.find({ shopId, $or: [{ clientId: { $in: clientIds } }, { billNumber: { $in: docs.map((d) => d.billNumber) } }] })
    .select("_id clientId billNumber")
    .lean();
  const byClient = new Map(existing.filter((e) => e.clientId).map((e) => [e.clientId, e]));
  const owners = new Map(existing.map((e) => [e.billNumber, e]));

  // Which incoming *new* sales collide with another sale's bill number (or with each other)?
  const taken = new Set(existing.map((e) => e.billNumber));
  const claimedInBatch = new Set();
  const planned = docs.map((d) => {
    if (!d.clientId) return { d, billNumber: d.billNumber, legacy: true };
    const mine = byClient.get(d.clientId);
    if (mine) return { d, billNumber: mine.billNumber };
    const owner = owners.get(d.billNumber);
    // `owner` cannot be this sale (its clientId would have matched above), so any owner is a clash.
    const clash = Boolean(owner) || claimedInBatch.has(d.billNumber);
    claimedInBatch.add(d.billNumber);
    return { d, billNumber: d.billNumber, clash };
  });

  const clashes = planned.filter((p) => p.clash);
  if (clashes.length) {
    const bases = [...new Set(clashes.map((p) => p.d.billNumber))];
    const suffixed = await SaleRecord.find({ shopId, billNumber: { $regex: `^(${bases.map(escapeRegex).join("|")})-\\d+$` } })
      .select("-_id billNumber")
      .lean();
    for (const r of suffixed) taken.add(r.billNumber);
    for (const p of planned) if (!p.clash) taken.add(p.billNumber);
    for (const p of clashes) {
      let n = 2;
      while (taken.has(`${p.d.billNumber}-${n}`)) n++;
      p.billNumber = `${p.d.billNumber}-${n}`;
      taken.add(p.billNumber);
    }
  }

  const ops = planned.map(({ d: { _id, ...d }, billNumber, legacy }) => {
    const set = { ...d, billNumber, shopId };
    const filter = legacy ? { shopId, billNumber } : { shopId, clientId: d.clientId };
    return { updateOne: { filter, update: _id ? { $set: set, $setOnInsert: { _id } } : { $set: set }, upsert: true } };
  });
  for (const p of planned) {
    if (p.d.clientId && p.billNumber !== p.d.billNumber) out.renamed.push({ clientId: p.d.clientId, from: p.d.billNumber, billNumber: p.billNumber });
  }

  try {
    const res = await SaleRecord.bulkWrite(ops, { ordered: false });
    out.inserted = res.upsertedCount;
    out.updated = res.matchedCount;
  } catch (err) {
    const res = err.result || {};
    out.inserted = res.upsertedCount ?? 0;
    out.updated = res.matchedCount ?? 0;
    out.failed = (err.writeErrors || []).slice(0, 50).map((we) => ({ billNumber: planned[we.index]?.billNumber, message: we.errmsg }));
    const failedIdx = new Set((err.writeErrors || []).map((we) => we.index));
    out.renamed = out.renamed.filter((r) => !failedIdx.has(planned.findIndex((p) => p.d.clientId === r.clientId)));
  }
  return out;
}


/**
 * "Clear sales history" (mobile sales summary screen): deletes EVERY sale of the
 * shop and resets the daily bill counter, exactly like the app. Khata entries and
 * product stock are left untouched. Requires an explicit confirm flag.
 * Other devices learn about it via one wildcard sync tombstone: { entity: "sale", id: "*" }.
 */
export async function clearSalesHistory(shopId, { confirm } = {}) {
  if (confirm !== true) {
    throw new AppError(400, "CONFIRM_REQUIRED", "Send confirm=true to permanently delete ALL sales history. This cannot be undone.");
  }
  const { deletedCount } = await SaleRecord.deleteMany({ shopId });
  await Promise.all([
    ShopProfile.updateOne({ shopId }, { $set: { lastBillDateKey: "", lastBillSequence: 0 } }),
    SyncTombstone.create({ shopId, entity: "sale", refId: "*", clientId: null }),
  ]);
  return { deleted: deletedCount, billSequenceReset: true };
}
