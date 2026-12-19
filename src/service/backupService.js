import fs from "fs/promises";
import path from "path";
import zlib from "zlib";
import crypto from "crypto";
import { once } from "events";
import { promisify } from "util";
import config from "../config/index.js";
import {
  ShopProfile,
  Category,
  SubCategory,
  Product,
  SaleRecord,
  KhataEntry,
  DiningTable,
  HeldOrder,
  BackupSnapshot,
} from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import logger from "../utils/logger.js";
import { isObjectId, parseLimit, toDto } from "../utils/queryHelper.js";
import { round2, stamp, IST_OFFSET_MIN } from "../utils/billMath.js";
import { isCloudinaryConfigured, putPrivateFile, getPrivateFile, deletePrivateFile } from "./cloudinaryService.js";
import { normalizeShopInput } from "./shopService.js";
import {
  shopToMobile,
  productToMobile,
  productFromMobile,
  saleToMobile,
  saleFromMobile,
  khataToMobile,
  khataFromMobile,
  tableToMobile,
  tableFromMobile,
  heldToMobile,
  heldFromMobile,
} from "./mobileMapper.js";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export const BACKUP_SIGNATURE = "Printigo_Full_Backup";
export const LEGACY_SIGNATURE = "NovaPOS_Full_Backup";
export const BACKUP_VERSION = 2;
const MAX_DECODED_BYTES = 512 * 1024 * 1024;
const KEEP_NEWEST = 10;
const KEEP_MONTHS = 12;

const isGzip = (buf) => buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;

/* --------------------------- payload building --------------------------- */

const SHOP_EXPORT_FIELDS = "-_id -__v -shopId -lastBillDateKey -lastBillSequence -createdAt -updatedAt";

async function categoryLists(shopId) {
  const [cats, subs] = await Promise.all([
    Category.find({ shopId }).select("-_id name isCustom isDeleted").lean(),
    SubCategory.find({ shopId }).select("-_id categoryName name isCustom isDeleted").lean(),
  ]);
  return {
    custom_categories: cats.filter((c) => c.isCustom && !c.isDeleted).map((c) => c.name),
    custom_subcategories: subs.filter((s) => s.isCustom && !s.isDeleted).map((s) => s.name),
    server_categories: cats,
    server_subcategories: subs,
  };
}

function header(platform = "server") {
  return {
    signature: BACKUP_SIGNATURE,
    backup_version: BACKUP_VERSION,
    app: "Printigo",
    created_at: new Date().toISOString(),
    platform,
  };
}

/** Full in-memory payload (used for safety snapshots & small stores). */
export async function buildBackupPayload(shopId) {
  const [shop, lists, products, sales, khata, tables, held] = await Promise.all([
    ShopProfile.findOne({ shopId }).select(SHOP_EXPORT_FIELDS).lean(),
    categoryLists(shopId),
    Product.find({ shopId }).select("-__v -shopId").lean(),
    SaleRecord.find({ shopId }).select("-__v -shopId").sort({ date: 1 }).lean(),
    KhataEntry.find({ shopId }).select("-__v -shopId").sort({ date: 1 }).lean(),
    DiningTable.find({ shopId }).select("-__v -shopId").sort({ sortOrder: 1 }).lean(),
    HeldOrder.find({ shopId }).select("-__v -shopId").sort({ createdAt: 1 }).lean(),
  ]);
  return {
    ...header(),
    shop_profile: shopToMobile(shop || {}),
    custom_categories: lists.custom_categories,
    custom_subcategories: lists.custom_subcategories,
    products: products.map(productToMobile),
    sales_records: sales.map(saleToMobile),
    khata_entries: khata.map(khataToMobile),
    dining_tables: tables.map(tableToMobile),
    held_orders: held.map(heldToMobile),
    printer_preferences: {},
    server_categories: lists.server_categories,
    server_subcategories: lists.server_subcategories,
  };
}

/**
 * Streams the backup JSON (optionally gzip) straight from Mongo cursors, so
 * memory stays flat even for very large stores.
 */
