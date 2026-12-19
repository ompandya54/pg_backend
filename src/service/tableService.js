import { DiningTable, SyncTombstone } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { parseBool, parseLimit, idOrClientFilter } from "../utils/queryHelper.js";
import { estimateMobileBill, kotItemKey } from "../utils/billMath.js";
import { sanitizeBill } from "../utils/mobileBill.js";
import { createSale } from "./saleService.js";

const SUMMARY_FIELDS = "clientId name section seats sortOrder status occupiedAt kotCount itemCount total";
const CLEARED = {
  status: "available",
  activeBill: null,
  occupiedAt: null,
  note: null,
  printedKot: [],
  kotCount: 0,
  itemCount: 0,
  total: 0,
};

const kotToObject = (arr) => Object.fromEntries((arr || []).map((e) => [e.k, e.q]));
const kotToArray = (obj) =>
  Object.entries(obj || {})
    .map(([k, q]) => ({ k: String(k).slice(0, 200), q: Number(q) }))
    .filter((e) => Number.isFinite(e.q) && e.q > 0);

export function tableDto(tb, { summary = false } = {}) {
  const out = {
    id: String(tb._id),
    clientId: tb.clientId,
    name: tb.name,
    section: tb.section,
    seats: tb.seats,
    sortOrder: tb.sortOrder,
    status: tb.status,
    occupiedAt: tb.occupiedAt,
    kotCount: tb.kotCount,
    itemCount: tb.itemCount,
    total: tb.total,
  };
  if (!summary) {
    out.note = tb.note ?? null;
    out.activeBill = tb.activeBill ?? null;
    out.printedKotQuantities = kotToObject(tb.printedKot);
    out.updatedAt = tb.updatedAt;
  }
  return out;
}

const tableSchema = {
  clientId: t.str(64, { alias: ["id"] }),
  name: t.str(40),
  section: t.str(40),
  seats: t.int({ min: 1, max: 100 }),
  sortOrder: t.int({ min: 0, max: 100000 }),
  note: t.str(300, { nullable: true }),
  status: t.enum(["available", "occupied", "billPrinted"]),
  activeBill: t.any({ nullable: true }),
  occupiedAt: t.date({ nullable: true }),
  printedKotQuantities: t.any({ nullable: true }),
  kotCount: t.int({ min: 0, max: 100000 }),
};

/** Applies mobile DiningTable invariants (status forced "available" without a bill, etc.). */
function applyState(input, current = {}) {
  const set = {};
  for (const k of ["name", "section", "seats", "sortOrder", "note"]) if (input[k] !== undefined) set[k] = input[k];
  if (set.name !== undefined) {
    if (!set.name) throw new AppError(400, "VALIDATION_ERROR", "Table name cannot be empty");
    set.nameLower = set.name.toLowerCase();
  }

  if (input.activeBill !== undefined) {
    const bill = sanitizeBill(input.activeBill, "activeBill");
    if (!bill) return { ...set, ...CLEARED, note: input.note ?? null };
    const { itemCount, total } = estimateMobileBill(bill);
    set.activeBill = bill;
    set.itemCount = itemCount;
    set.total = total;
    const status = input.status && input.status !== "available" ? input.status : current.status === "billPrinted" ? "billPrinted" : "occupied";
    set.status = status;
    set.occupiedAt = input.occupiedAt ?? current.occupiedAt ?? new Date();
  } else if (input.status !== undefined) {
    set.status = current.activeBill ? input.status : "available";
    if (input.occupiedAt !== undefined) set.occupiedAt = input.occupiedAt;
  }

  const hasBill = set.activeBill !== undefined ? Boolean(set.activeBill) : Boolean(current.activeBill);
  if (input.printedKotQuantities !== undefined && hasBill) set.printedKot = kotToArray(input.printedKotQuantities);
  if (input.kotCount !== undefined && hasBill) set.kotCount = input.kotCount;
  return set;
}

export async function listTables(shopId, q = {}) {
  const summary = parseBool(q.summary);
  const rows = await DiningTable.find({ shopId })
    .select(summary ? SUMMARY_FIELDS : "-__v -shopId -nameLower -rev -createdAt")
    .sort({ sortOrder: 1, _id: 1 })
    .limit(parseLimit(q.limit, 200, 500))
    .lean();
  return rows.map((r) => tableDto(r, { summary }));
}

