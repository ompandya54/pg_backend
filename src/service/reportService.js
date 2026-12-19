import { SaleRecord, Product } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { round2, rangeBounds, ymd, IST_OFFSET_MIN } from "../utils/billMath.js";
import { parseLimit } from "../utils/queryHelper.js";

const TZ = "+05:30";

/** Defaults to "today" (IST) when from/to are omitted. */
function dateMatch(shopId, q) {
  const today = ymd(new Date(), IST_OFFSET_MIN);
  const { start, end } = rangeBounds(q.from || today, q.to || q.from || today);
  if (!start || !end) throw new AppError(400, "VALIDATION_ERROR", "from/to must be YYYY-MM-DD or ISO dates");
  if (end < start) throw new AppError(400, "VALIDATION_ERROR", "to must be after from");
  return { match: { shopId, date: { $gte: start, $lte: end } }, start, end };
}

/** ONE $facet aggregation: revenue, bills, avg bill, tax, discount, payment breakdown, estimated profit. */
export async function overview(shopId, q = {}) {
  const { match, start, end } = dateMatch(shopId, q);
  const [res] = await SaleRecord.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              revenue: { $sum: "$grandTotal" },
              bills: { $sum: 1 },
              taxTotal: { $sum: "$taxAmount" },
              discountTotal: { $sum: "$discountAmount" },
              packagingTotal: { $sum: "$packagingCharge" },
              creditDue: { $sum: { $ifNull: ["$khataDueAmount", 0] } },
              itemsSold: { $sum: "$itemCount" },
              netSales: {
                $sum: {
                  $subtract: [{ $subtract: ["$subtotal", "$discountAmount"] }, { $cond: ["$taxInclusive", "$taxAmount", 0] }],
                },
              },
            },
          },
        ],
        payments: [
          {
            $project: {
              parts: {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ["$splitPayments", []] } }, 0] },
                  "$splitPayments",
                  [{ mode: "$paymentMode", amount: "$grandTotal" }],
                ],
              },
            },
          },
          { $unwind: "$parts" },
          { $group: { _id: "$parts.mode", amount: { $sum: "$parts.amount" }, count: { $sum: 1 } } },
          { $sort: { amount: -1 } },
        ],
        cost: [
          { $project: { items: 1 } },
          { $unwind: "$items" },
          {
            $group: {
              _id: null,
              cost: { $sum: { $multiply: ["$items.quantity", { $ifNull: ["$items.costPrice", 0] }] } },
              uncostedLines: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$items.costPrice", null] }, null] }, 1, 0] } },
            },
          },
        ],
      },
    },
  ]);

  const tot = res.totals[0] || {};
  const cost = res.cost[0] || {};
  const revenue = round2(tot.revenue || 0);
  const bills = tot.bills || 0;
  return {
    from: start,
    to: end,
    revenue,
    bills,
    avgBill: bills ? round2(revenue / bills) : 0,
    itemsSold: tot.itemsSold || 0,
    taxTotal: round2(tot.taxTotal || 0),
    discountTotal: round2(tot.discountTotal || 0),
    packagingTotal: round2(tot.packagingTotal || 0),
    creditDue: round2(tot.creditDue || 0),
    netSales: round2(tot.netSales || 0),
    costTotal: round2(cost.cost || 0),
    estimatedProfit: round2((tot.netSales || 0) - (cost.cost || 0)),
    uncostedLines: cost.uncostedLines || 0,
    paymentBreakdown: res.payments.map((p) => ({ mode: p._id, amount: round2(p.amount), count: p.count })),
  };
}

const BUCKETS = { day: "%Y-%m-%d", week: "%G-W%V", month: "%Y-%m" };

export async function trend(shopId, q = {}) {
  const bucket = BUCKETS[q.bucket] ? q.bucket : "day";
  const { match, start, end } = dateMatch(shopId, q);
  if (bucket === "day" && end - start > 400 * 86400000) {
    throw new AppError(400, "RANGE_TOO_LARGE", "Use bucket=week or month for ranges over 400 days");
  }
  const rows = await SaleRecord.aggregate([
    { $match: match },
    {
      $group: {
        _id: { $dateToString: { format: BUCKETS[bucket], date: "$date", timezone: TZ } },
        revenue: { $sum: "$grandTotal" },
        bills: { $sum: 1 },
        tax: { $sum: "$taxAmount" },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return { bucket, points: rows.map((r) => ({ bucket: r._id, revenue: round2(r.revenue), bills: r.bills, tax: round2(r.tax) })) };
}

export async function topItems(shopId, q = {}) {
  const { match } = dateMatch(shopId, q);
  const limit = parseLimit(q.limit, 10, 50);
  const rows = await SaleRecord.aggregate([
    { $match: match },
    { $project: { items: 1 } },
    { $unwind: "$items" },
    {
      $group: {
        _id: { name: "$items.name", variant: { $ifNull: ["$items.variantName", ""] } },
        quantity: { $sum: "$items.quantity" },
        revenue: { $sum: "$items.lineTotal" },
        category: { $first: "$items.category" },
      },
    },
    { $sort: { quantity: -1, revenue: -1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => ({
    name: r._id.name,
    variantName: r._id.variant || null,
    category: r.category || "",
    quantity: r.quantity,
    revenue: round2(r.revenue),
  }));
}

/** Indexed on { shopId, trackInventory, stockQty }. */
export async function lowStock(shopId, q = {}) {
  const limit = parseLimit(q.limit, 50, 200);
  const rows = await Product.find({
    shopId,
    trackInventory: true,
    stockQty: { $ne: null },
    isActive: true,
    $expr: { $lte: ["$stockQty", "$lowStockThreshold"] },
  })
    .select("name sku category unit stockQty lowStockThreshold")
    .sort({ stockQty: 1 })
    .limit(limit)
    .lean();
  return rows.map(({ _id, ...r }) => ({ id: String(_id), ...r }));
}
