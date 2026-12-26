import mongoose from "mongoose";
import { Product, StockMovement, SyncTombstone } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t, validateBase64Image } from "../utils/validate.js";
import {
  parseLimit,
  parseBool,
  searchRegex,
  isObjectId,
  idOrClientFilter,
  applyDescCursor,
  pageOf,
} from "../utils/queryHelper.js";

const LIST_PROJECTION = "-__v -shopId -imageBase64 -createdAt";
const FULL_PROJECTION = "-__v -shopId -createdAt";
const MAX_BATCH = 1000;

/* ------------------------------- DTOs ------------------------------- */

export function productDto(p) {
  if (!p) return null;
  const { _id, variants, __v, shopId, ...rest } = p;
  return {
    id: String(_id),
    ...rest,
    variants: (variants || []).map(({ _id: vid, ...v }) => ({ id: String(vid), ...v })),
  };
}

/* ---------------------------- validation ---------------------------- */

const nullableNum = (extra) => t.num({ nullable: true, emptyIsNull: true, ...extra });

const variantSchema = {
  id: t.str(64, { alias: ["_id", "serverId"] }),
  clientId: t.str(64),
  name: t.str(80, { required: true }),
  sku: t.str(64),
  barcode: t.str(64),
  price: t.num({ min: 0, max: 1e8, required: true }),
  costPrice: nullableNum({ min: 0, max: 1e8 }),
  stockQty: nullableNum({ min: -1e9, max: 1e9, alias: ["stockQuantity"] }),
  lowStockThreshold: t.num({ min: 0, max: 1e9 }),
};

const productSchema = {
  id: t.str(64, { alias: ["_id"] }),
  clientId: t.str(64),
  name: t.str(120),
  sku: t.str(64),
  barcode: t.str(64),
  price: t.num({ min: 0, max: 1e8 }),
  costPrice: nullableNum({ min: 0, max: 1e8, alias: ["cost_price"] }),
  // PERCENT (0..100) — mobile Product.taxRate.
  taxRate: nullableNum({ min: 0, max: 100, alias: ["tax_rate"] }),
  category: t.str(60),
  subCategory: t.str(60, { alias: ["sub_category"] }),
  unit: t.str(20),
  imagePath: t.str(500, { alias: ["imageUrl", "image_path"] }),
  imageBase64: t.any({ nullable: true, alias: ["image_base64"] }),
  trackInventory: t.bool({ alias: ["track_inventory"] }),
  stockQty: nullableNum({ min: -1e9, max: 1e9, alias: ["stockQuantity", "stock_quantity"] }),
  lowStockThreshold: nullableNum({ min: 0, max: 1e9, alias: ["low_stock_threshold"] }),
  isActive: t.bool({ alias: ["is_active"] }),
  variants: t.arr({ type: "object", schema: variantSchema }, { max: 100 }),
};

/** Mobile sends `id` like "prod_123": treat non-ObjectId ids as clientId. */
function splitIdentity(input) {
  const out = { ...input };
  if (out.id && !isObjectId(out.id)) {
    if (!out.clientId) out.clientId = out.id;
    delete out.id;
  }
  return out;
}

function deriveHasImage(update, existing) {
  const touchesPath = update.imagePath !== undefined;
  const touchesB64 = update.imageBase64 !== undefined;
  if (!touchesPath && !touchesB64) return undefined;
  const path = touchesPath ? update.imagePath : existing?.imagePath || "";
  if (touchesB64) return Boolean(path || update.imageBase64);
  return Boolean(path) || Boolean(existing?.hasImage && !existing?.imagePath);
}

