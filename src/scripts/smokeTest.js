/**
 * End-to-end smoke tests against an in-memory MongoDB (mongodb-memory-server).
 * Never touches DATABASE_URI. Run: `npm run test:smoke`
 */
import os from "os";
import path from "path";
import fs from "fs/promises";
import zlib from "zlib";
import assert from "assert/strict";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "printigo-smoke-"));
Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_REQUESTS: "false",
  RATE_LIMIT_ENABLED: "false",
  LICENSE_ENFORCEMENT: "true",
  BACKUP_DIR: path.join(tmp, "backups"),
  ZEPTO_API_KEY: "",
  GOOGLE_CLIENT_ID: "",
  // Never touch a real Cloudinary account from tests (dotenv does not override these).
  CLOUDINARY_URL: "",
  CLOUDINARY_CLOUD_NAME: "",
  CLOUDINARY_API_KEY: "",
  CLOUDINARY_API_SECRET: "",
  JWT_SECRET: "smoke_test_secret_that_is_long_enough_123",
});

const { MongoMemoryServer } = await import("mongodb-memory-server");
const mongod = await MongoMemoryServer.create();
const mongoose = (await import("mongoose")).default;
const models = await import("../models/index.js");
const { connectDB, User, UserLicense, TrialClaim, Product, KhataEntry, BackupSnapshot, HeldOrder, IncomingOrder, SaleRecord } = models;
const { createApp } = await import("../app.js");
const { hashPassword } = await import("../utils/passwordCheck.js");
const { signToken } = await import("../utils/encrypt.js");
const { dateKeyDDMM } = await import("../utils/billMath.js");

await connectDB(mongod.getUri("printigo_smoke"));
await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
const server = createApp().listen(0);
const BASE = `http://127.0.0.1:${server.address().port}/api/v1`;

/* ------------------------------ helpers ------------------------------ */

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✖ ${name}\n      ${err.message.split("\n").join("\n      ")}`);
  }
}
const section = (title) => console.log(`\n${title}`);

async function api(method, url, { token, body, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: data, headers: res.headers };
}
const ok = (r, status = 200) => {
  assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`);
  if (r.body && typeof r.body === "object" && !Buffer.isBuffer(r.body)) assert.equal(r.body.success, true);
  return r.body.data;
};
const fail = (r, status, code) => {
  assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`);
  assert.equal(r.body.success, false);
  if (code) assert.equal(r.body.code, code);
  return r.body;
};
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg || "value"}: expected ${b}, got ${a}`);
const noKeys = (obj, keys, where) => {
  for (const k of keys) assert.ok(!(k in obj), `${where}: must not contain "${k}"`);
};
const otpOf = async (email, field = "otpCode") => (await User.findOne({ email }).select(`+${field}`).lean())[field];

async function registerVerified(email, name = "Owner") {
  ok(await api("POST", "/auth/register", { body: { name, email, password: "secret123", shopName: `${name} Shop` } }), 201);
  const data = ok(await api("POST", "/auth/verify-otp", { body: { email, otp: await otpOf(email) } }));
  return data.token;
}

const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/* ------------------------------- tests ------------------------------- */

let owner;
let admin;

section("Health & config");
await test("health check", async () => {
  const d = ok(await api("GET", "/health"));
  assert.equal(d.db, "up");
});
await test("public app-control config has mobile defaults (INR + USD)", async () => {
  const d = ok(await api("GET", "/config/app-control"));
  assert.equal(d.monthly_price, 149);
  assert.equal(d.lifetime_original_price_usd, 799);
  assert.equal(d.admin_upi_id, "growoora@postbank");
  assert.equal(d.default_trial_days, 7);
  noKeys(d, ["_id", "key", "__v"], "app-control");
});
await test("CORS: desktop (Tauri) origins and x-platform allowed, unknown origins refused", async () => {
  for (const origin of ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]) {
    const res = await fetch(BASE + "/health", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,x-device-time,x-platform" },
    });
    assert.equal(res.status, 204, origin);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.match(res.headers.get("access-control-allow-headers"), /x-platform/);
  }
  const bad = await fetch(BASE + "/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).code, "CORS_FORBIDDEN");
});
await test("unknown route → 404 envelope", async () => fail(await api("GET", "/nope"), 404, "NOT_FOUND"));

section("Auth");
await test("register validates input", async () => {
  fail(await api("POST", "/auth/register", { body: { name: "X", email: "bad", password: "secret123" } }), 400, "VALIDATION_ERROR");
  fail(await api("POST", "/auth/register", { body: { name: "X", email: "a@b.co", password: "123" } }), 400, "VALIDATION_ERROR");
});
await test("register → login requires OTP → wrong OTP rejected → verify", async () => {
  ok(await api("POST", "/auth/register", { body: { name: "Asha", email: "Owner@Test.com", password: "secret123", shopName: "Asha Cafe" } }), 201);
  fail(await api("POST", "/auth/register", { body: { name: "Asha", email: "owner@test.com", password: "secret123" } }), 409);
  const login = ok(await api("POST", "/auth/login", { body: { email: "owner@test.com", password: "secret123" } }));
  assert.equal(login.requiresVerification, true);
  fail(await api("POST", "/auth/verify-otp", { body: { email: "owner@test.com", otp: "000000" } }), 400, "INVALID_OTP");
  const v = ok(await api("POST", "/auth/verify-otp", { body: { email: "owner@test.com", otp: await otpOf("owner@test.com") } }));
  assert.ok(v.token);
  owner = v.token;
});
await test("GET /auth/me is minimal", async () => {
  const me = ok(await api("GET", "/auth/me", { token: owner }));
  assert.deepEqual(Object.keys(me).sort(), ["avatar", "email", "id", "isVerified", "name", "role"]);
});
await test("resend-otp on verified account → 400", async () => fail(await api("POST", "/auth/resend-otp", { body: { email: "owner@test.com" } }), 400, "ALREADY_VERIFIED"));
await test("forgot/reset password via OTP revokes old tokens", async () => {
  const unknown = ok(await api("POST", "/auth/forgot-password", { body: { email: "nobody@test.com" } }));
  assert.equal(unknown.email, "nobody@test.com"); // no enumeration
  ok(await api("POST", "/auth/forgot-password", { body: { email: "owner@test.com" } }));
  fail(await api("POST", "/auth/reset-password", { body: { email: "owner@test.com", otp: "111111", newPassword: "newpass123" } }), 400, "INVALID_OTP");
  const otp = await otpOf("owner@test.com", "resetOtpCode");
  ok(await api("POST", "/auth/reset-password", { body: { email: "owner@test.com", otp, newPassword: "newpass123" } }));
  fail(await api("GET", "/auth/me", { token: owner }), 401, "TOKEN_REVOKED");
  fail(await api("POST", "/auth/login", { body: { email: "owner@test.com", password: "secret123" } }), 401);
  owner = ok(await api("POST", "/auth/login", { body: { email: "owner@test.com", password: "newpass123" } })).token;
});
await test("change-password returns a fresh token", async () => {
  fail(await api("POST", "/auth/change-password", { token: owner, body: { currentPassword: "wrong", newPassword: "another123" } }), 401);
  const d = ok(await api("POST", "/auth/change-password", { token: owner, body: { currentPassword: "newpass123", newPassword: "another123" } }));
  fail(await api("GET", "/auth/me", { token: owner }), 401);
  owner = d.token;
  ok(await api("GET", "/auth/me", { token: owner }));
});
await test("google route validates input / config", async () => {
  fail(await api("POST", "/auth/google", { body: {} }), 400, "VALIDATION_ERROR");
  fail(await api("POST", "/auth/google", { body: { credential: "x.y.z" } }), 500, "GOOGLE_NOT_CONFIGURED");
});
await test("missing / bad token → 401", async () => {
  fail(await api("GET", "/auth/me"), 401);
  fail(await api("GET", "/products", { token: "garbage" }), 401);
});

