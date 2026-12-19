import crypto from "crypto";
import { IncomingOrder, Product, ShopProfile } from "../models/index.js";
import config from "../config/index.js";
import { AppError } from "../utils/commonFun.js";
import { toDto } from "../utils/queryHelper.js";
import { createSale } from "./saleService.js";

const LIST_FIELDS = "-rawPayload -__v -shopId";

/** If URBANPIPER_WEBHOOK_SECRET is set, require it via `x-webhook-secret` header or `?secret=`. */
export function verifyWebhookSecret(provided) {
  const secret = config.urbanPiper.webhookSecret;
  if (!secret) return;
  const a = Buffer.from(String(provided || ""));
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AppError(401, "INVALID_WEBHOOK_SECRET", "Webhook secret is missing or invalid");
  }
}

/** Parses an UrbanPiper webhook and stores ONE pending IncomingOrder (idempotent via unique index). */
async function handleUrbanPiperWebhook(payload) {
  const details = payload?.order?.details || {};
  const storeRef = String(payload?.order?.store?.merchant_ref_id || payload?.order?.store?.id || payload?.store_id || "").trim();
  if (!storeRef) throw new AppError(400, "VALIDATION_ERROR", "Missing store reference");

  const rawChannel = String(details.channel || payload?.channel || "").toLowerCase();
  const channel = rawChannel.includes("zomato") ? "zomato" : "swiggy";

  const shop = await ShopProfile.findOne({
    $or: [{ urbanPiperLocationId: storeRef }, channel === "swiggy" ? { swiggyOutletId: storeRef } : { zomatoOutletId: storeRef }],
  })
    .select("shopId swiggyEnabled zomatoEnabled defaultPackagingCharge")
    .lean();
  if (!shop) throw new AppError(404, "SHOP_NOT_FOUND", `No shop matched for store ref "${storeRef}"`);
  if ((channel === "swiggy" && !shop.swiggyEnabled) || (channel === "zomato" && !shop.zomatoEnabled)) {
    throw new AppError(403, "CHANNEL_DISABLED", `${channel.toUpperCase()} integration is disabled for this shop`);
  }

  const externalOrderId = String(details.ext_platforms?.[0]?.id || details.id || `UP-${Date.now()}`).slice(0, 64);
  const rawItems = Array.isArray(payload?.order?.items) ? payload.order.items.slice(0, 200) : [];

  // ONE query to match items by SKU or (case-insensitive) name.
  const skus = rawItems.map((it) => it.merchant_id).filter(Boolean).map(String);
  const titles = rawItems.map((it) => String(it.title || "").trim()).filter(Boolean);
  const matches = rawItems.length
    ? await Product.find({ shopId: shop.shopId, isActive: true, $or: [{ sku: { $in: skus } }, { name: { $in: titles } }] })
        .collation({ locale: "en", strength: 2 })
        .select("_id name sku")
        .lean()
    : [];

  const items = rawItems.map((it) => {
    const title = String(it.title || "Item").trim().slice(0, 160);
    const matched = matches.find((p) => (it.merchant_id && p.sku === String(it.merchant_id)) || p.name.toLowerCase() === title.toLowerCase());
    return {
      productId: matched ? String(matched._id) : null,
      variantId: null,
      name: title,
      variantName: it.options_to_add?.[0]?.title || null,
      quantity: Math.max(1, Number(it.quantity) || 1),
      unitPrice: Math.max(0, Number(it.price) || 0),
    };
  });

  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const packagingCharge = Number(details.total_charges) || shop.defaultPackagingCharge || 0;
  const taxAmount = Number(details.total_taxes) || 0;
  const totalAmount = Number(details.order_total) || subtotal + packagingCharge + taxAmount;

  await IncomingOrder.updateOne(
    { shopId: shop.shopId, channel, externalOrderId },
    {
      $setOnInsert: {
        shopId: shop.shopId,
        channel,
        externalOrderId,
        customerName: String(payload?.customer?.name || `${channel.toUpperCase()} Customer`).slice(0, 100),
        customerPhone: String(payload?.customer?.phone || "").slice(0, 20),
        items,
        subtotal,
        packagingCharge,
        taxAmount,
        totalAmount,
        status: "pending",
        rawPayload: payload,
      },
    },
    { upsert: true }
  );
  const order = await IncomingOrder.findOne({ shopId: shop.shopId, channel, externalOrderId }).select("_id status externalOrderId channel").lean();
  return toDto(order);
}