export async function streamBackup(shopId, res, { gzip: useGzip = false } = {}) {
  const out = useGzip ? zlib.createGzip({ level: 6 }) : res;
  if (useGzip) out.pipe(res);

  let buffer = "";
  const write = async (chunk, force = false) => {
    buffer += chunk;
    if (buffer.length >= 64 * 1024 || force) {
      const data = buffer;
      buffer = "";
      if (!out.write(data)) await once(out, "drain");
    }
  };
  const writeArray = async (key, cursor, map, last = false) => {
    await write(`${JSON.stringify(key)}:[`);
    let first = true;
    for await (const doc of cursor) {
      await write((first ? "" : ",") + JSON.stringify(map(doc)));
      first = false;
    }
    await write(last ? "]" : "],");
  };

  const [shop, lists] = await Promise.all([
    ShopProfile.findOne({ shopId }).select(SHOP_EXPORT_FIELDS).lean(),
    categoryLists(shopId),
  ]);
  const head = header();
  await write(JSON.stringify(head).slice(0, -1) + ",");
  await write(`"shop_profile":${JSON.stringify(shopToMobile(shop || {}))},`);
  await write(`"custom_categories":${JSON.stringify(lists.custom_categories)},`);
  await write(`"custom_subcategories":${JSON.stringify(lists.custom_subcategories)},`);
  await writeArray("products", Product.find({ shopId }).select("-__v -shopId").lean().cursor(), productToMobile);
  await writeArray("sales_records", SaleRecord.find({ shopId }).select("-__v -shopId").sort({ date: 1 }).lean().cursor(), saleToMobile);
  await writeArray("khata_entries", KhataEntry.find({ shopId }).select("-__v -shopId").sort({ date: 1 }).lean().cursor(), khataToMobile);
  await writeArray("dining_tables", DiningTable.find({ shopId }).select("-__v -shopId").sort({ sortOrder: 1 }).lean().cursor(), tableToMobile);
  await writeArray("held_orders", HeldOrder.find({ shopId }).select("-__v -shopId").sort({ createdAt: 1 }).lean().cursor(), heldToMobile);
  await write(`"printer_preferences":{},`);
  await write(`"server_categories":${JSON.stringify(lists.server_categories)},`);
  await write(`"server_subcategories":${JSON.stringify(lists.server_subcategories)}}`, true);
  out.end();
  if (useGzip) await once(res, "finish").catch(() => {});
}

export function backupFileName(date = new Date()) {
  return `Printigo_Backup_${stamp(date, IST_OFFSET_MIN)}.printigobackup`;
}

/* ------------------------------ decoding ------------------------------ */

export async function decodeBackup(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new AppError(400, "EMPTY_BACKUP", "Backup body is empty");
  let raw = buffer;
  if (isGzip(buffer)) {
    try {
      raw = await gunzip(buffer, { maxOutputLength: MAX_DECODED_BYTES });
    } catch {
      throw new AppError(400, "INVALID_BACKUP", "Backup is not a valid gzip file");
    }
  }
  let payload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError(400, "INVALID_BACKUP", "Backup is not valid JSON");
  }
  validatePayload(payload);
  return payload;
}

/** Mobile _validateBackup: accepts Printigo + legacy NovaPOS signatures (or a bare shape with products/shop_profile). */
export function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AppError(400, "INVALID_BACKUP", "Backup payload is not a JSON object");
  }
  const sig = payload.signature;
  const ok = sig === BACKUP_SIGNATURE || sig === LEGACY_SIGNATURE;
  if (!ok && !("products" in payload) && !("shop_profile" in payload)) {
    throw new AppError(400, "INVALID_BACKUP", "Unrecognized backup file. Missing Printigo signature.");
  }
}

/** SHA-256 of the payload's business content (excludes the volatile created_at). */
export function contentHashOf(payload) {
  const { created_at, ...content } = payload;
  return crypto.createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

function manifestOf(payload) {
  const khata = Array.isArray(payload.khata_entries) ? payload.khata_entries : [];
  const balances = new Map();
  for (const k of khata) {
    const name = String(k?.customer_name ?? k?.customerName ?? "").trim();
    const phone = String(k?.customer_phone ?? k?.customerPhone ?? "").trim();
    const key = phone || name.toLowerCase();
    const signed = (k?.type === "debit" || k?.type === "due" ? 1 : -1) * (Number(k?.amount) || 0);
    balances.set(key, (balances.get(key) || 0) + signed);
  }
  const dueBalance = [...balances.values()].reduce((s, v) => (v > 0 ? s + v : s), 0);
  return {
    platform: String(payload.platform || "").slice(0, 30),
    shopName: String(payload.shop_profile?.name || "My Store").slice(0, 100),
    productCount: Array.isArray(payload.products) ? payload.products.length : 0,
    salesCount: Array.isArray(payload.sales_records) ? payload.sales_records.length : 0,
    khataCount: khata.length,
    dueBalance: round2(dueBalance),
    backupVersion: Number(payload.backup_version) || 1,
  };
}

/* ------------------------------- storage ------------------------------- */

async function storeFile(shopId, name, gzBuffer) {
  const key = `backups/${shopId}/${Date.now()}_${crypto.randomBytes(3).toString("hex")}_${name}`;
  if (isCloudinaryConfigured()) {
    try {
      return { storageType: "cloudinary", storagePath: await putPrivateFile(key, gzBuffer) };
    } catch (err) {
      // e.g. file over the plan's raw-file size limit: keep the backup on disk rather than lose it.
      logger.warn("Cloudinary backup upload failed, storing on local disk", err.message);
    }
  }
  const full = path.join(config.backupDir, String(shopId), path.basename(key));
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, gzBuffer);
  return { storageType: "local", storagePath: full };
}

