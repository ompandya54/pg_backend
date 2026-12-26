import mongoose from "mongoose";
import {
  ShopProfile,
  Category,
  SubCategory,
  Product,
  SaleRecord,
  KhataEntry,
  DiningTable,
  HeldOrder,
  SyncTombstone,
} from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { isObjectId } from "../utils/queryHelper.js";
import { productDto, batchUpsertProducts, applyStockDeltas } from "./productService.js";
import { saleDto, importSaleDocs } from "./saleService.js";
import { tableDto } from "./tableService.js";
import { saleFromMobile, khataFromMobile, tableFromMobile, heldFromMobile } from "./mobileMapper.js";

const MAX_PUSH = 500;
const DEFAULT_PULL = 500;
const MAX_PULL = 1000;

const ENTITIES = {
  products: { model: Product, select: "-__v -shopId -imageBase64 -createdAt", map: productDto },
  sales: { model: SaleRecord, select: "-__v -shopId -createdAt", map: saleDto },
  khata: { model: KhataEntry, select: "-__v -shopId -createdAt", map: (d) => ({ ...d, id: String(d._id), _id: undefined }) },
  tables: { model: DiningTable, select: "-__v -shopId -nameLower -rev -createdAt", map: (d) => tableDto(d) },
  heldOrders: { model: HeldOrder, select: "-__v -shopId", map: (d) => ({ ...d, id: String(d._id), _id: undefined }) },
};

const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function decode(token) {
  try {
    return JSON.parse(Buffer.from(String(token), "base64url").toString("utf8"));
  } catch {
    throw new AppError(400, "INVALID_CURSOR", "cursor is malformed");
  }
}

/**
 * Delta pull. First call: `?since=<ISO>` (omit for a full pull). If `nextCursor`
 * is returned, call again with `?cursor=`; when it is null, store `syncTime`
 * as the next `since`. Every entity is keyset-paged on (updatedAt, _id).
 */
export async function pull(shopId, q = {}) {
  const limit = Math.min(Math.max(Number.parseInt(q.limit, 10) || DEFAULT_PULL, 1), MAX_PULL);
  let state;
  if (q.cursor) {
    state = decode(q.cursor);
  } else {
    const since = q.since ? new Date(q.since) : new Date(0);
    if (Number.isNaN(since.getTime())) throw new AppError(400, "VALIDATION_ERROR", "since must be an ISO date");
    state = { s: since.getTime(), t: Date.now(), pos: {}, done: [] };
  }
  const since = new Date(state.s);
  const syncTime = new Date(state.t);

  const out = { syncTime: syncTime.toISOString() };
  const next = { ...state, pos: { ...state.pos }, done: [...state.done] };
  let more = false;

  await Promise.all(
    Object.entries(ENTITIES).map(async ([name, cfg]) => {
      if (state.done.includes(name)) {
        out[name] = [];
        return;
      }
      const pos = state.pos[name];
      const query = { shopId, updatedAt: { $lte: syncTime } };
      if (pos) {
        const at = new Date(pos[0]);
        query.$or = [{ updatedAt: { $gt: at } }, { updatedAt: at, _id: { $gt: new mongoose.Types.ObjectId(pos[1]) } }];
      } else {
        query.updatedAt.$gt = since;
      }
      const rows = await cfg.model.find(query).select(cfg.select).sort({ updatedAt: 1, _id: 1 }).limit(limit + 1).lean();
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      out[name] = page.map(cfg.map);
      if (hasMore) {
        const last = page[page.length - 1];
        next.pos[name] = [new Date(last.updatedAt).getTime(), String(last._id)];
        more = true;
      } else {
        next.done.push(name);
      }
    })
  );

  // Small collections: only on the first page.
  if (!q.cursor) {
    const [shop, categories, subcategories, deleted] = await Promise.all([
      ShopProfile.findOne({ shopId, updatedAt: { $gt: since } }).select("-_id -__v -shopId -logoBase64 -lastBillDateKey -lastBillSequence -createdAt").lean(),
      Category.find({ shopId, updatedAt: { $gt: since } }).select("-_id name isCustom isDeleted").lean(),
      SubCategory.find({ shopId, updatedAt: { $gt: since } }).select("-_id categoryName name isCustom isDeleted").lean(),
      SyncTombstone.find({ shopId, deletedAt: { $gt: since, $lte: syncTime } }).select("-_id entity refId clientId deletedAt").sort({ deletedAt: 1 }).limit(5000).lean(),
    ]);
    out.shop = shop;
    out.categories = categories;
    out.subcategories = subcategories;
    out.deleted = deleted.map((d) => ({ entity: d.entity, id: d.refId, clientId: d.clientId, deletedAt: d.deletedAt }));
  }

  out.nextCursor = more ? encode(next) : null;
  return out;
}

/* ------------------------------------ push ------------------------------------ */

