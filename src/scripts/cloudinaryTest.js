/**
 * Cloudinary integration test against a local HTTPS mock of the Cloudinary API.
 * Uses the real `cloudinary` SDK end to end (multipart upload, signed private
 * download, destroy) and verifies every request signature. Never contacts
 * Cloudinary and never touches DATABASE_URI.
 * Needs `openssl` on PATH (to create a throwaway TLS certificate); skips otherwise.
 * Run: `npm run test:cloudinary`
 */
import os from "os";
import path from "path";
import fs from "fs/promises";
import https from "https";
import zlib from "zlib";
import assert from "assert/strict";
import { execFileSync } from "child_process";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "printigo-cld-"));
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem")], { stdio: "ignore" });
} catch {
  console.log("openssl not available — Cloudinary integration test skipped");
  process.exit(0);
}

const CLOUD = "mockcloud";
const API_KEY = "111222333";
const API_SECRET = "mock_secret_abc";

/* ------------------------- mock Cloudinary API ------------------------- */

const express = (await import("express")).default;
const multer = (await import("multer")).default;
const { v2: cloudinary } = await import("cloudinary");

const store = new Map(); // `${resourceType}:${type}:${publicId}` -> Buffer
const calls = [];
const failNext = { raw: null, image: null }; // inject an error for the next upload of that kind

function verifySignature(params) {
  const { signature, api_key: key, file: _f, resource_type: _r, cloud_name: _c, ...signed } = params;
  assert.equal(key, API_KEY, "api_key sent");
  const expected = cloudinary.utils.api_sign_request(signed, API_SECRET);
  if (signature !== expected) throw Object.assign(new Error("Invalid Signature"), { status: 401 });
}

const mock = express();
mock.post("/v1_1/:cloud/:rtype/upload", multer({ storage: multer.memoryStorage() }).any(), (req, res) => {
  try {
    assert.equal(req.params.cloud, CLOUD);
    verifySignature(req.body);
    const rtype = req.params.rtype;
    if (failNext[rtype]) {
      const msg = failNext[rtype];
      failNext[rtype] = null;
      return res.status(400).json({ error: { message: msg } });
    }
    const file = req.files.find((f) => f.fieldname === "file");
    const type = req.body.type || "upload";
    const publicId = [req.body.folder, req.body.public_id].filter(Boolean).join("/");
    store.set(`${rtype}:${type}:${publicId}`, file.buffer);
    calls.push({ op: "upload", rtype, type, publicId });
    res.json({ public_id: publicId, resource_type: rtype, type, bytes: file.buffer.length, secure_url: `https://res.cloudinary.com/${CLOUD}/${rtype}/${type}/v1/${publicId}` });
  } catch (err) {
    res.status(err.status || 400).json({ error: { message: err.message } });
  }
});
mock.get("/v1_1/:cloud/:rtype/download", (req, res) => {
  try {
    verifySignature({ ...req.query });
    assert.ok(Number(req.query.expires_at) > Date.now() / 1000, "link not expired");
    const buf = store.get(`${req.params.rtype}:${req.query.type || "upload"}:${req.query.public_id}`);
    calls.push({ op: "download", publicId: req.query.public_id, type: req.query.type });
    if (!buf) return res.status(404).json({ error: { message: "Resource not found" } });
    res.type("application/octet-stream").send(buf);
  } catch (err) {
    res.status(err.status || 400).json({ error: { message: err.message } });
  }
});
mock.post("/v1_1/:cloud/:rtype/destroy", express.urlencoded({ extended: false }), multer().none(), (req, res) => {
  try {
    verifySignature(req.body);
    const k = `${req.params.rtype}:${req.body.type || "upload"}:${req.body.public_id}`;
    const existed = store.delete(k);
    calls.push({ op: "destroy", rtype: req.params.rtype, type: req.body.type, publicId: req.body.public_id });
    res.json({ result: existed ? "ok" : "not found" });
  } catch (err) {
    res.status(err.status || 400).json({ error: { message: err.message } });
  }
});
const tls = { key: await fs.readFile(path.join(tmp, "key.pem")), cert: await fs.readFile(path.join(tmp, "cert.pem")) };
const mockServer = https.createServer(tls, mock).listen(0);
await new Promise((r) => mockServer.once("listening", r));

/* ----------------------------- app under test ----------------------------- */

Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_REQUESTS: "false",
  RATE_LIMIT_ENABLED: "false",
  BACKUP_DIR: path.join(tmp, "backups"),
  ZEPTO_API_KEY: "",
  GOOGLE_CLIENT_ID: "",
  JWT_SECRET: "cloudinary_test_secret_that_is_long_enough",
  CLOUDINARY_URL: "",
  CLOUDINARY_CLOUD_NAME: CLOUD,
  CLOUDINARY_API_KEY: API_KEY,
  CLOUDINARY_API_SECRET: API_SECRET,
  CLOUDINARY_FOLDER: "printigo",
  CLOUDINARY_UPLOAD_PREFIX: `https://127.0.0.1:${mockServer.address().port}`,
  NODE_TLS_REJECT_UNAUTHORIZED: "0", // self-signed mock certificate (this test process only)
});
process.removeAllListeners("warning"); // silence the TLS warning above