section("License");
await test("GET /license/me → 7-day trial, serverTime, no audit_log", async () => {
  const lic = ok(await api("GET", "/license/me", { token: owner }));
  assert.equal(lic.plan_type, "trial");
  assert.equal(lic.trial_days, 7);
  assert.ok(lic.serverTime);
  noKeys(lic, ["audit_log", "deletion_reason", "_id", "__v"], "license/me");
});
await test("ping: server time + write-once country_code", async () => {
  const p = ok(await api("POST", "/license/ping", { token: owner, body: { app_version: "1.0.4+10", country_code: "in" } }));
  assert.deepEqual(Object.keys(p).sort(), ["is_active", "plan_type", "serverTime", "subscription_expires_at"]);
  ok(await api("POST", "/license/ping", { token: owner, body: { country_code: "US" } }));
  const lic = ok(await api("GET", "/license/me", { token: owner }));
  assert.equal(lic.country_code, "IN");
  assert.equal(lic.app_version, "1.0.4+10");
});
await test("profile update ignores protected fields; audit_log is append-only", async () => {
  const lic = ok(
    await api("PUT", "/license/profile", {
      token: owner,
      body: { owner_name: "Asha K", shop_name: "Asha Cafe", plan_type: "lifetime", audit_log: [], country_code: "US" },
    })
  );
  assert.equal(lic.owner_name, "Asha K");
  assert.equal(lic.plan_type, "trial");
  assert.equal(lic.country_code, "IN");
  ok(await api("POST", "/license/deletion-request", { token: owner, body: { reason: "testing" } }));
  const after = ok(await api("POST", "/license/deletion-cancel", { token: owner }));
  assert.equal(after.deletion_scheduled_for, null);
  const doc = await UserLicense.findOne({ email: "owner@test.com" }).select("+audit_log").lean();
  assert.equal(doc.audit_log.length, 2);
});
await test("x-device-time far in the past → 409 CLOCK_TAMPERED", async () => {
  fail(await api("GET", "/products", { token: owner, headers: { "x-device-time": "2020-01-01T00:00:00Z" } }), 409, "CLOCK_TAMPERED");
  ok(await api("GET", "/products", { token: owner, headers: { "x-device-time": new Date().toISOString() } }));
});

section("Admin & payments");
await User.create({ name: "Admin", email: "admin@test.com", passwordHash: await hashPassword("admin1234"), role: "admin", isVerified: true });
admin = ok(await api("POST", "/auth/login", { body: { email: "admin@test.com", password: "admin1234" } })).token;
let paymentId;

await test("admin routes reject merchants", async () => fail(await api("GET", "/admin/stats", { token: owner }), 403, "FORBIDDEN"));
await test("payment request: invalid ref → 400, created → pending, duplicate key → 409", async () => {
  const base = { plan_type: "monthly", plan_title: "Monthly Pass", currency: "INR", amount: 149, payment_method: "upi" };
  fail(await api("POST", "/payments/requests", { token: owner, body: { ...base, txn_reference: "12-3" } }), 400, "INVALID_TXN_REF");
  const created = ok(await api("POST", "/payments/requests", { token: owner, body: { ...base, txn_reference: "upi ref 4455667788", status: "approved" } }), 201);
  assert.equal(created.status, "pending");
  paymentId = created.id;
  fail(await api("POST", "/payments/requests", { token: owner, body: { ...base, txn_reference: "UPIREF-4455667788" } }), 409, "DUPLICATE_TXN_REF");
  const latest = ok(await api("GET", "/payments/requests/latest", { token: owner }));
  assert.equal(latest.id, paymentId);
  const mine = ok(await api("GET", "/payments/requests/me", { token: owner }));
  assert.equal(mine.items.length, 1);
});
await test("admin approve extends exactly +30d and is idempotent", async () => {
  const before = await UserLicense.findOne({ email: "owner@test.com" }).lean();
  const r1 = ok(await api("POST", `/admin/payments/${paymentId}/approve`, { token: admin }));
  assert.equal(r1.alreadyProcessed, false);
  assert.equal(r1.license.plan_type, "monthly");
  const expected = Math.max(Date.now(), new Date(before.subscription_expires_at).getTime()) + 30 * 86400000;
  assert.ok(Math.abs(new Date(r1.license.subscription_expires_at).getTime() - expected) < 60000, "expiry should be +30d");
  const r2 = ok(await api("POST", `/admin/payments/${paymentId}/approve`, { token: admin }));
  assert.equal(r2.alreadyProcessed, true);
  assert.equal(new Date(r2.license.subscription_expires_at).getTime(), new Date(r1.license.subscription_expires_at).getTime());
  fail(await api("POST", `/admin/payments/${paymentId}/reject`, { token: admin, body: { reason: "x" } }), 409, "ALREADY_PROCESSED");
});
await test("admin stats / users list (no audit_log) / user detail (has audit_log)", async () => {
  const s = ok(await api("GET", "/admin/stats", { token: admin }));
  assert.ok(s.totalUsers >= 1 && s.activePaid >= 1);
  const list = ok(await api("GET", "/admin/users?search=owner", { token: admin }));
  assert.equal(list.items.length, 1);
  noKeys(list.items[0], ["audit_log", "deletion_reason"], "admin users list");
  const detail = ok(await api("GET", `/admin/users/${list.items[0].userId}`, { token: admin }));
  assert.ok(Array.isArray(detail.license.audit_log) && detail.license.audit_log.length >= 3);
});
await test("admin license patch (suspend → 403 on POS, unsuspend)", async () => {
  const { userId } = ok(await api("GET", "/admin/users?search=owner", { token: admin })).items[0];
  ok(await api("PATCH", `/admin/users/${userId}/license`, { token: admin, body: { is_active: false, personal_notice: "Hi" } }));
  fail(await api("GET", "/products", { token: owner }), 403, "ACCOUNT_SUSPENDED");
  ok(await api("PATCH", `/admin/users/${userId}/license`, { token: admin, body: { is_active: true } }));
  ok(await api("GET", "/products", { token: owner }));
});
await test("admin app-control update busts the 60s cache", async () => {
  ok(await api("PUT", "/admin/config/app-control", { token: admin, body: { monthly_price: 199, junk: 1 } }));
  assert.equal(ok(await api("GET", "/config/app-control")).monthly_price, 199);
  fail(await api("PUT", "/admin/config/app-control", { token: admin, body: { min_app_version: "abc" } }), 400);
  ok(await api("PUT", "/admin/config/app-control", { token: admin, body: { monthly_price: 149 } }));
});
await test("TrialClaim survives purge → re-registration gets no trial", async () => {
  const t1 = await registerVerified("abuser@test.com", "Abuser");
  const lic1 = ok(await api("GET", "/license/me", { token: t1 }));
  assert.equal(lic1.trial_days, 7);
  const uid = lic1.uid;
  ok(await api("POST", "/license/deletion-request", { token: t1, body: {} }));
  const dels = ok(await api("GET", "/admin/deletions", { token: admin }));
  assert.ok(dels.some((d) => d.userId === uid));
  const purge = ok(await api("POST", `/admin/users/${uid}/purge`, { token: admin }));
  assert.equal(purge.trialClaimKept, true);
  assert.equal(await TrialClaim.countDocuments({ userId: uid }), 1);
  const t2 = await registerVerified("abuser@test.com", "Abuser");
  const lic2 = ok(await api("GET", "/license/me", { token: t2 }));
  assert.equal(lic2.trial_days, 0);
  fail(await api("GET", "/products", { token: t2 }), 402, "LICENSE_EXPIRED");
  ok(await api("GET", "/license/me", { token: t2 })); // license routes never gated
});

