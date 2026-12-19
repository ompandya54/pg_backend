/**
 * Bill math shared by sales, tables, held orders, backup & sync.
 * Mirrors Printigo mobile `Bill` (lib/models/bill.dart) exactly.
 *
 * TAX UNITS (important):
 *   Product.taxRate              → PERCENT  (0..100, e.g. 5 = 5%)
 *   ShopProfile/Bill/BillItem    → DECIMAL  (0..1,   e.g. 0.05 = 5%)
 */

export const IST_OFFSET_MIN = 330; // UTC+05:30

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** Legacy backend stored shop taxRate as a percent (e.g. 5). Normalise to decimal. */
export function normalizeDecimalRate(rate) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return 0;
  return r > 1 ? r / 100 : r;
}

/* ----------------------------- timezone ----------------------------- */

export function resolveOffset(shop, requested) {
  if (shop?.useLocalTimezone && Number.isFinite(requested) && requested >= -720 && requested <= 840) {
    return requested;
  }
  return IST_OFFSET_MIN;
}

function shifted(date, offsetMin) {
  return new Date(new Date(date).getTime() + offsetMin * 60000);
}

const pad = (n, w = 2) => String(n).padStart(w, "0");

/** "DDMM" key used for daily bill sequence resets. */
export function dateKeyDDMM(date, offsetMin = IST_OFFSET_MIN) {
  const d = shifted(date, offsetMin);
  return `${pad(d.getUTCDate())}${pad(d.getUTCMonth() + 1)}`;
}

