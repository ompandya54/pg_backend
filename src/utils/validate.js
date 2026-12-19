import { AppError } from "./commonFun.js";

/**
 * Tiny whitelist validator (no dependency). `pick(input, schema)` returns a new
 * object containing ONLY schema keys (unknown keys are stripped), coerced and
 * bounds-checked. Throws AppError(400, "VALIDATION_ERROR") listing every bad field.
 *
 * Rule shape: { type, required, nullable, default, alias: [], max, min, gt,
 *               values (enum), pattern, lower, upper, trim, items, schema }
 */

const TRUE_VALUES = new Set([true, 1, "1", "true", "yes", "on"]);
const FALSE_VALUES = new Set([false, 0, "0", "false", "no", "off"]);

function coerce(rule, raw, path, errors) {
  const fail = (message) => {
    errors.push({ field: path, message });
    return undefined;
  };

  if (raw === null) {
    if (rule.nullable) return null;
    if (rule.type === "string" && !rule.required) return "";
    return fail("must not be null");
  }

  switch (rule.type) {
    case "string": {
      let s = raw;
      if (typeof s === "number" || typeof s === "boolean") s = String(s);
      if (typeof s !== "string") return fail("must be a string");
      if (rule.trim !== false) s = s.trim();
      if (rule.lower) s = s.toLowerCase();
      if (rule.upper) s = s.toUpperCase();
      const max = rule.max ?? 500;
      if (s.length > max) return fail(`must be at most ${max} characters`);
      if (rule.min && s.length < rule.min) return fail(`must be at least ${rule.min} characters`);
      if (rule.required && !s) return fail("is required");
      if (rule.pattern && s && !rule.pattern.test(s)) return fail("has an invalid format");
      return s;
    }
    case "number":
    case "int": {
      const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isFinite(n)) return fail("must be a number");
      if (rule.type === "int" && !Number.isInteger(n)) return fail("must be an integer");
      if (rule.min !== undefined && n < rule.min) return fail(`must be >= ${rule.min}`);
      if (rule.gt !== undefined && n <= rule.gt) return fail(`must be > ${rule.gt}`);
      if (rule.max !== undefined && n > rule.max) return fail(`must be <= ${rule.max}`);
      return n;
    }
    case "bool": {
      const key = typeof raw === "string" ? raw.toLowerCase() : raw;
      if (TRUE_VALUES.has(key)) return true;
      if (FALSE_VALUES.has(key)) return false;
      return fail("must be a boolean");
    }
    case "enum": {
      let s = typeof raw === "string" ? raw.trim() : raw;
      if (rule.lower && typeof s === "string") s = s.toLowerCase();
      if (!rule.values.includes(s)) return fail(`must be one of: ${rule.values.join(", ")}`);
      return s;
    }
    case "date": {
      const d = raw instanceof Date ? raw : new Date(raw);
      if (Number.isNaN(d.getTime())) return fail("must be a valid date");
      return d;
    }
    case "array": {
      if (!Array.isArray(raw)) return fail("must be an array");
      const max = rule.max ?? 1000;
      if (raw.length > max) return fail(`must contain at most ${max} entries`);
      if (rule.min && raw.length < rule.min) return fail(`must contain at least ${rule.min} entries`);
      if (!rule.items) return raw;
      const out = [];
      raw.forEach((item, i) => {
        const itemPath = `${path}[${i}]`;
        const val = rule.items.type === "object" && rule.items.schema
          ? pickInto(item, rule.items.schema, itemPath, errors)
          : coerce(rule.items, item, itemPath, errors);
        if (val !== undefined) out.push(val);
      });
      return out;
    }
    case "object": {
      if (typeof raw !== "object" || Array.isArray(raw)) return fail("must be an object");
      if (rule.schema) return pickInto(raw, rule.schema, path, errors);
      return raw;
    }
    case "any":
    default:
      return raw;
  }
}

function resolveRaw(src, key, rule) {
  if (src[key] !== undefined) return src[key];
  if (rule.alias) {
    for (const a of rule.alias) {
      if (src[a] !== undefined) return src[a];
    }
  }
  return undefined;
}

function pickInto(input, schema, prefix, errors, partial = false) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    errors.push({ field: prefix || "body", message: "must be an object" });
    return undefined;
  }
  const out = {};
  for (const key of Object.keys(schema)) {
    const rule = schema[key];
    const path = prefix ? `${prefix}.${key}` : key;
    const raw = resolveRaw(input, key, rule);
    const missing = raw === undefined || (raw === "" && rule.type !== "string" && !rule.emptyIsNull);
    if (missing) {
      if (rule.required && !partial) errors.push({ field: path, message: "is required" });
      else if (!partial && rule.default !== undefined) {
        out[key] = typeof rule.default === "function" ? rule.default() : rule.default;
      }
      continue;
    }
    const val = coerce(rule, raw === "" && rule.emptyIsNull ? null : raw, path, errors);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

/**
 * @param {object} input request body / query
 * @param {object} schema rule map
 * @param {{ partial?: boolean, errors?: any[] }} [opts] partial=true → only keys present are returned
 */
export function pick(input, schema, opts = {}) {
  const errors = opts.errors || [];
  const out = pickInto(input ?? {}, schema, opts.prefix || "", errors, Boolean(opts.partial)) || {};
  if (!opts.errors && errors.length) {
    const first = errors[0];
    throw new AppError(400, "VALIDATION_ERROR", `Invalid ${first.field}: ${first.message}`, errors.slice(0, 25));
  }
  return out;
}

/** Rule builders (keep schemas short & readable). */
export const t = {
  str: (max = 200, extra = {}) => ({ type: "string", max, ...extra }),
  num: (extra = {}) => ({ type: "number", ...extra }),
  int: (extra = {}) => ({ type: "int", ...extra }),
  bool: (extra = {}) => ({ type: "bool", ...extra }),
  enum: (values, extra = {}) => ({ type: "enum", values, ...extra }),
  date: (extra = {}) => ({ type: "date", ...extra }),
  arr: (items, extra = {}) => ({ type: "array", items, ...extra }),
  obj: (schema, extra = {}) => ({ type: "object", schema, ...extra }),
  any: (extra = {}) => ({ type: "any", ...extra }),
};

/** Image magic-byte sniffing for base64 payloads (PNG, JPEG, WEBP, GIF). */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: ".png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: ".jpg" };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { mime: "image/webp", ext: ".webp" };
  if (buf.toString("ascii", 0, 3) === "GIF") return { mime: "image/gif", ext: ".gif" };
  return null;
}

/**
 * Validates a base64 image string (optionally a data: URI). Returns the clean
 * base64 body, or null for empty input. Throws 400 if not a real image.
 */
export function validateBase64Image(value, field = "image", maxBytes = 1.5 * 1024 * 1024) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}: must be a base64 string`);
  const body = value.replace(/^data:image\/[a-z+.-]+;base64,/i, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=_-]+$/.test(body)) throw new AppError(400, "VALIDATION_ERROR", `Invalid ${field}: not base64`);
  const buf = Buffer.from(body, "base64");
  if (buf.length > maxBytes) throw new AppError(413, "IMAGE_TOO_LARGE", `${field} exceeds ${Math.round(maxBytes / 1024)} KB`);
  if (!sniffImage(buf)) throw new AppError(400, "INVALID_IMAGE", `${field} is not a PNG, JPEG, WEBP or GIF image`);
  return body;
}