async function readFile(snapshot) {
  if (snapshot.storageType === "cloudinary") return getPrivateFile(snapshot.storagePath);
  if (snapshot.storageType === "s3") throw new Error("Legacy S3 backups are no longer available");
  return fs.readFile(snapshot.storagePath);
}

/** Deletes a snapshot's stored file. Never throws (missing files are fine). */
export async function removeFile(snapshot) {
  try {
    if (snapshot.storageType === "cloudinary") await deletePrivateFile(snapshot.storagePath);
    else if (snapshot.storageType === "local") await fs.unlink(snapshot.storagePath);
  } catch (err) {
    if (err?.code !== "ENOENT") logger.warn("Backup file delete failed", err.message);
  }
}

const SNAPSHOT_FIELDS = "name kind sizeBytes platform shopName productCount salesCount khataCount dueBalance isPinned backupVersion createdAt";
const snapshotDto = (s) => toDto(Object.fromEntries(Object.entries(s).filter(([k]) => k !== "storagePath" && k !== "contentHash")));

async function saveSnapshot(shopId, payload, { kind = "manual", pinned = false, gzBuffer = null } = {}) {
  const buffer = gzBuffer || (await gzip(Buffer.from(JSON.stringify(payload))));
  const name = backupFileName();
  const stored = await storeFile(shopId, name, buffer);
  const doc = await BackupSnapshot.create({
    shopId,
    name,
    kind,
    ...stored,
    sizeBytes: buffer.length,
    contentHash: contentHashOf(payload),
    ...manifestOf(payload),
    isPinned: pinned,
  });
  return doc.toObject();
}

/**
 * Retention: keep the 10 newest + the newest snapshot of each of the last 12
 * months + every pinned snapshot. Everything else (doc + file) is removed.
 */
export async function applyRetention(shopId) {
  const all = await BackupSnapshot.find({ shopId }).select("_id createdAt isPinned storageType storagePath").sort({ createdAt: -1 }).lean();
  const keep = new Set();
  all.slice(0, KEEP_NEWEST).forEach((s) => keep.add(String(s._id)));
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (KEEP_MONTHS - 1), 1));
  const months = new Set();
  for (const s of all) {
    if (s.isPinned) keep.add(String(s._id));
    const d = new Date(s.createdAt);
    if (d < cutoff) continue;
    const month = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    if (!months.has(month)) {
      months.add(month);
      keep.add(String(s._id));
    }
  }
  const remove = all.filter((s) => !keep.has(String(s._id)));
  if (!remove.length) return 0;
  await BackupSnapshot.deleteMany({ shopId, _id: { $in: remove.map((s) => s._id) } });
  await Promise.all(remove.map(removeFile));
  return remove.length;
}

/* --------------------------- snapshot endpoints --------------------------- */

/** Stores an uploaded gzip/JSON backup. Auto backups identical to the latest one are skipped (SHA-256). */
export async function uploadSnapshot(shopId, buffer, q = {}) {
  const payload = await decodeBackup(buffer);
  const kind = q.auto === "true" || q.kind === "auto" ? "auto" : "manual";
  const hash = contentHashOf(payload);

  if (kind === "auto") {
    const latest = await BackupSnapshot.findOne({ shopId }).sort({ createdAt: -1 }).select(SNAPSHOT_FIELDS + " contentHash").lean();
    if (latest && latest.contentHash === hash) return { skipped: true, reason: "unchanged", snapshot: snapshotDto(latest) };
  }

  const gz = isGzip(buffer) ? buffer : await gzip(buffer);
  const saved = await saveSnapshot(shopId, payload, { kind, pinned: q.pin === "true", gzBuffer: gz });
  const removed = await applyRetention(shopId);
  return { skipped: false, snapshot: snapshotDto(saved), retentionRemoved: removed };
}

export async function listSnapshots(shopId, q = {}) {
  const rows = await BackupSnapshot.find({ shopId }).select(SNAPSHOT_FIELDS).sort({ createdAt: -1 }).limit(parseLimit(q.limit, 50, 200)).lean();
  return rows.map(snapshotDto);
}