export async function getTable(shopId, id) {
  const tb = await DiningTable.findOne(idOrClientFilter(shopId, id)).lean();
  if (!tb) throw new AppError(404, "NOT_FOUND", "Table not found");
  return tableDto(tb);
}

export async function seedDefaultTables(shopId) {
  const count = await DiningTable.countDocuments({ shopId });
  if (count > 0) return { created: 0 };
  const docs = Array.from({ length: 8 }, (_, i) => ({
    shopId,
    clientId: `table_${i + 1}`,
    name: `Table ${i + 1}`,
    nameLower: `table ${i + 1}`,
    section: "Main Hall",
    seats: 4,
    sortOrder: i,
  }));
  try {
    const res = await DiningTable.insertMany(docs, { ordered: false });
    return { created: res.length };
  } catch (err) {
    if (err?.code === 11000 || err?.writeErrors) return { created: err.insertedDocs?.length ?? 0 };
    throw err;
  }
}

export async function createTable(shopId, body) {
  const input = pick(body, tableSchema, { partial: true });
  if (!input.name) throw new AppError(400, "VALIDATION_ERROR", "Invalid name: is required");
  const set = applyState(input);
  if (input.sortOrder === undefined) {
    const last = await DiningTable.findOne({ shopId }).sort({ sortOrder: -1 }).select("sortOrder").lean();
    set.sortOrder = last ? last.sortOrder + 1 : 0;
  }
  const doc = await DiningTable.create({
    shopId,
    clientId: input.clientId || `table_${Date.now()}${Math.floor(Math.random() * 1000)}`,
    section: "Main Hall",
    seats: 4,
    ...set,
  });
  return tableDto(doc.toObject());
}

export async function updateTable(shopId, id, body) {
  const input = pick(body, tableSchema, { partial: true });
  delete input.clientId;
  const current = await DiningTable.findOne(idOrClientFilter(shopId, id)).select("_id status activeBill occupiedAt").lean();
  if (!current) throw new AppError(404, "NOT_FOUND", "Table not found");
  const set = applyState(input, current);
  if (!Object.keys(set).length) throw new AppError(400, "VALIDATION_ERROR", "No fields to update");
  const saved = await DiningTable.findOneAndUpdate({ _id: current._id, shopId }, { $set: set, $inc: { rev: 1 } }, {
    returnDocument: "after",
    runValidators: true,
  }).lean();
  return tableDto(saved);
}

export async function deleteTable(shopId, id, { force = false } = {}) {
  const filter = idOrClientFilter(shopId, id);
  if (!force) filter.activeBill = null;
  const removed = await DiningTable.findOneAndDelete(filter, { projection: { _id: 1, clientId: 1 } }).lean();
  if (!removed) {
    const exists = await DiningTable.exists(idOrClientFilter(shopId, id));
    if (exists) throw new AppError(409, "TABLE_OCCUPIED", "Table has an active order. Settle it or pass ?force=true");
    throw new AppError(404, "NOT_FOUND", "Table not found");
  }
  await SyncTombstone.create({ shopId, entity: "table", refId: String(removed._id), clientId: removed.clientId });
  return { id: String(removed._id) };
}

/* -------------------------------- KOT -------------------------------- */

/** Mobile computePendingKotItems: only new / increased quantities since the last KOT. */
function pendingKot(bill, printed) {
  const counts = new Map();
  const rep = new Map();
  for (const item of bill.items) {
    const key = kotItemKey(item);
    counts.set(key, (counts.get(key) || 0) + item.quantity);
    if (!rep.has(key)) rep.set(key, item);
  }
  const delta = [];
  for (const [key, total] of counts) {
    const diff = total - (printed.get(key) || 0);
    if (diff > 0) delta.push({ ...rep.get(key), quantity: diff });
  }
  return { delta, counts };
}

