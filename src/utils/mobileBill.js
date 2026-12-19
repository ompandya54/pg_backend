import { AppError } from "./commonFun.js";

const MAX_BILL_BYTES = 256 * 1024;

/**
 * Validates & slims a raw mobile `Bill` map stored as Mixed (tables, held orders).
 * Strips heavy/unsafe keys (logoBase64, Mongo operators) and checks items.
 */
export function sanitizeBill(raw, field = "bill") {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}: must be an object`);
  }
  const { logoBase64, logoBytes, _id, ...rest } = raw;
  for (const key of Object.keys(rest)) {
    if (key.startsWith("$") || key.includes(".")) delete rest[key];
  }
  const items = Array.isArray(rest.items) ? rest.items : [];
  if (items.length > 500) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items: too many items`);
  rest.items = items.map((it, i) => {
    if (!it || typeof it !== "object") throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items[${i}]`);
    const name = String(it.name ?? "").trim();
    const quantity = Number(it.quantity);
    const price = Number(it.price ?? it.unitPrice);
    if (!name) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items[${i}].name: is required`);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items[${i}].quantity`);
    if (!Number.isFinite(price) || price < 0) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items[${i}].price`);
    const out = { name: name.slice(0, 160), quantity, price };
    for (const k of ["category", "subCategory", "variant", "notes", "productId", "variantId"]) {
      if (it[k] !== undefined && it[k] !== null) out[k] = String(it[k]).slice(0, 200);
    }
    if (it.taxRate !== undefined && it.taxRate !== null) {
      const r = Number(it.taxRate);
      if (!Number.isFinite(r) || r < 0 || r > 1) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}.items[${i}].taxRate: decimal 0..1`);
      out.taxRate = r;
    }
    return out;
  });
  if (Buffer.byteLength(JSON.stringify(rest)) > MAX_BILL_BYTES) {
    throw new AppError(413, "PAYLOAD_TOO_LARGE", `${field} is too large`);
  }
  return rest;
}