function snapshotFilter(shopId, id) {
  if (!isObjectId(id)) throw new AppError(400, "INVALID_ID", "Invalid snapshot id");
  return { _id: id, shopId };
}

export async function setPinned(shopId, id, body = {}) {
  const filter = snapshotFilter(shopId, id);
  const update = typeof body.isPinned === "boolean" ? { $set: { isPinned: body.isPinned } } : [{ $set: { isPinned: { $not: "$isPinned" } } }];
  const doc = await BackupSnapshot.findOneAndUpdate(filter, update, { updatePipeline: true, returnDocument: "after", projection: SNAPSHOT_FIELDS }).lean();
  if (!doc) throw new AppError(404, "NOT_FOUND", "Snapshot not found");
  return snapshotDto(doc);
}

export async function deleteSnapshot(shopId, id) {
  const doc = await BackupSnapshot.findOneAndDelete(snapshotFilter(shopId, id)).lean();
  if (!doc) throw new AppError(404, "NOT_FOUND", "Snapshot not found");
  await removeFile(doc);
  return { id: String(doc._id) };
}

/* ------------------------------- restore ------------------------------- */

/** Validates & converts the whole payload BEFORE anything is written. */
function parsePayload(shopId, payload) {
  const counts = { skipped: 0 };
  const dedupe = (docs, keyFn) => {
    const seen = new Set();
    return docs.filter((d) => {
      const keys = keyFn(d).filter(Boolean);
      if (keys.some((k) => seen.has(k))) {
        counts.skipped++;
        return false;
      }
      keys.forEach((k) => seen.add(k));
      return true;
    });
  };
  const collect = (list, fn) =>
    (Array.isArray(list) ? list : []).flatMap((raw, i) => {
      const res = fn(raw, i);
      if (res?.doc) return [{ shopId, ...res.doc }];
      counts.skipped++;
      return [];
    });

  const shop = payload.shop_profile && typeof payload.shop_profile === "object" ? normalizeShopInput(payload.shop_profile, { lenient: true }) : null;

  const catSource = Array.isArray(payload.server_categories)
    ? payload.server_categories
    : (payload.custom_categories || []).map((name) => ({ name, isCustom: true, isDeleted: false }));
  const categories = dedupe(
    catSource
      .filter((c) => c && String(c.name || "").trim())
      .map((c) => ({ shopId, name: String(c.name).trim().slice(0, 60), nameLower: String(c.name).trim().toLowerCase().slice(0, 60), isCustom: c.isCustom !== false, isDeleted: Boolean(c.isDeleted) })),
    (c) => [c.nameLower]
  );
  const subSource = Array.isArray(payload.server_subcategories)
    ? payload.server_subcategories
    : (payload.custom_subcategories || []).map((name) => ({ categoryName: "", name, isCustom: true, isDeleted: false }));
  const subcategories = dedupe(
    subSource
      .filter((s) => s && String(s.name || "").trim())
      .map((s) => {
        const cat = String(s.categoryName || "").trim().slice(0, 60);
        const name = String(s.name).trim().slice(0, 60);
        return { shopId, categoryName: cat, name, keyLower: `${cat.toLowerCase()}::${name.toLowerCase()}`, isCustom: s.isCustom !== false, isDeleted: Boolean(s.isDeleted) };
      }),
    (s) => [s.keyLower]
  );

  const products = dedupe(collect(payload.products, (raw) => productFromMobile(shopId, raw)), (p) => [String(p._id), p.clientId && `c:${p.clientId}`]);
  const sales = dedupe(collect(payload.sales_records, (raw) => saleFromMobile(raw)), (s) => [`b:${s.billNumber}`, s._id && String(s._id), s.clientId && `c:${s.clientId}`]);
  const khata = dedupe(collect(payload.khata_entries, (raw) => khataFromMobile(raw)), (k) => [k._id && String(k._id), k.clientId && `c:${k.clientId}`]);
  const tables = dedupe(collect(payload.dining_tables, (raw, i) => tableFromMobile(raw, i)), (tb) => [`c:${tb.clientId}`, `n:${tb.nameLower}`, tb._id && String(tb._id)]);
  const held = dedupe(collect(payload.held_orders, (raw) => heldFromMobile(raw)), (h) => [h._id && String(h._id), h.clientId && `c:${h.clientId}`]);

  return { shop, categories, subcategories, products, sales, khata, tables, held, skipped: counts.skipped };
}

/**
 * Like Promise.all, but waits for EVERY operation to settle before rejecting, so a
 * rollback never races writes that are still in flight.
 */
