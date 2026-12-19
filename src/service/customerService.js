import { SaleRecord, KhataEntry } from "../models/index.js";
import { round2, rangeBounds } from "../utils/billMath.js";
import { parseLimit, parseBool, parseOffset, searchRegex } from "../utils/queryHelper.js";

/**
 * Customers derived from sales with ONE indexed $group aggregation (server-side,
 * paginated) + an optional lightweight khata balance merge for the returned page only.
 */
export async function listCustomers(shopId, q = {}) {
  const match = { shopId };
  const rx = searchRegex(q.search);
  if (rx) match.$or = [{ customerName: rx }, { customerPhone: rx }];
  if (!parseBool(q.includeWalkIn)) match.customerName = { $not: /^walk-in customer$/i };
  const { start, end } = rangeBounds(q.from, q.to);
  if (start || end) {
    match.date = {};
    if (start) match.date.$gte = start;
    if (end) match.date.$lte = end;
  }

  const limit = parseLimit(q.limit, 50, 200);
  const skip = parseOffset(q.cursor);
  const sortField = q.sort === "recent" ? { lastVisit: -1 } : q.sort === "visits" ? { visits: -1 } : { totalSpent: -1 };

  const rows = await SaleRecord.aggregate([
    { $match: match },
    { $sort: { date: -1 } },
    {
      $group: {
        _id: {
          $cond: [
            { $gt: [{ $strLenCP: { $ifNull: ["$customerPhone", ""] } }, 0] },
            "$customerPhone",
            { $toLower: { $trim: { input: { $ifNull: ["$customerName", ""] } } } },
          ],
        },
        name: { $first: "$customerName" },
        phone: { $first: "$customerPhone" },
        visits: { $sum: 1 },
        totalSpent: { $sum: "$grandTotal" },
        lastVisit: { $max: "$date" },
      },
    },
    { $sort: { ...sortField, _id: 1 } },
    { $skip: skip },
    { $limit: limit + 1 },
  ]).allowDiskUse(true);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const items = page.map((r) => ({
    key: r._id,
    name: r.name,
    phone: r.phone || "",
    visits: r.visits,
    totalSpent: round2(r.totalSpent),
    lastVisit: r.lastVisit,
  }));

  if (items.length && q.withKhata !== "false") {
    const balances = await KhataEntry.aggregate([
      { $match: { shopId, customerKey: { $in: items.map((i) => i.key) } } },
      {
        $group: {
          _id: "$customerKey",
          due: { $sum: { $cond: [{ $eq: ["$type", "debit"] }, "$amount", { $multiply: ["$amount", -1] }] } },
        },
      },
    ]);
    const byKey = new Map(balances.map((b) => [b._id, round2(b.due)]));
    for (const item of items) item.creditDue = byKey.get(item.key) || 0;
  }

  return { items, nextCursor: hasMore ? String(skip + limit) : null };
}