/** Maps input variants onto existing ones so variant _ids stay stable (sale items reference them). */
function buildVariants(inputVariants, existingVariants = []) {
  return inputVariants.map((v) => {
    const cid = v.clientId || (v.id && !isObjectId(v.id) ? v.id : undefined);
    const match =
      (v.id && isObjectId(v.id) && existingVariants.find((e) => String(e._id) === v.id)) ||
      (cid && existingVariants.find((e) => e.clientId && e.clientId === cid)) ||
      null;
    const doc = {
      _id: match ? match._id : v.id && isObjectId(v.id) ? new mongoose.Types.ObjectId(v.id) : new mongoose.Types.ObjectId(),
      name: v.name,
      sku: v.sku ?? match?.sku ?? "",
      barcode: v.barcode ?? match?.barcode ?? "",
      price: v.price,
      costPrice: v.costPrice !== undefined ? v.costPrice : match?.costPrice ?? null,
      // Omitted stock keeps the current stock (never silently wipe inventory).
      stockQty: v.stockQty !== undefined ? v.stockQty : match?.stockQty ?? null,
      lowStockThreshold: v.lowStockThreshold ?? match?.lowStockThreshold ?? 5,
    };
    const clientId = cid || match?.clientId;
    if (clientId) doc.clientId = clientId;
    return doc;
  });
}

/** Builds the $set for an update: only fields present in the input are written. */
function buildUpdate(input, existing) {
  const set = {};
  for (const key of [
    "name", "sku", "barcode", "price", "costPrice", "taxRate", "category", "subCategory",
    "unit", "imagePath", "imageBase64", "lowStockThreshold", "isActive",
  ]) {
    if (input[key] !== undefined) set[key] = input[key];
  }
  if (set.lowStockThreshold === null) set.lowStockThreshold = 5;
  if (set.name === "") throw new AppError(400, "VALIDATION_ERROR", "Product name cannot be empty");

  if (input.stockQty !== undefined) {
    set.stockQty = input.stockQty;
    set.trackInventory = input.trackInventory ?? input.stockQty !== null;
  } else if (input.trackInventory !== undefined) {
    set.trackInventory = input.trackInventory;
    if (input.trackInventory && (existing?.stockQty === null || existing?.stockQty === undefined)) set.stockQty = 0;
  }
  if (set.trackInventory === false) set.stockQty = null;
  if (set.trackInventory === true && set.stockQty === null) set.stockQty = 0;

  const hasImage = deriveHasImage(set, existing);
  if (hasImage !== undefined) set.hasImage = hasImage;
  if (input.variants !== undefined) set.variants = buildVariants(input.variants, existing?.variants);
  return set;
}

/** Full document for inserts (defaults applied; mobile parity: lowStockThreshold ?? 5). */
export function buildInsert(shopId, input) {
  if (!input.name) throw new AppError(400, "VALIDATION_ERROR", "Product name is required");
  if (input.price === undefined) throw new AppError(400, "VALIDATION_ERROR", "Product price is required");
  const stockQty = input.stockQty ?? null;
  const trackInventory = input.trackInventory ?? stockQty !== null;
  const doc = {
    _id: input.id && isObjectId(input.id) ? new mongoose.Types.ObjectId(input.id) : new mongoose.Types.ObjectId(),
    shopId,
    name: input.name,
    sku: input.sku ?? "",
    barcode: input.barcode ?? "",
    price: input.price,
    costPrice: input.costPrice ?? null,
    taxRate: input.taxRate ?? null,
    category: input.category || input.subCategory || "General",
    subCategory: input.subCategory ?? "",
    unit: input.unit || "item",
    imagePath: input.imagePath ?? "",
    imageBase64: input.imageBase64 ?? null,
    trackInventory,
    stockQty: trackInventory ? stockQty ?? 0 : null,
    lowStockThreshold: input.lowStockThreshold ?? 5,
    isActive: input.isActive ?? true,
    variants: buildVariants(input.variants || []),
  };
  doc.hasImage = Boolean(doc.imagePath || doc.imageBase64);
  if (input.clientId) doc.clientId = input.clientId;
  return doc;
}