await test("self-service account deletion (re-auth required, data wiped, trial kept)", async () => {
  const tok = await registerVerified("selfdel@test.com", "Selfdel");
  ok(await api("POST", "/products/upsert", { token: tok, body: { name: "Temp", price: 10 } }), 201);
  ok(await api("POST", "/sales", { token: tok, body: { items: [{ name: "Temp", quantity: 1, unitPrice: 10 }] } }), 201);
  const uid = ok(await api("GET", "/license/me", { token: tok })).uid;

  const noAuth = fail(await api("DELETE", "/auth/account", { token: tok, body: {} }), 400, "REAUTH_REQUIRED");
  assert.equal(noAuth.details.method, "password");
  fail(await api("DELETE", "/auth/account", { token: tok, body: { password: "wrong-pass" } }), 401, "INVALID_CREDENTIALS");
  fail(await api("DELETE", "/auth/account", { token: tok, body: { credential: "x.y.z" } }), 500, "GOOGLE_NOT_CONFIGURED");
  fail(await api("DELETE", "/auth/account", { body: { password: "secret123" } }), 401);

  const r = ok(await api("POST", "/auth/account/delete", { token: tok, body: { password: "secret123" } }));
  assert.equal(r.deleted, true);
  assert.equal(r.removed.products, 1);
  assert.equal(r.removed.sales, 1);
  assert.equal(r.trialClaimKept, true);
  assert.equal(await User.countDocuments({ _id: uid }), 0);
  assert.equal(await UserLicense.countDocuments({ userId: uid }), 0);
  assert.equal(await Product.countDocuments({ shopId: uid }), 0);
  assert.equal(await TrialClaim.countDocuments({ userId: uid }), 1);
  fail(await api("GET", "/auth/me", { token: tok }), 401);

  const again = await registerVerified("selfdel@test.com", "Selfdel");
  assert.equal(ok(await api("GET", "/license/me", { token: again })).trial_days, 0, "no second free trial");
});
await test("account deletion: Google-only account asks for Google re-auth; admins refused", async () => {
  const g = await User.create({ name: "G", email: "guser@test.com", googleId: "g-123", authProvider: "google", isVerified: true });
  const gTok = signToken({ userId: String(g._id), email: g.email, iatMs: Date.now() });
  const r = fail(await api("DELETE", "/auth/account", { token: gTok, body: {} }), 400, "REAUTH_REQUIRED");
  assert.equal(r.details.method, "google");
  fail(await api("DELETE", "/auth/account", { token: gTok, body: { password: "anything" } }), 401, "INVALID_CREDENTIALS");
  fail(await api("DELETE", "/auth/account", { token: admin, body: { password: "admin1234" } }), 403, "FORBIDDEN");
  assert.equal(await User.countDocuments({ email: "admin@test.com" }), 1);
});

section("Shop profile");
await test("PUT /shop/profile accepts snake_case aliases, validates decimal taxRate", async () => {
  fail(await api("PUT", "/shop/profile", { token: owner, body: { taxRate: 5 } }), 400, "VALIDATION_ERROR");
  const p = ok(
    await api("PUT", "/shop/profile", {
      token: owner,
      body: { taxRate: 0.1, tax_inclusive: false, taxId: "24AAAAA0000A1Z5", paperWidth: "80mm", showUpiQrCode: 0, receipt_template: "cafe", logoBase64: PNG_1PX, unknownKey: 1 },
    })
  );
  assert.equal(p.taxRate, 0.1);
  assert.equal(p.taxInclusive, false);
  assert.equal(p.gstNumber, "24AAAAA0000A1Z5");
  assert.equal(p.paperSize, "80mm");
  assert.equal(p.showUpiQrCode, false);
  noKeys(p, ["logoBase64", "unknownKey", "shopId", "__v", "lastBillSequence"], "profile PUT");
  const full = ok(await api("GET", "/shop/profile", { token: owner }));
  assert.equal(full.logoBase64, PNG_1PX);
  noKeys(ok(await api("GET", "/shop/profile?omitLogo=true", { token: owner })), ["logoBase64"], "profile omitLogo");
  fail(await api("PUT", "/shop/profile", { token: owner, body: { logoBase64: "aGVsbG8gd29ybGQgdGhpcyBpcyBub3QgYW4gaW1hZ2U=" } }), 400, "INVALID_IMAGE");
});

section("Categories & products");
let chai;
let coffee;
let lowZero;
await test("product upsert (percent taxRate, variants, lowStockThreshold 0 kept)", async () => {
  chai = ok(await api("POST", "/products/upsert", { token: owner, body: { clientId: "prod_chai", name: "Chai", price: 100, taxRate: 5, category: "Beverages", stockQty: 10, barcode: "111", imageBase64: PNG_1PX } }), 201);
  assert.equal(chai.taxRate, 5);
  assert.equal(chai.trackInventory, true);
  assert.equal(chai.hasImage, true);
  noKeys(chai, ["imageBase64"], "upsert response");
  coffee = ok(
    await api("POST", "/products/upsert", {
      token: owner,
      body: { id: "prod_coffee", name: "Coffee", price: 80, category: "Beverages", stockQuantity: 5, variants: [{ id: "v_small", name: "Small", price: 80, barcode: "222" }] },
    }),
    201
  );
  assert.equal(coffee.clientId, "prod_coffee");
  lowZero = ok(await api("POST", "/products/upsert", { token: owner, body: { name: "Zero", price: 1, lowStockThreshold: 0 } }), 201);
  assert.equal(lowZero.lowStockThreshold, 0);
  assert.equal(lowZero.trackInventory, false);
  const again = ok(await api("POST", "/products/upsert", { token: owner, body: { clientId: "prod_chai", price: 110 } }));
  assert.equal(again.created, false);
  assert.equal(again.price, 110);
  assert.equal(again.hasImage, true, "image must survive a partial update");
  ok(await api("POST", "/products/upsert", { token: owner, body: { clientId: "prod_chai", price: 100 } }));
  fail(await api("POST", "/products/upsert", { token: owner, body: { name: "Bad", price: 1, taxRate: 500 } }), 400);
  fail(await api("POST", "/products/upsert", { token: owner, body: { name: "Bad", price: -1 } }), 400);
});
await test("GET /products omits imageBase64 unless includeImages=true; paginates", async () => {
  const list = ok(await api("GET", "/products?limit=2", { token: owner }));
  assert.equal(list.items.length, 2);
  assert.ok(list.nextCursor);
  for (const p of list.items) noKeys(p, ["imageBase64", "shopId", "__v"], "product list");
  const page2 = ok(await api("GET", `/products?limit=2&cursor=${encodeURIComponent(list.nextCursor)}`, { token: owner }));
  assert.equal(page2.items.length, 1);
  const withImg = ok(await api("GET", "/products?includeImages=true&search=chai", { token: owner }));
  assert.equal(withImg.items[0].imageBase64, PNG_1PX);
  const counted = ok(await api("GET", "/products?withCount=true", { token: owner }));
  assert.equal(counted.total, 3);
});
await test("lookup by barcode / variant barcode / clientId", async () => {
  const a = ok(await api("GET", "/products/lookup?code=111", { token: owner }));
  assert.equal(a.product.id, chai.id);
  assert.equal(a.variantId, null);
  const b = ok(await api("GET", "/products/lookup?code=222", { token: owner }));
  assert.equal(b.product.id, coffee.id);
  assert.equal(b.variantId, coffee.variants[0].id);
  assert.equal(ok(await api("GET", "/products/lookup?code=prod_coffee", { token: owner })).product.id, coffee.id);
  assert.equal(ok(await api("GET", "/products/lookup?code=nothing", { token: owner })), null);
});
await test("batch-upsert returns counts only", async () => {
  const r = ok(
    await api("POST", "/products/batch-upsert", {
      token: owner,
      body: { products: [{ clientId: "prod_b1", name: "Biscuit", price: 10, category: "Snacks" }, { clientId: "prod_b2", name: "Cake", price: "50", category: "Bakery" }, { clientId: "prod_chai", price: 100 }, { name: "" }] },
    })
  );
  assert.equal(r.inserted, 2);
  assert.equal(r.updated, 1);
  assert.equal(r.skippedCount, 1);
  noKeys(r, ["items", "products"], "batch-upsert");
});
await test("stock adjust is atomic and records a movement", async () => {
  const m = ok(await api("POST", "/products/stock/adjust", { token: owner, body: { productId: coffee.id, changeQty: 5, reason: "restock" } }));
  assert.equal(m.previousStock, 5);
  assert.equal(m.newStock, 10);
  const mv = ok(await api("GET", `/products/${coffee.id}/movements`, { token: owner }));
  assert.equal(mv.items.length, 1);
});
await test("categories upsert/list + cascade delete", async () => {
  ok(await api("POST", "/categories", { token: owner, body: { name: "Snacks" } }));
  ok(await api("POST", "/categories", { token: owner, body: { name: "Salty", categoryName: "Snacks" } }));
  const l = ok(await api("GET", "/categories", { token: owner }));
  assert.equal(l.categories.length, 1);
  assert.equal(l.subcategories.length, 1);
  const del = ok(await api("DELETE", "/categories/snacks", { token: owner }));
  assert.equal(del.productsAffected, 1);
  assert.equal(await Product.countDocuments({ name: "Biscuit" }), 0);
  const after = ok(await api("GET", "/categories?includeDeleted=true", { token: owner }));
  assert.equal(after.categories[0].isDeleted, true);
  assert.equal(after.subcategories[0].isDeleted, true);
});