export async function printKot(shopId, id, body = {}) {
  const input = pick(body, { activeBill: t.any({ nullable: true }) }, { partial: true });
  const table = await DiningTable.findOne(idOrClientFilter(shopId, id)).lean();
  if (!table) throw new AppError(404, "NOT_FOUND", "Table not found");

  const bill = input.activeBill !== undefined ? sanitizeBill(input.activeBill, "activeBill") : table.activeBill;
  if (!bill || !bill.items?.length) throw new AppError(409, "TABLE_EMPTY", "Table has no items to send to the kitchen");

  const printed = new Map((table.printedKot || []).map((e) => [e.k, e.q]));
  const { delta, counts } = pendingKot(bill, printed);
  const savedBill = { ...bill, tableOrToken: table.name, showOrderTokenSlip: false };
  const { itemCount, total } = estimateMobileBill(savedBill);
  const base = {
    activeBill: savedBill,
    itemCount,
    total,
    status: table.status === "billPrinted" ? "billPrinted" : "occupied",
    occupiedAt: table.occupiedAt || new Date(),
  };

  const kotNumber = delta.length ? table.kotCount + 1 : null;
  const set = delta.length
    ? { ...base, printedKot: [...counts].map(([k, q]) => ({ k, q })), kotCount: kotNumber }
    : base;

  const saved = await DiningTable.findOneAndUpdate({ _id: table._id, shopId, rev: table.rev }, { $set: set, $inc: { rev: 1 } }, {
    returnDocument: "after",
    projection: SUMMARY_FIELDS,
  }).lean();
  if (!saved) throw new AppError(409, "CONFLICT", "Table was updated by another device. Please retry.");

  return {
    kotNumber,
    tableName: table.name,
    tableOrToken: kotNumber ? `${table.name} • KOT #${kotNumber}` : table.name,
    items: delta,
    table: tableDto(saved, { summary: true }),
  };
}

/* ------------------------------ shift / merge ------------------------------ */

export async function mergeTables(shopId, body) {
  const { fromId, toId } = pick(body, {
    fromId: t.str(64, { required: true, alias: ["fromTableId", "sourceId"] }),
    toId: t.str(64, { required: true, alias: ["toTableId", "targetId"] }),
  });
  if (fromId === toId) throw new AppError(400, "VALIDATION_ERROR", "Source and target tables must differ");

  const fromF = idOrClientFilter(shopId, fromId);
  const toF = idOrClientFilter(shopId, toId);
  const strip = ({ shopId: _s, ...rest }) => rest;
  const rows = await DiningTable.find({ shopId, $or: [strip(fromF), strip(toF)] }).lean();
  const matches = (row, f) => (f._id ? String(row._id) === String(f._id) : row.clientId === f.clientId);
  const from = rows.find((r) => matches(r, fromF));
  const to = rows.find((r) => matches(r, toF));
  if (!from || !to) throw new AppError(404, "NOT_FOUND", "Table not found");
  if (String(from._id) === String(to._id)) throw new AppError(400, "VALIDATION_ERROR", "Source and target tables must differ");
  if (!from.activeBill) throw new AppError(409, "TABLE_EMPTY", "Source table has no active order");

  let toSet;
  let mode;
  if (!to.activeBill || to.status === "available") {
    mode = "shift";
    toSet = {
      status: from.status === "available" ? "occupied" : from.status,
      activeBill: { ...from.activeBill, tableOrToken: to.name },
      occupiedAt: from.occupiedAt || new Date(),
      note: from.note ?? null,
      printedKot: from.printedKot || [],
      kotCount: from.kotCount,
      itemCount: from.itemCount,
      total: from.total,
    };
  } else {
    mode = "merge";
    const merged = [...to.activeBill.items.map((i) => ({ ...i }))];
    for (const item of from.activeBill.items) {
      const idx = merged.findIndex((e) => kotItemKey(e) === kotItemKey(item));
      if (idx !== -1) merged[idx].quantity += item.quantity;
      else merged.push({ ...item });
    }
    const kot = new Map((to.printedKot || []).map((e) => [e.k, e.q]));
    for (const e of from.printedKot || []) kot.set(e.k, (kot.get(e.k) || 0) + e.q);
    const earlier =
      to.occupiedAt && from.occupiedAt && new Date(from.occupiedAt) < new Date(to.occupiedAt) ? from.occupiedAt : to.occupiedAt ?? from.occupiedAt;
    const bill = { ...to.activeBill, items: merged, tableOrToken: to.name };
    const { itemCount, total } = estimateMobileBill(bill);
    toSet = {
      status: "occupied",
      activeBill: bill,
      occupiedAt: earlier,
      printedKot: [...kot].map(([k, q]) => ({ k, q })),
      kotCount: to.kotCount + from.kotCount,
      itemCount,
      total,
    };
  }

  const target = await DiningTable.findOneAndUpdate({ _id: to._id, shopId, rev: to.rev }, { $set: toSet, $inc: { rev: 1 } }, {
    returnDocument: "after",
    projection: SUMMARY_FIELDS + " rev",
  }).lean();
  if (!target) throw new AppError(409, "CONFLICT", "Target table changed. Please retry.");

  const source = await DiningTable.findOneAndUpdate({ _id: from._id, shopId, rev: from.rev }, { $set: CLEARED, $inc: { rev: 1 } }, {
    returnDocument: "after",
    projection: SUMMARY_FIELDS,
  }).lean();
  if (!source) {
    // Compensate: put the target back exactly as it was.
    const original = {};
    for (const k of Object.keys(toSet)) original[k] = to[k] === undefined ? null : to[k];
    await DiningTable.updateOne({ _id: to._id, shopId, rev: target.rev }, { $set: original, $inc: { rev: 1 } });
    throw new AppError(409, "CONFLICT", "Source table changed. Please retry.");
  }

  const { rev, ...targetOut } = target;
  return { mode, from: tableDto(source, { summary: true }), to: tableDto(targetOut, { summary: true }) };
}