export function normalizeProductInput(body, { errors } = {}) {
  const input = splitIdentity(pick(body, productSchema, { partial: true, errors }));
  if (input.imageBase64 !== undefined) {
    try {
      input.imageBase64 = validateBase64Image(input.imageBase64, "imageBase64");
    } catch (err) {
      if (!errors) throw err;
      errors.push({ field: "imageBase64", message: err.message });
      delete input.imageBase64;
    }
  }
  return input;
}

/* ------------------------------ queries ------------------------------ */

export async function listProducts(shopId, q = {}) {
  const query = { shopId };
  if (!parseBool(q.includeInactive)) query.isActive = true;
  if (q.category && q.category !== "All") query.category = String(q.category);
  if (q.subCategory) query.subCategory = String(q.subCategory);
  const rx = searchRegex(q.search);
  if (rx) query.$or = [{ name: rx }, { sku: rx }, { barcode: rx }];
  if (parseBool(q.lowStock)) {
    query.trackInventory = true;
    query.stockQty = { $ne: null };
    query.$expr = { $lte: ["$stockQty", "$lowStockThreshold"] };
  }

  const limit = parseLimit(q.limit, 50, parseBool(q.sync) ? 1000 : 200);
  let cursorCond = null;
  if (q.cursor) {
    // keyset on (name asc, _id asc): cursor = "<base64url(name)>.<id>"
    const [n64, id] = String(q.cursor).split(".");
    if (!isObjectId(id)) throw new AppError(400, "INVALID_CURSOR", "cursor is malformed");
    const name = Buffer.from(n64, "base64url").toString("utf8");
    cursorCond = { $or: [{ name: { $gt: name } }, { name, _id: { $gt: new mongoose.Types.ObjectId(id) } }] };
  }
  const pageQuery = cursorCond ? { ...query, $and: [cursorCond] } : query;

  const projection = parseBool(q.includeImages) ? FULL_PROJECTION : LIST_PROJECTION;
  const [rows, total] = await Promise.all([
    Product.find(pageQuery).select(projection).sort({ name: 1, _id: 1 }).limit(limit + 1).lean(),
    parseBool(q.withCount) ? Product.countDocuments(query) : Promise.resolve(undefined),
  ]);

  const hasMore = rows.length > limit;
  const items = (hasMore ? rows.slice(0, limit) : rows).map(productDto);
  const last = items[items.length - 1];
  const out = {
    items,
    nextCursor: hasMore && last ? `${Buffer.from(last.name, "utf8").toString("base64url")}.${last.id}` : null,
  };
  if (total !== undefined) out.total = total;
  return out;
}

export async function getProduct(shopId, id) {
  const p = await Product.findOne(idOrClientFilter(shopId, id)).select(FULL_PROJECTION).lean();
  if (!p) throw new AppError(404, "NOT_FOUND", "Product not found");
  return productDto(p);
}

/** Legacy: distinct active product categories. */
export async function listCategories(shopId) {
  const categories = await Product.distinct("category", { shopId, isActive: true });
  return categories.filter(Boolean).sort();
}

/** Single indexed lookup over barcode / sku / clientId / variant barcode / variant sku. */
export async function findProductByCode(shopId, code) {
  const c = String(code || "").trim().slice(0, 64);
  if (!c) throw new AppError(400, "VALIDATION_ERROR", "code is required");

  const rows = await Product.find({
    shopId,
    isActive: true,
    $or: [{ barcode: c }, { sku: c }, { clientId: c }, { "variants.barcode": c }, { "variants.sku": c }],
  })
    .select(LIST_PROJECTION)
    .limit(5)
    .lean();
  if (!rows.length) return null;

  const direct = rows.find((p) => p.barcode === c || p.sku === c || p.clientId === c);
  if (direct) return { product: productDto(direct), variantId: null };
  const p = rows[0];
  const variant = (p.variants || []).find((v) => v.barcode === c || v.sku === c);
  return { product: productDto(p), variantId: variant ? String(variant._id) : null };
}

/* ------------------------------ writes ------------------------------ */

