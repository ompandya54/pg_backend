import { KhataEntry, SyncTombstone } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { round2, customerKeyOf, rangeBounds } from "../utils/billMath.js";
import {
  parseLimit,
  parseBool,
  parseOffset,
  searchRegex,
  idOrClientFilter,
  applyDescCursor,
  pageOf,
  toDto,
} from "../utils/queryHelper.js";

const ENTRY_FIELDS = "clientId customerName customerPhone customerKey type amount billNumber note date";

/** Mobile KhataEntry.toMap uses snake_case; accept both. type "due" → debit. */
const entrySchema = {
  clientId: t.str(64, { alias: ["id"] }),
  customerName: t.str(100, { alias: ["customer_name"] }),
  customerPhone: t.str(20, { alias: ["customer_phone"] }),
  type: t.enum(["debit", "credit", "due"], { lower: true }),
  amount: t.num({ gt: 0, max: 1e9 }),
  billNumber: t.str(30, { nullable: true, alias: ["bill_number"] }),
  note: t.str(300, { nullable: true }),
  date: t.date(),
};

export function normalizeKhataInput(body, { partial = false, errors } = {}) {
  const input = pick(body, entrySchema, { partial: true, errors });
  if (input.type === "due") input.type = "debit";
  if (!partial && !errors) {
    if (!input.customerName) throw new AppError(400, "VALIDATION_ERROR", "Invalid customerName: is required");
    if (!input.type) throw new AppError(400, "VALIDATION_ERROR", "Invalid type: is required");
    if (input.amount === undefined) throw new AppError(400, "VALIDATION_ERROR", "Invalid amount: is required");
  }
  return input;
}

export async function getSummary(shopId, q = {}) {
  const match = { shopId };
  const rx = searchRegex(q.search);
  if (rx) match.$or = [{ customerName: rx }, { customerPhone: rx }];

  const limit = parseLimit(q.limit, 50, 200);
  const skip = parseOffset(q.cursor);
  const pipeline = [
    { $match: match },
    { $sort: { customerKey: 1, date: -1 } },
    {
      $group: {
        _id: "$customerKey",
        customerName: { $first: "$customerName" },
        customerPhone: { $first: "$customerPhone" },
        totalDebit: { $sum: { $cond: [{ $eq: ["$type", "debit"] }, "$amount", 0] } },
        totalCredit: { $sum: { $cond: [{ $eq: ["$type", "credit"] }, "$amount", 0] } },
        entryCount: { $sum: 1 },
        lastTransactionDate: { $max: "$date" },
      },
    },
    { $addFields: { dueBalance: { $round: [{ $subtract: ["$totalDebit", "$totalCredit"] }, 2] } } },
  ];
  if (parseBool(q.onlyDue)) pipeline.push({ $match: { dueBalance: { $gt: 0.01 } } });
  pipeline.push({ $sort: { dueBalance: -1, lastTransactionDate: -1, _id: 1 } });

  const project = {
    $project: {
      _id: 0,
      customerKey: "$_id",
      customerName: 1,
      customerPhone: 1,
      totalDebit: { $round: ["$totalDebit", 2] },
      totalCredit: { $round: ["$totalCredit", 2] },
      dueBalance: 1,
      entryCount: 1,
      lastTransactionDate: 1,
    },
  };

  if (parseBool(q.withTotals)) {
    pipeline.push({
      $facet: {
        items: [{ $skip: skip }, { $limit: limit + 1 }, project],
        totals: [
          {
            $group: {
              _id: null,
              customers: { $sum: 1 },
              totalDue: { $sum: { $cond: [{ $gt: ["$dueBalance", 0] }, "$dueBalance", 0] } },
            },
          },
        ],
      },
    });
    const [res] = await KhataEntry.aggregate(pipeline).allowDiskUse(true);
    const hasMore = res.items.length > limit;
    const totals = res.totals[0] || { customers: 0, totalDue: 0 };
    return {
      items: hasMore ? res.items.slice(0, limit) : res.items,
      nextCursor: hasMore ? String(skip + limit) : null,
      totals: { customers: totals.customers, totalDue: round2(totals.totalDue) },
    };
  }

  pipeline.push({ $skip: skip }, { $limit: limit + 1 }, project);
  const rows = await KhataEntry.aggregate(pipeline).allowDiskUse(true);
  const hasMore = rows.length > limit;
  return { items: hasMore ? rows.slice(0, limit) : rows, nextCursor: hasMore ? String(skip + limit) : null };
}

