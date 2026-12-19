import mongoose from "mongoose";
import { AppError } from "./commonFun.js";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export function parseLimit(value, def = DEFAULT_LIMIT, max = MAX_LIMIT) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
}

export function parseBool(value) {
  return value === true || value === "true" || value === "1";
}

export function escapeRegex(text = "") {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive "contains" regex, safely escaped and length-capped. */
export function searchRegex(text, max = 60) {
  const s = String(text || "").trim().slice(0, max);
  return s ? new RegExp(escapeRegex(s), "i") : null;
}

export function isObjectId(value) {
  if (value instanceof mongoose.Types.ObjectId) return true;
  return typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);
}

/** Filter that matches a doc by Mongo _id OR by mobile clientId. */
export function idOrClientFilter(shopId, idOrClient) {
  const key = String(idOrClient || "").trim();
  if (!key) throw new AppError(400, "VALIDATION_ERROR", "id is required");
  return isObjectId(key) ? { shopId, _id: key } : { shopId, clientId: key };
}

/* ------------------------------------------------------------------ */
/* Keyset cursors: "<epochMs>_<objectId>" over (dateField desc, _id desc) */
/* ------------------------------------------------------------------ */

export function encodeCursor(date, id) {
  if (!date || !id) return null;
  return `${new Date(date).getTime()}_${String(id)}`;
}

export function decodeCursor(cursor) {
  if (!cursor) return null;
  const [ms, id] = String(cursor).split("_");
  const time = Number(ms);
  if (!Number.isFinite(time) || !isObjectId(id)) {
    throw new AppError(400, "INVALID_CURSOR", "cursor is malformed");
  }
  return { date: new Date(time), id: new mongoose.Types.ObjectId(id) };
}

/** Adds a descending keyset condition on (field, _id) to `query` (mutates). */
export function applyDescCursor(query, field, cursor) {
  const c = decodeCursor(cursor);
  if (!c) return query;
  const cond = { $or: [{ [field]: { $lt: c.date } }, { [field]: c.date, _id: { $lt: c.id } }] };
  if (query.$and) query.$and.push(cond);
  else query.$and = [cond];
  return query;
}

/** Builds `{ items, nextCursor }` from a result fetched with limit + 1. */
export function pageOf(rows, limit, field, mapFn) {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  return {
    items: mapFn ? slice.map(mapFn) : slice,
    nextCursor: hasMore && last ? encodeCursor(last[field], last._id) : null,
  };
}

/** Offset cursor for aggregations sorted by computed values. */
export function parseOffset(cursor) {
  const n = Number.parseInt(cursor, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Converts a lean doc into an API DTO: `_id` → `id`, strips `__v` and `shopId`. */
export function toDto(doc, omit) {
  if (!doc) return null;
  const { _id, __v, shopId, ...rest } = doc;
  const out = { id: String(_id), ...rest };
  if (omit) for (const k of omit) delete out[k];
  return out;
}
