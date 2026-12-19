import { AppControlConfig } from "../models/index.js";
import { APP_CONTROL_KEY } from "../models/AppControlConfig.js";
import { pick, t } from "../utils/validate.js";

const TTL_MS = 60 * 1000;
let cache = null;
let cachedAt = 0;

function publicView(doc) {
  const { _id, __v, key, createdAt, ...rest } = doc;
  return rest;
}

/** Public, non-secret app control config (cached in memory for 60s). */
export async function getAppControl() {
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  const doc = await AppControlConfig.findOneAndUpdate(
    { key: APP_CONTROL_KEY },
    { $setOnInsert: { key: APP_CONTROL_KEY } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  ).lean();
  cache = publicView(doc);
  cachedAt = Date.now();
  return cache;
}

export function bustAppControlCache() {
  cache = null;
  cachedAt = 0;
}

const price = () => t.num({ min: 0, max: 10_000_000 });
const version = () => t.str(20, { pattern: /^\d+\.\d+\.\d+(\+\d+)?$/ });

const updateSchema = {
  min_app_version: version(),
  latest_app_version: version(),
  is_maintenance_mode: t.bool(),
  maintenance_message: t.str(500),
  is_announcement_active: t.bool(),
  announcement_title: t.str(120),
  announcement_message: t.str(1000),
  support_phone_number: t.str(20),
  admin_upi_id: t.str(100),
  paypal_me_handle: t.str(60),
  monthly_price: price(),
  monthly_original_price: price(),
  yearly_price: price(),
  yearly_original_price: price(),
  lifetime_price: price(),
  lifetime_original_price: price(),
  printer_price: price(),
  monthly_price_usd: price(),
  monthly_original_price_usd: price(),
  yearly_price_usd: price(),
  yearly_original_price_usd: price(),
  lifetime_price_usd: price(),
  lifetime_original_price_usd: price(),
  default_trial_days: t.int({ min: 0, max: 365 }),
};

/** Admin: whitelist update of the singleton + immediate cache bust. */
export async function updateAppControl(body) {
  const update = pick(body, updateSchema, { partial: true });
  const doc = await AppControlConfig.findOneAndUpdate(
    { key: APP_CONTROL_KEY },
    { $set: update, $setOnInsert: { key: APP_CONTROL_KEY } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true, runValidators: true }
  ).lean();
  bustAppControlCache();
  return publicView(doc);
}