section("Sales (tax math, bill numbers, stock, khata)");
let sale1;
await test("exact mobile tax-after-discount math (exclusive, item + bill rates)", async () => {
  // Chai taxRate 5% (from product) ; Custom item uses bill rate 10%
  sale1 = ok(
    await api("POST", "/sales", {
      token: owner,
      body: {
        items: [
          { productId: chai.id, name: "Chai", quantity: 2, unitPrice: 100 },
          { name: "Custom Platter", quantity: 1, price: 250 },
        ],
        discount: 45,
        paymentMode: "cash",
      },
    }),
    201
  );
  // subtotal 450, factor 0.9 → tax = 200*.9*.05 + 250*.9*.10 = 9 + 22.5 = 31.5 ; total = 405 + 31.5
  near(sale1.subtotal, 450);
  near(sale1.discountAmount, 45);
  near(sale1.taxAmount, 31.5);
  near(sale1.grandTotal, 436.5);
  assert.equal(sale1.paymentMode, "Cash");
  assert.equal(sale1.itemCount, 3);
});
await test("daily <DD><MM><seq> bill numbers (IST)", async () => {
  const key = dateKeyDDMM(new Date());
  assert.equal(sale1.billNumber, `${key}1`);
  const s2 = ok(await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 10 }] } }), 201);
  assert.equal(s2.billNumber, `${key}2`);
  // A client-chosen number that collides with the next sequence is skipped automatically.
  ok(await api("POST", "/sales", { token: owner, body: { billNumber: `${key}3`, items: [{ name: "Tea", quantity: 1, unitPrice: 10 }] } }), 201);
  const s4 = ok(await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 10 }] } }), 201);
  assert.equal(s4.billNumber, `${key}4`);
});
await test("atomic stock decrement + exact rollback on insufficient stock", async () => {
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 8);
  const r = fail(
    await api("POST", "/sales", {
      token: owner,
      body: { items: [{ productId: chai.id, name: "Chai", quantity: 3, unitPrice: 100 }, { productId: "prod_coffee", name: "Coffee", quantity: 999, unitPrice: 80 }] },
    }),
    409,
    "INSUFFICIENT_STOCK"
  );
  assert.equal(r.details[0].available, 10);
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 8, "chai decrement must be rolled back");
  assert.equal((await Product.findById(coffee.id).lean()).stockQty, 10);
});
await test("split mismatch rejected; TOTAL_MISMATCH rejected", async () => {
  fail(
    await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 100 }], splitPayments: [{ mode: "Cash", amount: 50 }, { mode: "UPI", amount: 10 }] } }),
    400,
    "SPLIT_MISMATCH"
  );
  fail(await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 100 }], grandTotal: 100 } }), 409, "TOTAL_MISMATCH");
});
let creditBill;
await test("credit bill → exactly one khata debit, kept in sync on upsert-by-billNumber", async () => {
  const body = { customerName: "Ravi", customerPhone: "9000000001", items: [{ productId: chai.id, name: "Chai", quantity: 1, unitPrice: 100 }], paymentMode: "Credit / Due" };
  const s = ok(await api("POST", "/sales", { token: owner, body }), 201);
  creditBill = s.billNumber;
  near(s.khataDueAmount, 105); // 100 + 5% product tax
  const entries = () => KhataEntry.find({ billNumber: creditBill, type: "debit", note: `Bill ${creditBill}` }).lean();
  assert.equal((await entries()).length, 1);
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 7);

  // Re-post identical bill → idempotent: no extra stock change, still 1 entry
  const again = ok(await api("POST", "/sales", { token: owner, body: { ...body, billNumber: creditBill } }));
  assert.equal(again.created, false);
  assert.equal((await entries()).length, 1);
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 7);

  // Edit qty 1 → 3: only the delta (2) is decremented; split with credit part → debit = credit portion
  const edited = ok(
    await api("POST", "/sales", {
      token: owner,
      body: { ...body, billNumber: creditBill, items: [{ productId: chai.id, name: "Chai", quantity: 3, unitPrice: 100 }], splitPayments: [{ mode: "Cash", amount: 200 }, { mode: "Udhar", amount: 115 }] },
    })
  );
  near(edited.grandTotal, 315);
  near(edited.khataDueAmount, 115);
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 5);
  const e = await entries();
  assert.equal(e.length, 1);
  near(e[0].amount, 115);

  // Switch to cash → entry removed
  ok(await api("PATCH", `/sales/${edited.id}/payment`, { token: owner, body: { paymentMode: "Cash" } }));
  assert.equal((await entries()).length, 0);
  // Back to credit via PATCH → entry recreated for full total
  ok(await api("PATCH", `/sales/${edited.id}/payment`, { token: owner, body: { paymentMode: "credit" } }));
  const e2 = await entries();
  assert.equal(e2.length, 1);
  near(e2[0].amount, 315);
  fail(await api("PATCH", `/sales/${edited.id}/payment`, { token: owner, body: { splitPayments: [{ mode: "Cash", amount: 1 }] } }), 400, "SPLIT_MISMATCH");
});
await test("GET /sales list is lightweight; detail is full", async () => {
  const list = ok(await api("GET", "/sales?limit=3", { token: owner }));
  assert.equal(list.items.length, 3);
  assert.ok(list.nextCursor);
  for (const s of list.items) {
    noKeys(s, ["items", "shop", "splitPayments", "shopId", "__v", "subtotal"], "sales list");
    assert.ok("itemCount" in s && "grandTotal" in s && "billNumber" in s);
  }
  const page2 = ok(await api("GET", `/sales?limit=50&cursor=${list.nextCursor}`, { token: owner }));
  assert.equal(page2.items.length, 2);
  const full = ok(await api("GET", "/sales?includeItems=true&limit=1", { token: owner }));
  assert.ok(Array.isArray(full.items[0].items));
  const detail = ok(await api("GET", `/sales/${sale1.id}`, { token: owner }));
  assert.equal(detail.items.length, 2);
  assert.equal(detail.items[0].taxRate, 0.05);
  assert.equal(detail.shop.gstNumber, "24AAAAA0000A1Z5");
  noKeys(detail.shop, ["logoBase64"], "sale shop snapshot");
  const byNumber = ok(await api("GET", `/sales/${creditBill}`, { token: owner }));
  assert.equal(byNumber.billNumber, creditBill);
  assert.equal(ok(await api("GET", "/sales?paymentMode=credit", { token: owner })).items.length, 1);
  assert.equal(ok(await api("GET", "/sales?withCount=true&limit=1", { token: owner })).total, 5);
});
await test("void sale restores stock and removes khata debit", async () => {
  const v = ok(await api("DELETE", `/sales/${creditBill}`, { token: owner }));
  assert.equal(v.restoredItems, 1);
  assert.equal((await Product.findById(chai.id).lean()).stockQty, 8);
  assert.equal(await KhataEntry.countDocuments({ billNumber: creditBill }), 0);
  fail(await api("DELETE", `/sales/${creditBill}`, { token: owner }), 404);
});