/* -------------------------------- settle -------------------------------- */

const settleSchema = {
  paymentMode: t.any({ alias: ["paymentMethod"] }),
  splitPayments: t.any(),
  customerName: t.any(),
  customerPhone: t.any(),
  discount: t.any(),
  taxRate: t.any(),
  taxInclusive: t.any(),
  billNumber: t.any(),
  clientId: t.any(),
  grandTotal: t.any({ alias: ["totalAmount"] }),
  tzOffsetMinutes: t.any(),
};

/** Creates/upserts the SaleRecord from the table's bill, then frees the table. */
export async function settleTable(shopId, id, body = {}) {
  const o = pick(body, settleSchema, { partial: true });
  const table = await DiningTable.findOne(idOrClientFilter(shopId, id)).select("_id name rev activeBill").lean();
  if (!table) throw new AppError(404, "NOT_FOUND", "Table not found");
  const bill = table.activeBill;
  if (!bill?.items?.length) throw new AppError(409, "TABLE_EMPTY", "Table has no active order to settle");

  const billNumber = o.billNumber ?? (bill.billNumber || undefined);
  const saleInput = {
    items: bill.items.map((i) => {
      const out = {
        productId: i.productId ?? null,
        variantId: i.variantId ?? null,
        name: i.name,
        variantName: i.variant ?? i.variantName ?? null,
        category: i.category ?? null,
        subCategory: i.subCategory ?? null,
        quantity: i.quantity,
        unitPrice: i.price ?? i.unitPrice,
        notes: i.notes ?? null,
      };
      if (i.taxRate !== undefined && i.taxRate !== null) out.taxRate = i.taxRate;
      return out;
    }),
    customerName: o.customerName ?? (bill.customerName || undefined),
    customerPhone: o.customerPhone ?? (bill.customerPhone || undefined),
    discount: o.discount ?? bill.discount ?? 0,
    taxRate: o.taxRate ?? (typeof bill.taxRate === "number" ? bill.taxRate : undefined),
    // Mobile Bill maps are tax-exclusive unless they say otherwise (same rule as table totals).
    taxInclusive: o.taxInclusive ?? bill.taxInclusive === true,
    paymentMode: o.paymentMode ?? bill.paymentMode,
    splitPayments: o.splitPayments ?? bill.splitPayments ?? undefined,
    tableOrToken: table.name,
    billNumber,
    // Deterministic id → a double-tapped settle upserts the same bill instead of creating two.
    clientId: o.clientId ?? (billNumber ? undefined : `settle_${table._id}_${table.rev}`),
    grandTotal: o.grandTotal,
    tzOffsetMinutes: o.tzOffsetMinutes,
  };
  for (const k of Object.keys(saleInput)) if (saleInput[k] === undefined) delete saleInput[k];

  const sale = await createSale(shopId, saleInput);
  const freed = await DiningTable.findOneAndUpdate({ _id: table._id, shopId }, { $set: CLEARED, $inc: { rev: 1 } }, {
    returnDocument: "after",
    projection: SUMMARY_FIELDS,
  }).lean();
  return { sale, table: tableDto(freed, { summary: true }) };
}