const EXISTING_FIELDS = "_id clientId variants imagePath hasImage stockQty trackInventory";

export async function upsertProduct(shopId, body) {
  const input = normalizeProductInput(body);
  let filter = null;
  if (input.id) filter = { _id: input.id, shopId };
  else if (input.clientId) filter = { shopId, clientId: input.clientId };

  const existing = filter ? await Product.findOne(filter).select(EXISTING_FIELDS).lean() : null;
  if (input.id && !existing) throw new AppError(404, "NOT_FOUND", "Product not found");

  if (!existing) {
    const created = await Product.create(buildInsert(shopId, input));
    const { imageBase64, ...dto } = productDto(created.toObject());
    return { ...dto, created: true };
  }

  const set = buildUpdate(input, existing);
  const updated = await Product.findOneAndUpdate({ _id: existing._id, shopId }, { $set: set }, {
    returnDocument: "after",
    runValidators: true,
    projection: LIST_PROJECTION,
  }).lean();
  return { ...productDto(updated), created: false };
}

/** CSV/Excel import & sync: one read + one bulkWrite. Returns counts only. */
export async function batchUpsertProducts(shopId, body) {
  const rows = Array.isArray(body?.products) ? body.products : Array.isArray(body) ? body : null;
  if (!rows) throw new AppError(400, "VALIDATION_ERROR", "products must be an array");
  if (rows.length > MAX_BATCH) throw new AppError(400, "VALIDATION_ERROR", `At most ${MAX_BATCH} products per batch`);

  const skipped = [];
  const inputs = new Map(); // dedupe by identity, last wins
  rows.forEach((row, index) => {
    const errors = [];
    const input = normalizeProductInput(row, { errors });
    if (errors.length) return skipped.push({ index, message: `${errors[0].field}: ${errors[0].message}` });
    const key = input.id ? `id:${input.id}` : input.clientId ? `c:${input.clientId}` : `new:${index}`;
    inputs.set(key, { index, input });
  });

  const ids = [];
  const clientIds = [];
  for (const { input } of inputs.values()) {
    if (input.id) ids.push(input.id);
    else if (input.clientId) clientIds.push(input.clientId);
  }
  const existingDocs = ids.length || clientIds.length
    ? await Product.find({ shopId, $or: [{ _id: { $in: ids } }, { clientId: { $in: clientIds } }] }).select(EXISTING_FIELDS).lean()
    : [];
  const byId = new Map(existingDocs.map((d) => [String(d._id), d]));
  const byClient = new Map(existingDocs.filter((d) => d.clientId).map((d) => [d.clientId, d]));

  const ops = [];
  const opRow = [];
  for (const { index, input } of inputs.values()) {
    try {
      const existing = input.id ? byId.get(input.id) : input.clientId ? byClient.get(input.clientId) : null;
      if (input.id && !existing) throw new AppError(404, "NOT_FOUND", "Product not found");
      if (existing) {
        ops.push({ updateOne: { filter: { _id: existing._id, shopId }, update: { $set: buildUpdate(input, existing) } } });
      } else {
        ops.push({ insertOne: { document: buildInsert(shopId, input) } });
      }
      opRow.push(index);
    } catch (err) {
      skipped.push({ index, message: err.message });
    }
  }

  let inserted = 0;
  let updated = 0;
  if (ops.length) {
    try {
      const res = await Product.bulkWrite(ops, { ordered: false });
      inserted = res.insertedCount + res.upsertedCount;
      updated = res.matchedCount;
    } catch (err) {
      const res = err.result || err;
      inserted = res.insertedCount ?? res.nInserted ?? 0;
      updated = res.matchedCount ?? res.nMatched ?? 0;
      for (const we of err.writeErrors || []) skipped.push({ index: opRow[we.index] ?? we.index, message: we.errmsg || "write failed" });
      if (!err.writeErrors) throw err;
    }
  }
  return { inserted, updated, skipped: skipped.slice(0, 50), skippedCount: skipped.length };
}