export async function listEntries(shopId, q = {}) {
  const query = { shopId };
  if (q.customerKey) query.customerKey = String(q.customerKey);
  else if (q.customerPhone) query.customerKey = String(q.customerPhone).trim();
  if (q.type === "debit" || q.type === "credit") query.type = q.type;
  if (q.billNumber) query.billNumber = String(q.billNumber);
  const { start, end } = rangeBounds(q.from, q.to);
  if (start || end) {
    query.date = {};
    if (start) query.date.$gte = start;
    if (end) query.date.$lte = end;
  }
  const limit = parseLimit(q.limit, 50, parseBool(q.sync) ? 1000 : 200);
  applyDescCursor(query, "date", q.cursor);
  const rows = await KhataEntry.find(query).select(ENTRY_FIELDS).sort({ date: -1, _id: -1 }).limit(limit + 1).lean();
  return pageOf(rows, limit, "date", (r) => toDto(r));
}

/** Add (or idempotently upsert by clientId) a debit/credit entry. */
export async function addEntry(shopId, body) {
  const input = normalizeKhataInput(body);
  const doc = {
    customerName: input.customerName,
    customerPhone: input.customerPhone || "",
    customerKey: customerKeyOf(input.customerName, input.customerPhone),
    type: input.type,
    amount: round2(input.amount),
    billNumber: input.billNumber ?? null,
    note: input.note ?? null,
    date: input.date || new Date(),
  };

  if (input.clientId) {
    const saved = await KhataEntry.findOneAndUpdate(
      { shopId, clientId: input.clientId },
      { $set: doc },
      { upsert: true, returnDocument: "after", runValidators: true, projection: ENTRY_FIELDS }
    ).lean();
    return toDto(saved);
  }
  const created = await KhataEntry.create({ shopId, ...doc });
  const { createdAt, updatedAt, ...rest } = created.toObject();
  return toDto(rest);
}

export async function updateEntry(shopId, id, body) {
  const input = normalizeKhataInput(body, { partial: true });
  delete input.clientId;
  const filter = idOrClientFilter(shopId, id);
  const current = await KhataEntry.findOne(filter).select("customerName customerPhone").lean();
  if (!current) throw new AppError(404, "NOT_FOUND", "Khata entry not found");

  const set = { ...input };
  if (set.amount !== undefined) set.amount = round2(set.amount);
  if (set.customerName !== undefined || set.customerPhone !== undefined) {
    set.customerKey = customerKeyOf(set.customerName ?? current.customerName, set.customerPhone ?? current.customerPhone);
  }
  if (!Object.keys(set).length) throw new AppError(400, "VALIDATION_ERROR", "No fields to update");
  const saved = await KhataEntry.findOneAndUpdate({ _id: current._id, shopId }, { $set: set }, {
    returnDocument: "after",
    runValidators: true,
    projection: ENTRY_FIELDS,
  }).lean();
  return toDto(saved);
}

export async function deleteEntry(shopId, id) {
  const removed = await KhataEntry.findOneAndDelete(idOrClientFilter(shopId, id), { projection: { _id: 1, clientId: 1 } }).lean();
  if (!removed) throw new AppError(404, "NOT_FOUND", "Khata entry not found");
  await SyncTombstone.create({ shopId, entity: "khata", refId: String(removed._id), clientId: removed.clientId || null });
  return { id: String(removed._id) };
}