section("Khata & customers");
await test("khata entries CRUD + summary aggregation", async () => {
  ok(await api("POST", "/sales", { token: owner, body: { customerName: "Meena", customerPhone: "9000000002", items: [{ name: "Thali", quantity: 2, unitPrice: 100 }], paymentMode: "Khata" } }), 201);
  const e = ok(await api("POST", "/khata/entries", { token: owner, body: { id: "khata_1", customer_name: "Meena", customer_phone: "9000000002", type: "credit", amount: 50, note: "paid" } }), 201);
  assert.equal(e.clientId, "khata_1");
  ok(await api("POST", "/khata/entries", { token: owner, body: { id: "khata_1", customer_name: "Meena", customer_phone: "9000000002", type: "credit", amount: 60 } }), 201);
  assert.equal(await KhataEntry.countDocuments({ clientId: "khata_1" }), 1);
  ok(await api("POST", "/khata/entries", { token: owner, body: { customerName: "Old Due", type: "due", amount: 500 } }), 201);
  fail(await api("POST", "/khata/entries", { token: owner, body: { customerName: "X", type: "debit", amount: -5 } }), 400);

  const sum = ok(await api("GET", "/khata/summary?withTotals=true", { token: owner }));
  assert.equal(sum.items[0].customerName, "Old Due"); // sorted by dueBalance desc
  const meena = sum.items.find((i) => i.customerKey === "9000000002");
  near(meena.totalDebit, 220); // 200 + 10% shop tax
  near(meena.dueBalance, 160);
  near(sum.totals.totalDue, 660);
  const due = ok(await api("GET", "/khata/summary?onlyDue=true&search=meen", { token: owner }));
  assert.equal(due.items.length, 1);

  const ledger = ok(await api("GET", "/khata/entries?customerKey=9000000002", { token: owner }));
  assert.equal(ledger.items.length, 2);
  noKeys(ledger.items[0], ["shopId", "__v"], "khata entries");
  ok(await api("PUT", "/khata/entries/khata_1", { token: owner, body: { amount: 20 } }));
  ok(await api("DELETE", "/khata/entries/khata_1", { token: owner }));
  fail(await api("DELETE", "/khata/entries/khata_1", { token: owner }), 404);
});
await test("customers: single aggregation with khata merge", async () => {
  const c = ok(await api("GET", "/customers", { token: owner }));
  const meena = c.items.find((i) => i.phone === "9000000002");
  assert.equal(meena.visits, 1);
  near(meena.creditDue, 220);
  assert.ok(!c.items.some((i) => /walk-in/i.test(i.name)));
});

section("Dining tables");
let tables;
await test("seed-defaults creates table_1..table_8 once", async () => {
  assert.equal(ok(await api("POST", "/tables/seed-defaults", { token: owner })).created, 8);
  assert.equal(ok(await api("POST", "/tables/seed-defaults", { token: owner })).created, 0);
  tables = ok(await api("GET", "/tables", { token: owner }));
  assert.equal(tables.length, 8);
  assert.equal(tables[0].clientId, "table_1");
  assert.equal(tables[0].status, "available");
  fail(await api("POST", "/tables", { token: owner, body: { name: "table 1" } }), 409);
});
const billOf = (items) => ({ storeName: "Asha Cafe", billNumber: "", taxRate: 0.1, discount: 0, items, logoBase64: PNG_1PX });
await test("KOT prints only the delta", async () => {
  ok(await api("PUT", "/tables/table_1", { token: owner, body: { activeBill: billOf([{ name: "Chai", quantity: 2, price: 100 }]) } }));
  const k1 = ok(await api("POST", "/tables/table_1/kot", { token: owner, body: {} }));
  assert.equal(k1.kotNumber, 1);
  assert.deepEqual(k1.items.map((i) => [i.name, i.quantity]), [["Chai", 2]]);
  const k2 = ok(
    await api("POST", "/tables/table_1/kot", {
      token: owner,
      body: { activeBill: billOf([{ name: "Chai", quantity: 3, price: 100 }, { name: "Dosa", variant: "Masala", quantity: 1, price: 120 }]) },
    })
  );
  assert.equal(k2.kotNumber, 2);
  assert.deepEqual(k2.items.map((i) => [i.name, i.quantity]), [["Chai", 1], ["Dosa", 1]]);
  assert.equal(k2.tableOrToken, "Table 1 • KOT #2");
  const k3 = ok(await api("POST", "/tables/table_1/kot", { token: owner, body: {} }));
  assert.equal(k3.kotNumber, null);
  assert.equal(k3.items.length, 0);
  const t1 = ok(await api("GET", "/tables/table_1", { token: owner }));
  assert.deepEqual(t1.printedKotQuantities, { "chai::": 3, "dosa::masala": 1 });
  assert.equal(t1.status, "occupied");
  noKeys(t1.activeBill, ["logoBase64"], "table activeBill");
});
await test("?summary=true omits the bill; totals precomputed", async () => {
  const list = ok(await api("GET", "/tables?summary=true", { token: owner }));
  const t1 = list.find((t) => t.clientId === "table_1");
  noKeys(t1, ["activeBill", "printedKotQuantities", "note"], "tables summary");
  assert.equal(t1.itemCount, 4);
  near(t1.total, (300 + 120) * 1.1);
});
await test("merge sums items/KOT qty, keeps earlier occupiedAt; shift to empty table", async () => {
  const t1Before = ok(await api("GET", "/tables/table_1", { token: owner }));
  ok(await api("PUT", "/tables/table_2", { token: owner, body: { activeBill: billOf([{ name: "Chai", quantity: 1, price: 100 }]) } }));
  ok(await api("POST", "/tables/table_2/kot", { token: owner, body: {} }));
  const m = ok(await api("POST", "/tables/merge", { token: owner, body: { fromId: "table_1", toId: "table_2" } }));
  assert.equal(m.mode, "merge");
  assert.equal(m.from.status, "available");
  const t2 = ok(await api("GET", "/tables/table_2", { token: owner }));
  assert.deepEqual(t2.activeBill.items.map((i) => [i.name, i.quantity]), [["Chai", 4], ["Dosa", 1]]);
  assert.deepEqual(t2.printedKotQuantities, { "chai::": 4, "dosa::masala": 1 });
  assert.equal(t2.kotCount, 3);
  assert.equal(new Date(t2.occupiedAt).getTime(), new Date(t1Before.occupiedAt).getTime());
  const s = ok(await api("POST", "/tables/merge", { token: owner, body: { fromTableId: "table_2", toTableId: "table_3" } }));
  assert.equal(s.mode, "shift");
  assert.equal(ok(await api("GET", "/tables/table_3", { token: owner })).kotCount, 3);
  fail(await api("POST", "/tables/merge", { token: owner, body: { fromId: "table_2", toId: "table_3" } }), 409, "TABLE_EMPTY");
  fail(await api("DELETE", "/tables/table_3", { token: owner }), 409, "TABLE_OCCUPIED");
});
await test("settle creates the sale and frees the table", async () => {
  const r = ok(await api("POST", "/tables/table_3/settle", { token: owner, body: { paymentMode: "UPI" } }), 201);
  near(r.sale.grandTotal, (400 + 120) * 1.1);
  assert.equal(r.sale.paymentMode, "UPI / QR");
  assert.equal(r.table.status, "available");
  fail(await api("POST", "/tables/table_3/settle", { token: owner, body: {} }), 409, "TABLE_EMPTY");
  const sale = ok(await api("GET", `/sales/${r.sale.id}`, { token: owner }));
  assert.equal(sale.tableOrToken, "Table 3");
});