/** "YYYY-MM-DD" in the shop timezone. */
export function ymd(date, offsetMin = IST_OFFSET_MIN) {
  const d = shifted(date, offsetMin);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "YYYYMMDD_HHmmss" in the shop timezone (backup file names). */
export function stamp(date, offsetMin = IST_OFFSET_MIN) {
  const d = shifted(date, offsetMin);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(
    d.getUTCMinutes()
  )}${pad(d.getUTCSeconds())}`;
}

/** Mobile `formatBillNumber`: `<DD><MM><seq>` e.g. 19121, 191212, 1912100. */
export function formatBillNumber(date, seq, offsetMin = IST_OFFSET_MIN) {
  return `${dateKeyDDMM(date, offsetMin)}${seq}`;
}

/** UTC bounds of a shop-local calendar day range ("YYYY-MM-DD" inclusive). */
export function rangeBounds(from, to, offsetMin = IST_OFFSET_MIN) {
  const parse = (s, endOfDay) => {
    if (!s) return null;
    const str = String(s);
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      const base = Date.parse(`${str}T00:00:00.000Z`) - offsetMin * 60000;
      return new Date(endOfDay ? base + 86400000 - 1 : base);
    }
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  return { start: parse(from, false), end: parse(to, true) };
}

/* --------------------------- payment modes --------------------------- */

export function isCreditMode(mode) {
  const lower = String(mode || "").toLowerCase();
  return lower.includes("credit") || lower.includes("due") || lower.includes("khata") || lower.includes("udhar");
}

/** Canonicalises common spellings; unknown labels are kept (trimmed, max 40). */
export function normalizePaymentMode(mode) {
  const raw = String(mode ?? "").trim();
  if (!raw) return "Cash";
  const lower = raw.toLowerCase();
  if (lower === "cash") return "Cash";
  if (lower === "card" || lower === "debit card" || lower === "credit card") return "Card";
  if (lower === "upi" || lower === "qr" || lower === "upi / qr" || lower === "upi/qr" || lower === "upi qr") return "UPI / QR";
  if (lower === "split") return "Split";
  if (["credit", "due", "credit / due", "credit/due", "khata", "udhar"].includes(lower)) return "Credit / Due";
  return raw.slice(0, 40);
}

/** Mobile `Bill.khataDueAmount`. */
export function khataDueAmount({ paymentMode, splitPayments, grandTotal }) {
  const isSplit = Array.isArray(splitPayments) && splitPayments.length > 0;
  if (isSplit) {
    return round2(splitPayments.filter((s) => isCreditMode(s.mode)).reduce((sum, s) => sum + Number(s.amount || 0), 0));
  }
  return isCreditMode(paymentMode) ? round2(grandTotal) : 0;
}

/** Returns null when splits are valid (|sum - total| < 0.05), else the mismatch amount. */
export function splitMismatch(splitPayments, grandTotal) {
  if (!Array.isArray(splitPayments) || splitPayments.length === 0) return null;
  const sum = splitPayments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const diff = Math.abs(sum - grandTotal);
  return diff < 0.05 ? null : round2(sum);
}

/* ------------------------------ totals ------------------------------- */

/**
 * Exact mobile tax-after-discount math.
 * items: [{ quantity, unitPrice, taxRate (decimal | null) }]
 *
 *   subtotal  = Σ qty * price
 *   discount  = clamp(discount, 0, subtotal)
 *   factor    = subtotal > 0 ? (subtotal - discount) / subtotal : 1
 *   exclusive → tax = Σ line * factor * rate;           total = (sub - disc) + pkg + tax
 *   inclusive → tax = Σ line*factor - line*factor/(1+r); total = (sub - disc) + pkg
 */
export function computeTotals({
  items,
  discount = 0,
  taxRate = 0,
  taxInclusive = false,
  packagingCharge = 0,
  chargesTaxExcluded = true,
}) {
  const billRate = normalizeDecimalRate(taxRate);
  let subtotalRaw = 0;
  const lines = items.map((it) => {
    const raw = Number(it.quantity) * Number(it.unitPrice);
    subtotalRaw += raw;
    return { ...it, _raw: raw, lineTotal: round2(raw) };
  });

  const disc = Number(discount) > 0 && subtotalRaw > 0 ? Math.min(Number(discount), subtotalRaw) : 0;
  const factor = subtotalRaw > 0 ? (subtotalRaw - disc) / subtotalRaw : 1;
  const pkg = Math.max(0, Number(packagingCharge) || 0);

  let tax = 0;
  for (const line of lines) {
    const rate = line.taxRate === null || line.taxRate === undefined ? billRate : Number(line.taxRate);
    if (!(rate > 0)) continue;
    const taxable = line._raw * factor;
    tax += taxInclusive ? taxable - taxable / (1 + rate) : taxable * rate;
  }
  if (pkg > 0 && !chargesTaxExcluded && billRate > 0) {
    tax += taxInclusive ? pkg - pkg / (1 + billRate) : pkg * billRate;
  }

  const afterDiscount = subtotalRaw - disc;
  const grandRaw = taxInclusive ? afterDiscount + pkg : afterDiscount + pkg + tax;

  for (const line of lines) delete line._raw;
  return {
    lines,
    subtotal: round2(subtotalRaw),
    discountAmount: round2(disc),
    packagingCharge: round2(pkg),
    taxRate: billRate,
    taxAmount: round2(tax),
    grandTotal: round2(grandRaw),
  };
}

/** Total quantity across items (mobile `totalItemCount`). */
export function totalQuantity(items) {
  return Array.isArray(items) ? items.reduce((s, i) => s + (Number(i?.quantity) || 0), 0) : 0;
}

/** Estimated total of a raw mobile Bill map ({ items:[{quantity,price,taxRate}], taxRate, discount }). */
export function estimateMobileBill(bill) {
  if (!bill || !Array.isArray(bill.items) || bill.items.length === 0) return { itemCount: 0, total: 0 };
  const { grandTotal } = computeTotals({
    items: bill.items.map((i) => ({
      quantity: Number(i.quantity) || 0,
      unitPrice: Number(i.price ?? i.unitPrice) || 0,
      taxRate: i.taxRate ?? null,
    })),
    discount: Number(bill.discount) || 0,
    taxRate: Number(bill.taxRate) || 0,
    taxInclusive: bill.taxInclusive === true,
    packagingCharge: Number(bill.packagingCharge) || 0,
  });
  return { itemCount: totalQuantity(bill.items), total: grandTotal };
}

/** Mobile `DiningTable.kotItemKey`. */
export function kotItemKey(item) {
  return `${String(item?.name ?? "").trim().toLowerCase()}::${String(item?.variant ?? item?.variantName ?? "")
    .trim()
    .toLowerCase()}`;
}

/** Khata customer grouping key: phone, else lowercase trimmed name. */
export function customerKeyOf(name, phone) {
  const p = String(phone || "").trim();
  return p || String(name || "").trim().toLowerCase();
}