const { MongoMemoryServer } = await import("mongodb-memory-server");
const mongod = await MongoMemoryServer.create();
const mongoose = (await import("mongoose")).default;
const { connectDB, User, BackupSnapshot } = await import("../models/index.js");
const { createApp } = await import("../app.js");
await connectDB(mongod.getUri("printigo_cld"));
await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
const server = createApp().listen(0);
const BASE = `http://127.0.0.1:${server.address().port}/api/v1`;

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✖ ${name}\n      ${err.message}`);
  }
}
async function api(method, url, { token, body, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload = raw;
  if (raw === undefined && body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, body: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const ok = (r, status = 200) => {
  assert.equal(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.data;
};

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const imageForm = () => {
  const f = new FormData();
  f.append("image", new Blob([PNG], { type: "image/png" }), "p.png");
  return f;
};

console.log("\nCloudinary (mock API, real SDK)");

ok(await api("POST", "/auth/register", { body: { name: "Cld", email: "cld@test.com", password: "secret123" } }), 201);
const otp = (await User.findOne({ email: "cld@test.com" }).select("+otpCode").lean()).otpCode;
const token = ok(await api("POST", "/auth/verify-otp", { body: { email: "cld@test.com", otp } })).token;
const shopId = (await User.findOne({ email: "cld@test.com" }).lean())._id;
let snapshotId;
let cloudPath;

await test("image upload goes to Cloudinary (public, root folder/products)", async () => {
  const d = ok(await api("POST", "/upload/image?folder=products", { token, raw: imageForm() }), 201);
  assert.equal(d.storage, "cloudinary");
  assert.match(d.publicId, /^printigo\/products\/\d+-[0-9a-f]{10}$/);
  assert.equal(d.path, `https://res.cloudinary.com/${CLOUD}/image/upload/v1/${d.publicId}`);
  assert.ok(PNG.equals(store.get(`image:upload:${d.publicId}`)), "exact bytes stored");
});
await test("image upload error → 502 UPLOAD_FAILED (no silent local write)", async () => {
  failNext.image = "Upload preset not found";
  const r = await api("POST", "/upload/image?folder=logos", { token, raw: imageForm() });
  assert.equal(r.status, 502);
  assert.equal(r.body.code, "UPLOAD_FAILED");
});
await test("backup snapshot stored as PRIVATE raw file", async () => {
  ok(await api("POST", "/products/upsert", { token, body: { clientId: "p1", name: "Chai", price: 10 } }), 201);
  const gz = (await api("GET", "/backup/export?gzip=true", { token })).body;
  const d = ok(await api("POST", "/backup/snapshots", { token, raw: gz, headers: { "Content-Type": "application/gzip" } }), 201);
  snapshotId = d.snapshot.id;
  const doc = await BackupSnapshot.findById(snapshotId).lean();
  assert.equal(doc.storageType, "cloudinary");
  assert.match(doc.storagePath, new RegExp(`^printigo/backups/${shopId}/`));
  cloudPath = doc.storagePath;
  assert.ok(store.has(`raw:private:${cloudPath}`), "uploaded with type=private");
  assert.ok(!store.has(`raw:upload:${cloudPath}`), "never public");
});
await test("download goes through a signed, expiring private URL", async () => {
  const r = await api("GET", `/backup/snapshots/${snapshotId}/download?format=json`, { token });
  assert.equal(r.status, 200);
  const json = r.body.signature ? r.body : JSON.parse(r.body.toString());
  assert.equal(json.signature, "Printigo_Full_Backup");
  assert.equal(json.products[0].name, "Chai");
  assert.ok(calls.some((c) => c.op === "download" && c.publicId === cloudPath && c.type === "private"));
});
await test("restore reads the backup back from Cloudinary", async () => {
  ok(await api("POST", "/products/upsert", { token, body: { clientId: "p2", name: "Extra", price: 5 } }), 201);
  const r = ok(await api("POST", `/backup/snapshots/${snapshotId}/restore`, { token }));
  assert.equal(r.restored.products, 1);
  // the automatic safety snapshot was also stored privately in Cloudinary
  const safety = await BackupSnapshot.findById(r.safetySnapshotId).lean();
  assert.equal(safety.storageType, "cloudinary");
  assert.ok(store.has(`raw:private:${safety.storagePath}`));
});
await test("Cloudinary failure on backup → kept on local disk instead of lost", async () => {
  failNext.raw = "File size too large. Got 12000000. Maximum is 10485760.";
  const gz = (await api("GET", "/backup/export?gzip=true", { token })).body;
  const d = ok(await api("POST", "/backup/snapshots", { token, raw: gz, headers: { "Content-Type": "application/gzip" } }), 201);
  const doc = await BackupSnapshot.findById(d.snapshot.id).lean();
  assert.equal(doc.storageType, "local");
  const back = await api("GET", `/backup/snapshots/${d.snapshot.id}/download`, { token });
  assert.equal(back.status, 200);
  assert.ok(zlib.gunzipSync(back.body).toString().includes("Printigo_Full_Backup"));
});
await test("deleting a snapshot destroys the private Cloudinary file", async () => {
  ok(await api("DELETE", `/backup/snapshots/${snapshotId}`, { token }));
  assert.ok(!store.has(`raw:private:${cloudPath}`));
  assert.ok(calls.some((c) => c.op === "destroy" && c.publicId === cloudPath && c.type === "private" && c.rtype === "raw"));
});
await test("account self-delete removes every Cloudinary backup of the shop", async () => {
  const remaining = [...store.keys()].filter((k) => k.startsWith(`raw:private:printigo/backups/${shopId}/`));
  assert.ok(remaining.length >= 1);
  ok(await api("DELETE", "/auth/account", { token, body: { password: "secret123" } }));
  assert.equal([...store.keys()].filter((k) => k.startsWith(`raw:private:printigo/backups/${shopId}/`)).length, 0);
});

server.close();
mockServer.close();
await mongoose.disconnect();
await mongod.stop();
await fs.rm(tmp, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.error(`\n✖ ${f.name}\n${f.err.stack}`);
  process.exit(1);
}