section("Held orders");
await test("held orders: lightweight list, full detail, idempotent by clientId", async () => {
  ok(await api("POST", "/held-orders", { token: owner, body: { id: "held_1", tag: "Rahul", bill: billOf([{ name: "Chai", quantity: 2, price: 100 }]) } }), 201);
  ok(await api("POST", "/held-orders", { token: owner, body: { id: "held_1", tag: "Rahul", bill: billOf([{ name: "Chai", quantity: 3, price: 100 }]) } }), 201);
  const list = ok(await api("GET", "/held-orders", { token: owner }));
  assert.equal(list.items.length, 1);
  noKeys(list.items[0], ["bill"], "held list");
  assert.equal(list.items[0].itemCount, 3);
  near(list.items[0].estimatedTotal, 330);
  const one = ok(await api("GET", "/held-orders/held_1", { token: owner }));
  assert.equal(one.bill.items[0].quantity, 3);
  noKeys(one.bill, ["logoBase64"], "held bill");
  fail(await api("POST", "/held-orders", { token: owner, body: { bill: { items: [] } } }), 400);
});

section("Aggregator");
await test("simulate → list (no rawPayload) → accept once → reject 404", async () => {
  const o = ok(await api("POST", "/aggregator/simulate", { token: owner, body: { channel: "zomato" } }), 201);
  await IncomingOrder.updateOne({ _id: o.id }, { $set: { rawPayload: { huge: "x".repeat(1000) } } });
  const list = ok(await api("GET", "/aggregator/orders", { token: owner }));
  assert.equal(list.length, 1);
  noKeys(list[0], ["rawPayload", "shopId"], "aggregator orders");
  const acc = ok(await api("POST", `/aggregator/orders/${o.id}/accept`, { token: owner }));
  assert.equal(acc.sale.paymentMode, "UPI / QR");
  fail(await api("POST", `/aggregator/orders/${o.id}/accept`, { token: owner }), 409, "ALREADY_PROCESSED");
  fail(await api("POST", `/aggregator/orders/${o.id}/reject`, { token: owner }), 404);
});
await test("UrbanPiper webhook is idempotent per (shop, channel, externalOrderId)", async () => {
  ok(await api("PUT", "/shop/profile", { token: owner, body: { swiggyEnabled: true, urbanPiperLocationId: "UP-STORE-1" } }));
  const payload = { order: { store: { merchant_ref_id: "UP-STORE-1" }, details: { channel: "swiggy", id: "SW-77", order_total: 120 }, items: [{ title: "chai", quantity: 1, price: 100 }] }, customer: { name: "Web" } };
  const a = ok(await api("POST", "/aggregator/webhook/urbanpiper", { body: payload }), 201);
  const b = ok(await api("POST", "/aggregator/webhook/urbanpiper", { body: payload }), 201);
  assert.equal(a.id, b.id);
  const stored = await IncomingOrder.findById(a.id).lean();
  assert.equal(stored.items[0].productId, chai.id, "matched case-insensitively by name");
  fail(await api("POST", "/aggregator/webhook/urbanpiper", { body: { order: { store: { merchant_ref_id: "nope" } } } }), 404, "SHOP_NOT_FOUND");
});

section("Reports");
await test("overview / trend / top-items / low-stock", async () => {
  const o = ok(await api("GET", "/reports/overview", { token: owner }));
  assert.ok(o.bills >= 6 && o.revenue > 0);
  assert.ok(Array.isArray(o.paymentBreakdown) && o.paymentBreakdown.length >= 2);
  assert.ok("estimatedProfit" in o && "avgBill" in o);
  const t = ok(await api("GET", "/reports/trend?bucket=day", { token: owner }));
  assert.equal(t.points.length, 1);
  const top = ok(await api("GET", "/reports/top-items?limit=3", { token: owner }));
  assert.ok(top.length >= 1 && top[0].quantity >= top[top.length - 1].quantity);
  await Product.updateOne({ _id: coffee.id }, { $set: { stockQty: 2 } });
  const low = ok(await api("GET", "/reports/low-stock", { token: owner }));
  assert.ok(low.some((p) => p.id === coffee.id));
});

section("Uploads");
await test("image upload with folder whitelist + magic-byte check", async () => {
  const png = Buffer.from(PNG_1PX, "base64");
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "logo.png");
  const r = ok(await api("POST", "/upload/image?folder=logos", { token: owner, raw: form }), 201);
  assert.match(r.path, /^\/uploads\/logos\/.+\.png$/);
  const fake = new FormData();
  fake.append("image", new Blob([Buffer.from("not an image at all")], { type: "image/png" }), "x.png");
  fail(await api("POST", "/upload/image?folder=products", { token: owner, raw: fake }), 400, "INVALID_FILE");
  fail(await api("POST", "/upload/image?folder=../etc", { token: owner, raw: form }), 400, "INVALID_FOLDER");
  await fs.rm(path.join(process.cwd(), "public", r.path), { force: true });
});

section("Sync");
await test("pull (paged delta) and push (import mode)", async () => {
  const since = new Date().toISOString();
  const full = ok(await api("GET", "/sync/pull?limit=2", { token: owner }));
  assert.equal(full.products.length, 2);
  assert.ok(full.nextCursor);
  const p2 = ok(await api("GET", `/sync/pull?cursor=${full.nextCursor}&limit=2`, { token: owner }));
  assert.ok(p2.products.length >= 1);
  for (const p of full.products) noKeys(p, ["imageBase64"], "sync products");
  await new Promise((r) => setTimeout(r, 5));
  const pushed = ok(
    await api("POST", "/sync/push", {
      token: owner,
      body: {
        products: [{ id: "prod_sync", name: "Synced", price: 5 }],
        sales: [{ id: "sale_sync_1", billNumber: "SYNC-1", date: new Date().toISOString(), items: [{ name: "X", quantity: 1, price: 5 }], subtotal: 5, taxAmount: 0, discountAmount: 0, grandTotal: 5, paymentMode: "Cash" }],
        khata: [{ id: "khata_sync", customer_name: "S", type: "debit", amount: 5 }],
        deleted: [{ entity: "heldOrder", clientId: "held_1" }],
      },
    })
  );
  assert.equal(pushed.products.inserted, 1);
  assert.equal(pushed.sales.inserted, 1);
  assert.equal(pushed.khata.inserted, 1);
  assert.equal(pushed.deleted, 1);
  const delta = ok(await api("GET", `/sync/pull?since=${encodeURIComponent(since)}`, { token: owner }));
  assert.ok(delta.products.some((p) => p.clientId === "prod_sync"));
  assert.ok(delta.sales.some((s) => s.billNumber === "SYNC-1"));
  assert.ok(delta.deleted.some((d) => d.entity === "heldOrder" && d.clientId === "held_1"));
  assert.equal(delta.nextCursor, null);
});