function splitIds(values) {
  const list = Array.isArray(values) ? values.map((v) => String(v).trim()).filter(Boolean).slice(0, MAX_BATCH) : [];
  return { ids: list.filter(isObjectId), clientIds: list.filter((v) => !isObjectId(v)) };
}

function identityFilter(shopId, body) {
  const a = splitIds(body?.ids);
  const b = splitIds(body?.clientIds);
  const ids = [...a.ids, ...b.ids];
  const clientIds = [...a.clientIds, ...b.clientIds];
  if (!ids.length && !clientIds.length) return null;
  return { shopId, $or: [{ _id: { $in: ids } }, { clientId: { $in: clientIds } }] };
}

/** Deletes products matching `filter` + their stock movements, and records sync tombstones. */
export async function deleteProductsWhere(filter) {
  const docs = await Product.find(filter).select("_id clientId shopId").lean();
  if (!docs.length) return 0;
  const ids = docs.map((d) => d._id);
  const shopId = docs[0].shopId;
  await Product.deleteMany({ shopId, _id: { $in: ids } });
  await Promise.all([
    StockMovement.deleteMany({ shopId, productId: { $in: ids } }),
    SyncTombstone.insertMany(
      docs.map((d) => ({ shopId, entity: "product", refId: String(d._id), clientId: d.clientId || null })),
      { ordered: false }
    ),
  ]);
  return docs.length;
}

export async function deleteProducts(shopId, body) {
  const filter = identityFilter(shopId, body);
  if (!filter) return { deleted: 0 };
  return { deleted: await deleteProductsWhere(filter) };
}

export async function setProductsActive(shopId, body) {
  const filter = identityFilter(shopId, body);
  if (!filter) return { updated: 0 };
  const { active } = pick(body, { active: t.bool({ required: true, alias: ["isActive"] }) });
  const res = await Product.updateMany(filter, { $set: { isActive: active } });
  return { updated: res.modifiedCount || 0 };
}

const adjustSchema = {
  productId: t.str(64, { required: true }),
  variantId: t.str(64, { nullable: true }),
  changeQty: t.num({ min: -1e9, max: 1e9 }),
  setQty: t.num({ min: -1e9, max: 1e9, alias: ["newStock"] }),
  reason: t.enum(["restock", "adjustment", "damage", "return", "import"], { default: "adjustment" }),
  note: t.str(200, { default: "" }),
  referenceId: t.str(64, { default: "" }),
};

/** Atomic stock change (single findOneAndUpdate) + StockMovement record. */
export async function adjustStock(shopId, body) {
  const input = pick(body, adjustSchema);
  const absolute = input.setQty !== undefined;
  if (!absolute && (!input.changeQty || input.changeQty === 0)) {
    throw new AppError(400, "VALIDATION_ERROR", "changeQty must be a non-zero number (or pass setQty)");
  }
  const base = idOrClientFilter(shopId, input.productId);

  let previousStock;
  let productId;
  if (input.variantId) {
    if (!isObjectId(input.variantId)) throw new AppError(400, "VALIDATION_ERROR", "variantId is invalid");
    const vid = new mongoose.Types.ObjectId(input.variantId);
    const update = absolute
      ? { $set: { "variants.$.stockQty": input.setQty } }
      : [{
          $set: {
            variants: {
              $map: {
                input: "$variants",
                as: "v",
                in: {
                  $cond: [
                    { $eq: ["$$v._id", vid] },
                    { $mergeObjects: ["$$v", { stockQty: { $add: [{ $ifNull: ["$$v.stockQty", 0] }, input.changeQty] } }] },
                    "$$v",
                  ],
                },
              },
            },
          },
        }];
    const before = await Product.findOneAndUpdate({ ...base, "variants._id": vid }, update, {
      updatePipeline: true,
      returnDocument: "before",
      projection: { _id: 1, variants: { $elemMatch: { _id: vid } } },
    }).lean();
    if (!before) throw new AppError(404, "NOT_FOUND", "Product or variant not found");
    productId = before._id;
    previousStock = before.variants?.[0]?.stockQty ?? 0;
  } else {
    const update = absolute
      ? { $set: { stockQty: input.setQty, trackInventory: true } }
      : [{ $set: { stockQty: { $add: [{ $ifNull: ["$stockQty", 0] }, input.changeQty] }, trackInventory: true } }];
    const before = await Product.findOneAndUpdate(base, update, { updatePipeline: true, returnDocument: "before", projection: { _id: 1, stockQty: 1 } }).lean();
    if (!before) throw new AppError(404, "NOT_FOUND", "Product not found");
    productId = before._id;
    previousStock = before.stockQty ?? 0;
  }

  const newStock = absolute ? input.setQty : previousStock + input.changeQty;
  const movement = await StockMovement.create({
    shopId,
    productId,
    variantId: input.variantId || null,
    changeQty: newStock - previousStock,
    previousStock,
    newStock,
    reason: input.reason,
    referenceId: input.referenceId,
    note: input.note,
  });
  return movementDto(movement.toObject());
}

