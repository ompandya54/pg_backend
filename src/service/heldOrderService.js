import { HeldOrder, SyncTombstone } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { pick, t } from "../utils/validate.js";
import { parseBool, parseLimit, idOrClientFilter, applyDescCursor, pageOf, toDto } from "../utils/queryHelper.js";
import { estimateMobileBill } from "../utils/billMath.js";
import { sanitizeBill } from "../utils/mobileBill.js";

const LIST_FIELDS = "clientId tag note itemCount estimatedTotal createdAt";

const heldSchema = {
  clientId: t.str(64, { alias: ["id"] }),
  tag: t.str(60),
  note: t.str(300, { nullable: true }),
  bill: t.any({ required: true }),
  createdAt: t.date(),
};

export function normalizeHeldInput(body) {
  const input = pick(body, heldSchema);
  let raw = input.bill;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new AppError(400, "VALIDATION_ERROR", "Invalid bill: not valid JSON");
    }
  }
  const bill = sanitizeBill(raw, "bill");
  if (!bill || !bill.items.length) throw new AppError(400, "VALIDATION_ERROR", "Invalid bill: must contain items");
  const { itemCount, total } = estimateMobileBill(bill);
  return {
    clientId: input.clientId,
    doc: {
      tag: input.tag || "Order",
      note: input.note ?? null,
      bill,
      itemCount,
      estimatedTotal: total,
      createdAt: input.createdAt || new Date(),
    },
  };
}

export async function listHeldOrders(shopId, q = {}) {
  const includeBill = parseBool(q.includeBill);
  const limit = parseLimit(q.limit, 50, 200);
  const query = applyDescCursor({ shopId }, "createdAt", q.cursor);
  const rows = await HeldOrder.find(query)
    .select(includeBill ? `${LIST_FIELDS} bill` : LIST_FIELDS)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  return pageOf(rows, limit, "createdAt", (r) => toDto(r));
}

export async function getHeldOrder(shopId, id) {
  const row = await HeldOrder.findOne(idOrClientFilter(shopId, id)).select(`${LIST_FIELDS} bill`).lean();
  if (!row) throw new AppError(404, "NOT_FOUND", "Held order not found");
  return toDto(row);
}

/** Create, or idempotently upsert by clientId. Returns the lightweight view. */
export async function saveHeldOrder(shopId, body) {
  const { clientId, doc } = normalizeHeldInput(body);
  if (clientId) {
    const saved = await HeldOrder.findOneAndUpdate({ shopId, clientId }, { $set: doc }, {
      upsert: true,
      returnDocument: "after",
      projection: LIST_FIELDS,
    }).lean();
    return toDto(saved);
  }
  const created = await HeldOrder.create({ shopId, ...doc });
  const { bill, updatedAt, ...rest } = created.toObject();
  return toDto(rest);
}

export async function deleteHeldOrder(shopId, id) {
  const removed = await HeldOrder.findOneAndDelete(idOrClientFilter(shopId, id), { projection: { _id: 1, clientId: 1 } }).lean();
  if (!removed) throw new AppError(404, "NOT_FOUND", "Held order not found");
  await SyncTombstone.create({ shopId, entity: "heldOrder", refId: String(removed._id), clientId: removed.clientId || null });
  return { id: String(removed._id) };
}