/** Pending queue — never returns rawPayload. */
async function listPendingOrders(shopId, q = {}) {
  const limit = Math.min(Number.parseInt(q.limit, 10) || 50, 100);
  const status = ["pending", "accepted", "rejected"].includes(q.status) ? q.status : "pending";
  const rows = await IncomingOrder.find({ shopId, status }).select(LIST_FIELDS).sort({ createdAt: -1 }).limit(limit).lean();
  return rows.map((r) => toDto(r));
}

/** Atomic pending → accepted transition first, so a double-click can never bill twice. */
async function acceptOrder(shopId, orderId) {
  const order = await IncomingOrder.findOneAndUpdate(
    { _id: orderId, shopId, status: "pending" },
    { $set: { status: "accepted" } },
    { returnDocument: "after", projection: LIST_FIELDS }
  ).lean();
  if (!order) {
    const existing = await IncomingOrder.findOne({ _id: orderId, shopId }).select("status").lean();
    if (!existing) throw new AppError(404, "NOT_FOUND", "Incoming order not found");
    throw new AppError(409, "ALREADY_PROCESSED", `Order already ${existing.status}`);
  }

  let sale;
  try {
    sale = await createSale(
      shopId,
      {
        clientId: `agg_${order._id}`,
        items: order.items.length ? order.items : [{ name: "Online order", quantity: 1, unitPrice: order.totalAmount || 0 }],
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        paymentMode: "UPI / QR",
        orderChannel: order.channel,
        externalOrderId: order.externalOrderId,
        packagingCharge: order.packagingCharge || 0,
      },
      { allowOversell: true }
    );
  } catch (err) {
    await IncomingOrder.updateOne({ _id: order._id, shopId }, { $set: { status: "pending" } });
    throw err;
  }

  await IncomingOrder.updateOne({ _id: order._id, shopId }, { $set: { saleId: sale.id } });
  return { order: { ...toDto(order), saleId: sale.id }, sale };
}

async function rejectOrder(shopId, orderId) {
  const order = await IncomingOrder.findOneAndUpdate(
    { _id: orderId, shopId, status: "pending" },
    { $set: { status: "rejected" } },
    { returnDocument: "after", projection: LIST_FIELDS }
  ).lean();
  if (!order) throw new AppError(404, "NOT_FOUND", "Pending order not found");
  return toDto(order);
}

async function simulateOrder(shopId, channel = "swiggy") {
  const chosenChannel = channel === "zomato" ? "zomato" : "swiggy";
  const [shop, products] = await Promise.all([
    ShopProfile.findOne({ shopId }).select("defaultPackagingCharge").lean(),
    Product.find({ shopId, isActive: true }).select("_id name price").limit(2).lean(),
  ]);

  const items = products.length
    ? products.map((p) => ({ productId: String(p._id), variantId: null, name: p.name, variantName: null, quantity: 1, unitPrice: p.price }))
    : [{ productId: null, variantId: null, name: "Masala Chai", variantName: null, quantity: 2, unitPrice: 30 }];

  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const packagingCharge = shop?.defaultPackagingCharge || 20;
  const created = await IncomingOrder.create({
    shopId,
    channel: chosenChannel,
    externalOrderId: `${chosenChannel === "swiggy" ? "SWG" : "ZMT"}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    customerName: chosenChannel === "swiggy" ? "Aarav (Swiggy)" : "Priya (Zomato)",
    customerPhone: "+91 98765 00000",
    items,
    subtotal,
    packagingCharge,
    taxAmount: 0,
    totalAmount: subtotal + packagingCharge,
    status: "pending",
  });
  const { rawPayload, ...rest } = created.toObject();
  return toDto(rest);
}

export { handleUrbanPiperWebhook, listPendingOrders, acceptOrder, rejectOrder, simulateOrder };