function movementDto(m) {
  return {
    id: String(m._id),
    productId: String(m.productId),
    variantId: m.variantId,
    changeQty: m.changeQty,
    previousStock: m.previousStock,
    newStock: m.newStock,
    reason: m.reason,
    referenceId: m.referenceId,
    note: m.note,
    createdAt: m.createdAt,
  };
}

export async function listStockMovements(shopId, productId, q = {}) {
  if (!isObjectId(productId)) throw new AppError(400, "INVALID_ID", "productId is invalid");
  const limit = parseLimit(q.limit, 50, 200);
  const query = applyDescCursor({ shopId, productId }, "createdAt", q.cursor);
  const rows = await StockMovement.find(query).select("-__v -shopId -updatedAt").sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
  return pageOf(rows, limit, "createdAt", movementDto);
}

/* ------------------------- sync: offline stock deltas ------------------------- */

const DELTA_REASONS = new Set(["sale", "restock", "adjustment", "damage", "return", "import", "void"]);

function variantMap(vid, delta) {
  return {
    $map: {
      input: "$variants",
      as: "v",
      in: {
        $cond: [
          { $eq: ["$$v._id", vid] },
          { $mergeObjects: ["$$v", { stockQty: { $add: [{ $ifNull: ["$$v.stockQty", 0] }, delta] } }] },
          "$$v",
        ],
      },
    },
  };
}

/**
 * `/sync/push` `stockMovements`: stock changes recorded offline by a device
 * (sales, restocks, adjustments…), applied as **deltas** so two devices selling
 * offline never overwrite each other's stock. Each movement carries the device
 * `clientId`; a retried push never applies the same movement twice.
 *
 * Row: { clientId|id, productId (server id | clientId), variantId? (server id | clientId),
 *        changeQty (±), reason?, note?, referenceId?, createdAt? }
 * Cost: 1 read of movements + 1 read of products + 2 bulk writes, whatever the batch size.
 */