function capped(list, name) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new AppError(400, "VALIDATION_ERROR", `${name} must be an array`);
  if (list.length > MAX_PUSH) throw new AppError(400, "VALIDATION_ERROR", `At most ${MAX_PUSH} ${name} per push`);
  return list;
}

/** Bulk upsert by clientId (or _id). Docs without either are inserted. */
async function upsertDocs(model, shopId, docs) {
  if (!docs.length) return { inserted: 0, updated: 0, failed: 0 };
  const ops = docs.map(({ _id, clientId, ...rest }) => {
    if (_id) return { updateOne: { filter: { shopId, _id }, update: { $set: { ...rest, ...(clientId ? { clientId } : {}), shopId } }, upsert: true } };
    if (clientId) return { updateOne: { filter: { shopId, clientId }, update: { $set: { ...rest, shopId } }, upsert: true } };
    return { insertOne: { document: { ...rest, shopId } } };
  });
  try {
    const r = await model.bulkWrite(ops, { ordered: false });
    return { inserted: r.insertedCount + r.upsertedCount, updated: r.matchedCount, failed: 0 };
  } catch (err) {
    const r = err.result || {};
    return { inserted: (r.insertedCount ?? 0) + (r.upsertedCount ?? 0), updated: r.matchedCount ?? 0, failed: err.writeErrors?.length ?? ops.length };
  }
}

function convert(list, fn) {
  let invalid = 0;
  const docs = [];
  list.forEach((raw, i) => {
    const res = fn(raw, i);
    if (res?.doc) docs.push(res.doc);
    else invalid++;
  });
  return { docs, invalid };
}

const DELETE_TARGETS = {
  product: Product,
  sale: SaleRecord,
  khata: KhataEntry,
  table: DiningTable,
  heldOrder: HeldOrder,
};

/**
 * Applies a device batch in "import" mode: records are stored as the device
 * computed them (no stock or khata side-effects — the device already applied those).
 * Body: { products, sales, khata, tables, heldOrders, stockMovements, deleted: [{ entity, id|clientId }] } (mobile or server shapes).
 * Products sent without `stockQty` keep their server stock; stock changes travel as `stockMovements` deltas.
 */
export async function push(shopId, body = {}) {
  const result = {};

  const products = capped(body.products, "products");
  if (products.length) {
    const r = await batchUpsertProducts(shopId, { products });
    result.products = { inserted: r.inserted, updated: r.updated, failed: r.skippedCount };
  }

  const sales = convert(capped(body.sales ?? body.sales_records, "sales"), (raw) => saleFromMobile(raw));
  if (sales.docs.length || sales.invalid) {
    const r = await importSaleDocs(shopId, sales.docs);
    result.sales = { inserted: r.inserted, updated: r.updated, failed: r.failed.length + sales.invalid, renamed: r.renamed };
  }

  // Offline stock changes as deltas (after products, so newly pushed products resolve).
  const movements = capped(body.stockMovements ?? body.stock_movements, "stockMovements");
  if (movements.length) result.stockMovements = await applyStockDeltas(shopId, movements);

  const khata = convert(capped(body.khata ?? body.khata_entries, "khata"), (raw) => khataFromMobile(raw));
  if (khata.docs.length || khata.invalid) {
    const r = await upsertDocs(KhataEntry, shopId, khata.docs);
    result.khata = { ...r, failed: r.failed + khata.invalid };
  }

  const tables = convert(capped(body.tables ?? body.dining_tables, "tables"), (raw, i) => tableFromMobile(raw, i));
  if (tables.docs.length || tables.invalid) {
    const r = await upsertDocs(DiningTable, shopId, tables.docs);
    result.tables = { ...r, failed: r.failed + tables.invalid };
  }

  const held = convert(capped(body.heldOrders ?? body.held_orders, "heldOrders"), (raw) => heldFromMobile(raw));
  if (held.docs.length || held.invalid) {
    const r = await upsertDocs(HeldOrder, shopId, held.docs);
    result.heldOrders = { ...r, failed: r.failed + held.invalid };
  }

  const deleted = capped(body.deleted, "deleted");
  if (deleted.length) {
    let count = 0;
    const tombstones = [];
    for (const [entity, model] of Object.entries(DELETE_TARGETS)) {
      const refs = deleted.filter((d) => d?.entity === entity).map((d) => String(d.id ?? d.clientId ?? ""));
      if (!refs.length) continue;
      const filter = { shopId, $or: [{ _id: { $in: refs.filter(isObjectId) } }, { clientId: { $in: refs.filter((r) => !isObjectId(r)) } }] };
      const docs = await model.find(filter).select("_id clientId").lean();
      if (!docs.length) continue;
      await model.deleteMany({ shopId, _id: { $in: docs.map((d) => d._id) } });
      count += docs.length;
      tombstones.push(...docs.map((d) => ({ shopId, entity, refId: String(d._id), clientId: d.clientId || null })));
    }
    if (tombstones.length) await SyncTombstone.insertMany(tombstones, { ordered: false });
    result.deleted = count;
  }

  return { ...result, serverTime: new Date().toISOString() };
}