await test("sync push: same offline bill number from two devices → renamed, never overwritten; replay is idempotent", async () => {
  const shopId = (await User.findOne({ email: "owner@test.com" }))._id;
  const sale = (id, total) => ({ id, billNumber: "DUP-1", date: new Date().toISOString(), items: [{ name: "X", quantity: 1, price: total }], subtotal: total, taxAmount: 0, discountAmount: 0, grandTotal: total, paymentMode: "Cash" });
  const a = ok(await api("POST", "/sync/push", { token: owner, body: { sales: [sale("dev_a_sale", 10)] } }));
  assert.equal(a.sales.inserted, 1);
  assert.deepEqual(a.sales.renamed, []);
  const b = ok(await api("POST", "/sync/push", { token: owner, body: { sales: [sale("dev_b_sale", 20)] } }));
  assert.equal(b.sales.inserted, 1);
  assert.deepEqual(b.sales.renamed, [{ clientId: "dev_b_sale", from: "DUP-1", billNumber: "DUP-1-2" }]);
  // Device B retries with its original number: still one sale, server number kept and reported again.
  const replay = ok(await api("POST", "/sync/push", { token: owner, body: { sales: [sale("dev_b_sale", 20)] } }));
  assert.equal(replay.sales.inserted, 0);
  assert.equal(replay.sales.updated, 1);
  assert.equal(replay.sales.renamed[0].billNumber, "DUP-1-2");
  // Two new sales with one number in a single batch.
  const c = ok(await api("POST", "/sync/push", { token: owner, body: { sales: [{ ...sale("dev_c1", 1), billNumber: "DUP-2" }, { ...sale("dev_c2", 2), billNumber: "DUP-2" }] } }));
  assert.equal(c.sales.inserted, 2);
  assert.deepEqual(c.sales.renamed.map((r) => r.billNumber), ["DUP-2-2"]);
  const rows = await SaleRecord.find({ shopId, billNumber: /^DUP-/ }).select("billNumber clientId grandTotal").lean();
  assert.equal(rows.length, 4);
  assert.equal(rows.find((r) => r.clientId === "dev_a_sale").grandTotal, 10, "device A's sale untouched");
});
await test("sync push: offline stock deltas from two devices add up; retries never double-apply", async () => {
  const shopId = (await User.findOne({ email: "owner@test.com" }))._id;
  ok(await api("POST", "/sync/push", { token: owner, body: { products: [{ id: "prod_delta", name: "Delta", price: 5, stockQty: 10, trackInventory: true, variants: [{ id: "var_delta", name: "L", price: 6, stockQty: 4 }] }] } }));
  const since = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 5));
  const devA = [{ clientId: "mv_a1", productId: "prod_delta", changeQty: -2, reason: "sale", referenceId: "dev_a_sale" }];
  const devB = [
    { clientId: "mv_b1", productId: "prod_delta", changeQty: -3, reason: "sale" },
    { clientId: "mv_b2", productId: "prod_delta", variantId: "var_delta", changeQty: -1, reason: "sale" },
    { clientId: "mv_bad", productId: "nope", changeQty: -1 },
    { clientId: "mv_zero", productId: "prod_delta", changeQty: 0 },
  ];
  const ra = ok(await api("POST", "/sync/push", { token: owner, body: { stockMovements: devA } }));
  assert.deepEqual(ra.stockMovements, { applied: 1, duplicate: 0, skipped: 0, invalid: 0 });
  const rb = ok(await api("POST", "/sync/push", { token: owner, body: { stockMovements: devB } }));
  assert.deepEqual(rb.stockMovements, { applied: 2, duplicate: 0, skipped: 1, invalid: 1 });
  const again = ok(await api("POST", "/sync/push", { token: owner, body: { stockMovements: [...devA, ...devB] } }));
  assert.equal(again.stockMovements.applied, 0);
  assert.equal(again.stockMovements.duplicate, 3);
  // A product edit pushed without stockQty keeps the server stock.
  ok(await api("POST", "/sync/push", { token: owner, body: { products: [{ id: "prod_delta", name: "Delta 2", price: 5, variants: [{ id: "var_delta", name: "L", price: 6 }] }] } }));
  const p = await Product.findOne({ shopId, clientId: "prod_delta" }).lean();
  assert.equal(p.stockQty, 5);
  assert.equal(p.variants[0].stockQty, 3);
  assert.equal(p.name, "Delta 2");
  const pull = ok(await api("GET", `/sync/pull?since=${encodeURIComponent(since)}`, { token: owner }));
  assert.equal(pull.products.find((x) => x.clientId === "prod_delta").stockQty, 5, "other devices see the new stock");
  const moves = ok(await api("GET", `/products/${p._id}/movements`, { token: owner }));
  assert.equal(moves.items.length, 3);
  const first = moves.items.find((m) => m.changeQty === -2);
  assert.equal(first.previousStock, 10);
  assert.equal(first.newStock, 8);
});