export async function applyStockDeltas(shopId, rows) {
  const out = { applied: 0, duplicate: 0, skipped: 0, invalid: 0 };
  const byClient = new Map();
  for (const r of rows) {
    const clientId = r?.clientId ?? r?.id;
    const productRef = r?.productId ?? r?.product_id;
    const changeQty = Number(r?.changeQty ?? r?.change_qty);
    if (!clientId || !productRef || !Number.isFinite(changeQty) || changeQty === 0 || Math.abs(changeQty) > 1e9) {
      out.invalid++;
      continue;
    }
    const createdAt = r?.createdAt ? new Date(r.createdAt) : new Date();
    byClient.set(String(clientId).slice(0, 64), {
      clientId: String(clientId).slice(0, 64),
      productRef: String(productRef).slice(0, 64),
      variantRef: r?.variantId ?? r?.variant_id ? String(r.variantId ?? r.variant_id).slice(0, 64) : null,
      changeQty,
      reason: DELTA_REASONS.has(r?.reason) ? r.reason : "adjustment",
      note: String(r?.note ?? "").slice(0, 200),
      referenceId: String(r?.referenceId ?? r?.reference_id ?? "").slice(0, 64),
      createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
    });
  }
  if (!byClient.size) return out;

  const seen = await StockMovement.find({ shopId, clientId: { $in: [...byClient.keys()] } }).select("clientId").lean();
  for (const m of seen) byClient.delete(m.clientId);
  out.duplicate = seen.length;
  if (!byClient.size) return out;

  const refs = [...new Set([...byClient.values()].map((m) => m.productRef))];
  const products = await Product.find({ shopId, $or: [{ _id: { $in: refs.filter(isObjectId) } }, { clientId: { $in: refs } }] })
    .select("_id clientId trackInventory stockQty variants._id variants.clientId variants.stockQty")
    .lean();
  const find = (ref) => products.find((p) => String(p._id) === ref || p.clientId === ref);

  // Resolve targets and running stock (for previousStock / newStock on the movement record).
  const running = new Map();
  const movements = [];
  for (const m of byClient.values()) {
    const p = find(m.productRef);
    const v = m.variantRef ? (p?.variants || []).find((x) => String(x._id) === m.variantRef || x.clientId === m.variantRef) : null;
    const variantTracked = v && typeof v.stockQty === "number";
    if (!p || (!variantTracked && !p.trackInventory)) {
      out.skipped++;
      continue;
    }
    const key = variantTracked ? `${p._id}|${v._id}` : `${p._id}|`;
    const before = running.has(key) ? running.get(key) : (variantTracked ? v.stockQty : p.stockQty ?? 0);
    running.set(key, before + m.changeQty);
    movements.push({
      key,
      productId: p._id,
      variantId: variantTracked ? v._id : null,
      doc: {
        shopId,
        productId: p._id,
        variantId: variantTracked ? String(v._id) : null,
        changeQty: m.changeQty,
        previousStock: before,
        newStock: before + m.changeQty,
        reason: m.reason,
        referenceId: m.referenceId,
        note: m.note,
        clientId: m.clientId,
        createdAt: m.createdAt,
        updatedAt: new Date(),
      },
    });
  }
  if (!movements.length) return out;

  // Claim each movement first (upsert on clientId); only newly claimed ones change stock.
  const claim = await StockMovement.collection.bulkWrite(
    movements.map((m) => ({ updateOne: { filter: { shopId, clientId: m.doc.clientId }, update: { $setOnInsert: m.doc }, upsert: true } })),
    { ordered: false }
  ).catch((err) => {
    // Duplicate-key races (another push claimed the same movement) are expected; anything else is not.
    if (!err.result || (err.writeErrors || []).some((we) => we.code !== 11000)) throw err;
    return err.result;
  });
  const claimed = new Set(Object.keys(claim.upsertedIds || {}).map(Number));
  out.duplicate += movements.length - claimed.size;

  const totals = new Map();
  movements.forEach((m, i) => {
    if (!claimed.has(i)) return;
    const t0 = totals.get(m.key) ?? { productId: m.productId, variantId: m.variantId, delta: 0 };
    t0.delta += m.doc.changeQty;
    totals.set(m.key, t0);
    out.applied++;
  });
  if (!totals.size) return out;

  const now = new Date();
  await Product.collection.bulkWrite(
    [...totals.values()].map(({ productId, variantId, delta }) => ({
      updateOne: {
        filter: { _id: productId, shopId },
        update: variantId
          ? [{ $set: { variants: variantMap(variantId, delta), updatedAt: now } }]
          : [{ $set: { stockQty: { $add: [{ $ifNull: ["$stockQty", 0] }, delta] }, updatedAt: now } }],
      },
    })),
    { ordered: false }
  );
  return out;
}