async function settleAll(ops) {
  const results = await Promise.allSettled(ops);
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** Replaces the shop's data with the parsed payload. */
async function applyParsed(shopId, p) {
  await settleAll([
    Product.deleteMany({ shopId }),
    SaleRecord.deleteMany({ shopId }),
    KhataEntry.deleteMany({ shopId }),
    DiningTable.deleteMany({ shopId }),
    HeldOrder.deleteMany({ shopId }),
    Category.deleteMany({ shopId }),
    SubCategory.deleteMany({ shopId }),
  ]);
  const opts = { ordered: true };
  await settleAll([
    p.shop && Object.keys(p.shop).length
      ? ShopProfile.updateOne({ shopId }, { $set: p.shop }, { upsert: true, runValidators: true })
      : null,
    p.categories.length ? Category.insertMany(p.categories, opts) : null,
    p.subcategories.length ? SubCategory.insertMany(p.subcategories, opts) : null,
    p.products.length ? Product.insertMany(p.products, opts) : null,
    p.sales.length ? SaleRecord.insertMany(p.sales, opts) : null,
    p.khata.length ? KhataEntry.insertMany(p.khata, opts) : null,
    p.tables.length ? DiningTable.insertMany(p.tables, opts) : null,
    p.held.length ? HeldOrder.insertMany(p.held, opts) : null,
  ]);
  return {
    products: p.products.length,
    sales: p.sales.length,
    khataEntries: p.khata.length,
    tables: p.tables.length,
    heldOrders: p.held.length,
    categories: p.categories.length,
    subcategories: p.subcategories.length,
    skipped: p.skipped,
  };
}

/**
 * Restore: validate → pre-restore safety snapshot → replace data.
 * On ANY failure the safety payload is re-applied (rollback) — no replica set needed.
 */
export async function restorePayload(shopId, payload) {
  validatePayload(payload);
  const parsed = parsePayload(shopId, payload);

  const safetyPayload = await buildBackupPayload(shopId);
  const safety = await saveSnapshot(shopId, safetyPayload, { kind: "safety" });

  try {
    const restored = await applyParsed(shopId, parsed);
    await applyRetention(shopId);
    return { restored, safetySnapshotId: String(safety._id), backupDate: payload.created_at || null };
  } catch (err) {
    logger.error("Restore failed, rolling back", err.message);
    try {
      await applyParsed(shopId, parsePayload(shopId, safetyPayload));
    } catch (rollbackErr) {
      logger.error("Restore rollback FAILED", rollbackErr.message);
      throw new AppError(500, "RESTORE_ROLLBACK_FAILED", "Restore failed and automatic rollback also failed. Restore the safety snapshot manually.", {
        safetySnapshotId: String(safety._id),
      });
    }
    throw new AppError(422, "RESTORE_FAILED", "Restore failed; your previous data was put back unchanged", {
      reason: err.message,
      safetySnapshotId: String(safety._id),
    });
  }
}

/**
 * Returns a stored snapshot's file so a device can restore it locally (the mobile
 * app's "download from cloud, restore into SQLite" flow). Gzip by default;
 * format "json" returns the plain Printigo_Full_Backup JSON.
 */
export async function getSnapshotFile(shopId, id, { format } = {}) {
  const snapshot = await BackupSnapshot.findOne(snapshotFilter(shopId, id)).select("name storageType storagePath").lean();
  if (!snapshot) throw new AppError(404, "NOT_FOUND", "Snapshot not found");
  let buffer;
  try {
    buffer = await readFile(snapshot);
  } catch {
    throw new AppError(410, "BACKUP_FILE_MISSING", "The backup file for this snapshot is no longer available");
  }
  const baseName = String(snapshot.name || backupFileName()).replace(/\.(printigobackup|json|gz)$/i, "");
  if (format === "json") {
    return { buffer: isGzip(buffer) ? await gunzip(buffer) : buffer, fileName: `${baseName}.json`, contentType: "application/json; charset=utf-8" };
  }
  return { buffer: isGzip(buffer) ? buffer : await gzip(buffer), fileName: `${baseName}.printigobackup`, contentType: "application/gzip" };
}

export async function restoreSnapshot(shopId, id) {
  const snapshot = await BackupSnapshot.findOne(snapshotFilter(shopId, id)).lean();
  if (!snapshot) throw new AppError(404, "NOT_FOUND", "Snapshot not found");
  let buffer;
  try {
    buffer = await readFile(snapshot);
  } catch {
    throw new AppError(410, "BACKUP_FILE_MISSING", "The backup file for this snapshot is no longer available");
  }
  const payload = await decodeBackup(buffer);
  return restorePayload(shopId, payload);
}