section("Backup & restore");
let snapshotId;
await test("export plain JSON and gzip (Printigo_Full_Backup v2)", async () => {
  const plain = await api("GET", "/backup/export", { token: owner });
  assert.equal(plain.status, 200);
  const json = plain.body.signature ? plain.body : JSON.parse(plain.body.toString());
  assert.equal(json.signature, "Printigo_Full_Backup");
  assert.equal(json.backup_version, 2);
  assert.ok(json.products.length >= 4 && json.sales_records.length >= 6);
  assert.ok(typeof json.held_orders === "object");
  const gz = await api("GET", "/backup/export?gzip=true", { token: owner });
  assert.equal(gz.headers.get("content-type"), "application/gzip");
  const decoded = JSON.parse(zlib.gunzipSync(gz.body).toString());
  assert.equal(decoded.products.length, json.products.length);
});
await test("snapshot upload, SHA-256 dedup of auto backups, manifest list", async () => {
  const gz = (await api("GET", "/backup/export?gzip=true", { token: owner })).body;
  const r = ok(await api("POST", "/backup/snapshots", { token: owner, raw: gz, headers: { "Content-Type": "application/gzip" } }), 201);
  snapshotId = r.snapshot.id;
  assert.equal(r.snapshot.backupVersion, 2);
  const dup = ok(await api("POST", "/backup/snapshots?auto=true", { token: owner, raw: gz, headers: { "Content-Type": "application/gzip" } }));
  assert.equal(dup.skipped, true);
  fail(await api("POST", "/backup/snapshots", { token: owner, raw: Buffer.from('{"hello":1}'), headers: { "Content-Type": "application/json" } }), 400, "INVALID_BACKUP");
  const list = ok(await api("GET", "/backup/snapshots", { token: owner }));
  assert.equal(list.length, 1);
  noKeys(list[0], ["storagePath", "contentHash", "shopId"], "snapshot list");
  const pinned = ok(await api("PATCH", `/backup/snapshots/${snapshotId}/pin`, { token: owner, body: {} }));
  assert.equal(pinned.isPinned, true);
});
await test("snapshot download (gzip default, ?format=json) for on-device restore", async () => {
  const gz = await api("GET", `/backup/snapshots/${snapshotId}/download`, { token: owner });
  assert.equal(gz.status, 200);
  assert.equal(gz.headers.get("content-type"), "application/gzip");
  assert.match(gz.headers.get("content-disposition"), /attachment; filename="Printigo_Backup_.+\.printigobackup"/);
  const fromGz = JSON.parse(zlib.gunzipSync(gz.body).toString());
  assert.equal(fromGz.signature, "Printigo_Full_Backup");
  const js = await api("GET", `/backup/snapshots/${snapshotId}/download?format=json`, { token: owner });
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-disposition"), /\.json"$/);
  const plain = js.body.signature ? js.body : JSON.parse(js.body.toString());
  assert.equal(plain.products.length, fromGz.products.length);
  fail(await api("GET", "/backup/snapshots/not-an-id/download", { token: owner }), 400, "INVALID_ID");
  fail(await api("GET", "/backup/snapshots/000000000000000000000000/download", { token: owner }), 404);
  fail(await api("GET", `/backup/snapshots/${snapshotId}/download`), 401);
});
await test("restore validates, creates safety snapshot, restores data", async () => {
  const before = await Product.countDocuments({ shopId: (await User.findOne({ email: "owner@test.com" }))._id });
  await Product.deleteMany({ name: "Chai" });
  const r = ok(await api("POST", `/backup/snapshots/${snapshotId}/restore`, { token: owner }));
  assert.ok(r.safetySnapshotId);
  assert.equal(r.restored.products, before);
  const restoredChai = await Product.findOne({ clientId: "prod_chai" }).lean();
  assert.equal(String(restoredChai._id), chai.id, "server ids survive a round-trip");
  assert.equal(restoredChai.imageBase64, PNG_1PX);
  const detail = ok(await api("GET", `/sales/${sale1.id}`, { token: owner }));
  near(detail.grandTotal, 436.5);
  assert.equal(await HeldOrder.countDocuments({}), 0);
  assert.equal(await BackupSnapshot.countDocuments({ kind: "safety" }), 1);
});
await test("restore failure rolls back to the pre-restore state", async () => {
  const salesBefore = await SaleRecord.countDocuments({});
  const original = SaleRecord.insertMany;
  let calls = 0;
  SaleRecord.insertMany = function (...args) {
    calls++;
    if (calls === 1) return Promise.reject(new Error("simulated disk failure"));
    return original.apply(this, args);
  };
  try {
    const r = fail(await api("POST", `/backup/snapshots/${snapshotId}/restore`, { token: owner }), 422, "RESTORE_FAILED");
    assert.ok(r.details.safetySnapshotId);
  } finally {
    SaleRecord.insertMany = original;
  }
  assert.equal(await SaleRecord.countDocuments({}), salesBefore);
});
await test("legacy NovaPOS_Full_Backup (mobile format) restores", async () => {
  const legacy = {
    signature: "NovaPOS_Full_Backup",
    created_at: new Date().toISOString(),
    shop_profile: { name: "Legacy Shop", taxRate: 0.05, showOrderTokenSlip: 1, paper_size: "58mm" },
    custom_categories: ["Tea"],
    products: [{ id: "p1", name: "Legacy Tea", price: 12, category: "Tea", variants: [{ id: "v1", name: "Big", price: 15 }], stockQuantity: 3 }],
    sales_records: [
      { id: "s1", billNumber: "01011", date: "2026-01-01T10:00:00Z", items: [{ name: "Legacy Tea", quantity: 2, price: 12 }], subtotal: 24, taxAmount: 1.2, discountAmount: 0, grandTotal: 25.2, payment_mode: "Credit / Due" },
      { id: "s2", billNumber: "01011", date: "2026-01-01T10:00:00Z", items: [], grandTotal: 1 },
    ],
    khata_entries: [{ id: "k1", customer_name: "Old", customer_phone: "", type: "due", amount: 25.2, bill_number: "01011", note: "Bill 01011", date: "2026-01-01T10:00:00Z" }],
    dining_tables: [{ id: "table_1", name: "Table 1", status: "occupied" }],
    held_orders: [JSON.stringify({ id: "h1", tag: "T", createdAt: "2026-01-01T10:00:00Z", bill: { items: [{ name: "A", quantity: 1, price: 10 }], taxRate: 0 } })],
  };
  const up = ok(await api("POST", "/backup/snapshots", { token: owner, body: legacy }), 201);
  const r = ok(await api("POST", `/backup/snapshots/${up.snapshot.id}/restore`, { token: owner }));
  assert.equal(r.restored.products, 1);
  assert.equal(r.restored.sales, 1);
  assert.equal(r.restored.skipped, 1); // duplicate billNumber
  const shop = ok(await api("GET", "/shop/profile", { token: owner }));
  assert.equal(shop.name, "Legacy Shop");
  assert.equal(shop.showOrderTokenSlip, true);
  const t = ok(await api("GET", "/tables", { token: owner }));
  assert.equal(t[0].status, "available", "status forced available without a bill");
  const sum = ok(await api("GET", "/khata/summary", { token: owner }));
  near(sum.items[0].dueBalance, 25.2);
  assert.equal(ok(await api("GET", "/held-orders", { token: owner })).items.length, 1);
});
await test("retention keeps 10 newest + 1/month for 12 months + pinned", async () => {
  const shopId = (await User.findOne({ email: "owner@test.com" }))._id;
  await BackupSnapshot.deleteMany({ shopId });
  const now = new Date();
  const docs = [];
  const fake = (createdAt, extra = {}) => ({ shopId, name: "x", storageType: "local", storagePath: path.join(tmp, "missing", String(docs.length)), contentHash: String(docs.length), createdAt, ...extra });
  for (let i = 0; i < 12; i++) docs.push(fake(new Date(now.getTime() - i * 60000)));
  for (let m = 1; m <= 8; m++) docs.push(fake(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, 15))));
  docs.push(fake(new Date(Date.UTC(now.getUTCFullYear() - 2, 0, 1)), { isPinned: true }));
  docs.push(fake(new Date(Date.UTC(now.getUTCFullYear() - 2, 1, 1))));
  await BackupSnapshot.insertMany(docs);
  const { applyRetention } = await import("../service/backupService.js");
  const removed = await applyRetention(shopId);
  assert.equal(removed, 3); // 2 extra same-month snapshots beyond the 10 newest + 1 old unpinned
  const left = await BackupSnapshot.find({ shopId }).lean();
  assert.ok(left.some((s) => s.isPinned && new Date(s.createdAt).getUTCFullYear() === now.getUTCFullYear() - 2));
  assert.equal(left.length, 10 + 8 + 1);
});

section("Clear sales history");
await test("DELETE /sales needs confirm; wipes sales only, resets bill counter, syncs wildcard delete", async () => {
  const shopId = (await User.findOne({ email: "owner@test.com" }))._id;
  ok(await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 10 }] } }), 201);
  const salesBefore = await SaleRecord.countDocuments({ shopId });
  const khataBefore = await KhataEntry.countDocuments({ shopId });
  const probe = await Product.findOne({ shopId }).lean();
  assert.ok(probe, "shop has a product to compare stock");
  const stockBefore = probe.stockQty;
  assert.ok(salesBefore > 0);
  const since = new Date(Date.now() - 1000).toISOString();

  fail(await api("DELETE", "/sales", { token: owner }), 400, "CONFIRM_REQUIRED");
  fail(await api("DELETE", "/sales?confirm=no", { token: owner }), 400, "CONFIRM_REQUIRED");
  assert.equal(await SaleRecord.countDocuments({ shopId }), salesBefore);

  const r = ok(await api("DELETE", "/sales?confirm=true", { token: owner }));
  assert.equal(r.deleted, salesBefore);
  assert.equal(r.billSequenceReset, true);
  assert.equal(await SaleRecord.countDocuments({ shopId }), 0);
  assert.equal(await KhataEntry.countDocuments({ shopId }), khataBefore, "khata untouched (same as mobile)");
  assert.equal((await Product.findById(probe._id).lean()).stockQty, stockBefore, "stock untouched");

  const next = ok(await api("POST", "/sales", { token: owner, body: { items: [{ name: "Tea", quantity: 1, unitPrice: 10 }] } }), 201);
  assert.equal(next.billNumber, `${dateKeyDDMM(new Date())}1`, "bill numbering restarts");
  const pull = ok(await api("GET", `/sync/pull?since=${encodeURIComponent(since)}`, { token: owner }));
  assert.ok(pull.deleted.some((d) => d.entity === "sale" && d.id === "*"), "wildcard tombstone for other devices");

  // body form also works
  ok(await api("DELETE", "/sales", { token: owner, body: { confirm: true } }));
  assert.equal(await SaleRecord.countDocuments({ shopId }), 0);
});

section("Seed script");
await test("seedDemo runs (idempotent) on a fresh DB", async () => {
  const { seed } = await import("./seedDemo.js");
  const r1 = await seed({ disconnect: false });
  const r2 = await seed({ disconnect: false });
  assert.equal(r1.counts.products, 5);
  assert.equal(r2.counts.sales, 4);
  assert.equal(r2.counts.khata, 3); // split credit part + full credit + 1 payment
  const demo = ok(await api("POST", "/auth/login", { body: { email: "demo@printigo.local", password: "demo1234" } })).token;
  const k = ok(await api("GET", "/khata/summary", { token: demo }));
  const rahul = k.items.find((i) => i.customerKey === "9876500011");
  near(rahul.dueBalance, 63 - 20);
});

/* ------------------------------ teardown ------------------------------ */

server.close();
await mongoose.disconnect();
await mongod.stop();
await fs.rm(tmp, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.error(`\n✖ ${f.name}\n${f.err.stack}`);
  process.exit(1);
}
