# Printigo API

Base URL (live): `https://printigo-backend.onrender.com/api/v1`. Local: `http://localhost:<PORT>/api/v1`.
All request and response bodies are JSON unless noted otherwise.

```
Success: { "success": true,  "message": "...", "data": <payload> }
Error:   { "success": false, "code": "UPPER_SNAKE", "message": "...", "details": <any|null> }
```

## Integrating the app (quick start)

1. **Sign up / sign in**: `POST /auth/register` → the user receives a 6-digit **OTP by email** (no verification link) → `POST /auth/verify-otp` → `{ token, user }`. Google: send the Google ID token to `POST /auth/google`.
2. **Store the token** securely and send `Authorization: Bearer <token>` on every call. On `401` (`UNAUTHORIZED`, `TOKEN_REVOKED`) log the user out. After `POST /auth/change-password`, replace the stored token with the new one.
3. **On app start**: `GET /config/app-control` (maintenance, force update, prices) and `POST /license/ping` (plan, expiry, server time). Send header `x-device-time` with the device's current time.
4. **Branch on `code`, not `message`**: `402 LICENSE_EXPIRED` → paywall, `403 ACCOUNT_SUSPENDED` → suspended screen, `409 CLOCK_TAMPERED` → ask the user to fix the date/time, `429` → retry later. Show `message` to the user.
5. **Offline-first data**: keep using local SQLite and sync with `GET /sync/pull` and `POST /sync/push` (see Sync). Always send a stable `clientId` (the local id), so retries never create duplicates.
6. **Timeouts**: on Render's free plan the server sleeps after 15 minutes of no traffic, and the first request can take 30–60 s. Use a 60 s timeout and show a loading state.
7. **Uploads**: images are `multipart/form-data` with field name `image`. Backup snapshot uploads send the raw file body with `Content-Type: application/gzip` (or `application/json`).

## Conventions

| Topic | Rule |
| --- | --- |
| Auth | `Authorization: Bearer <JWT>`. Tokens issued before a password change or reset are rejected with `401 TOKEN_REVOKED`. |
| Access levels | **Public**: no token. **Auth**: any valid token. **POS**: valid token plus an active license (see below). **Admin**: token with `role: "admin"`. |
| License gate (POS) | `402 LICENSE_EXPIRED`, `403 ACCOUNT_SUSPENDED`. Optional header `x-device-time: <ISO>`: if it differs from server time by more than 24 h, the server returns `409 CLOCK_TAMPERED`. Admins bypass the gate. |
| Pagination | `?limit=` (default 50, max 200 unless stated) and `?cursor=` (opaque string from `nextCursor`). The response is `{ items, nextCursor }`, where `nextCursor: null` means this is the last page. Add `?withCount=true` to also get `total`. |
| IDs | Wherever a path has `:id`, you can pass the server id (Mongo ObjectId) **or** the mobile `clientId`. Sales also accept the `billNumber`. |
| Idempotency | Writes keyed by `clientId` (alias `id`) are upserts, so resending the same `clientId` never creates a duplicate. |
| Field names | camelCase and the mobile snake_case aliases are both accepted (`customer_name`, `tax_rate`, `payment_mode`…). Unknown fields are ignored. |
| Dates | ISO-8601. Report and sales `from`/`to` accept `YYYY-MM-DD`, interpreted in IST (+05:30) unless `tzOffsetMinutes` is given. |
| CORS | Native apps (no `Origin`) and the desktop app (`tauri://localhost`, `http(s)://tauri.localhost`) are always allowed; browsers need their origin in `CORS_ORIGIN`. Optional header `x-platform: desktop\|mobile`. |
| Body limit | 5 MB JSON (`JSON_LIMIT`). Backup uploads use their own limit (`BACKUP_UPLOAD_LIMIT`, default 50 MB). Exceeding a limit returns `413 PAYLOAD_TOO_LARGE`. |
| Rate limits | `/auth/*` 50 requests per 15 min per IP, `POST /payments/requests` 10 per 15 min, webhook 300 per 15 min. Exceeding a limit returns `429 RATE_LIMITED`. |
| Compression | gzip for responses over 1 KB. |

### Tax units (important)

| Where | Unit | Example |
| --- | --- | --- |
| `Product.taxRate` | **percent** 0–100 | `5` = 5 % |
| `ShopProfile.taxRate`, sale `taxRate`, sale item `taxRate`, mobile `Bill`/`BillItem.taxRate` | **decimal** 0–1 | `0.05` = 5 % |

Sale math (same as the mobile app): `subtotal = Σ price×qty`. The discount is clamped to the subtotal. `factor = (subtotal − discount) / subtotal`. Each item is taxed on its discounted value at `item.taxRate ?? product.taxRate/100 ?? bill taxRate`. `grandTotal = subtotal − discount + tax + packaging`, and packaging is taxed only when `chargesTaxExcluded` is false.

`taxInclusive`: when true, tax is **extracted** from the prices instead of added. **`ShopProfile.taxInclusive` defaults to `true`**, but the mobile app always calculates exclusively. Set it to `false` on the shop, or send `taxInclusive: false` per sale, to match mobile totals. Mobile `Bill` objects stored on tables or held orders are treated as exclusive unless `bill.taxInclusive === true`.

If you send `grandTotal` and it differs from the server's result by 0.05 or more, the server rejects the sale with `409 TOTAL_MISMATCH` and puts the server figures in `details`.

---

## Health and config

| Method & path | Access | Notes |
| --- | --- | --- |
| `GET /health` | Public | `{ db: "up"\|"down", uptime, serverTime }` |
| `GET /config/app-control` | Public | Prices (INR + USD), `admin_upi_id`, `min_app_version`, `force_update`, notices, `default_trial_days`… Cached for 60 s. |

## Auth `/auth`

| Method & path | Access | Body → data |
| --- | --- | --- |
| `POST /register` | Public | `{ name, email, password (≥6), shopName? }` → `201 { requiresVerification: true, email }`. An OTP is emailed. |
| `POST /verify-otp` | Public | `{ email, otp }` → `{ token, user }` |
| `POST /resend-otp` | Public | `{ email }` → `{ email }`. Can be called again after 60 s (`429 OTP_RECENTLY_SENT`). |
| `POST /login` | Public | `{ email, password }` → `{ token, user }` or `{ requiresVerification: true, email }` |
| `POST /google` | Public | `{ credential \| idToken }` → `{ token, user }`. `GOOGLE_CLIENT_ID` can be a comma-separated list. |
| `POST /forgot-password` | Public | `{ email }` → `{ email }`. Always succeeds, so callers cannot discover which emails have accounts. |
| `POST /reset-password` | Public | `{ email, otp, newPassword }` → `{ reset: true }` |
| `POST /change-password` | Auth | `{ currentPassword, newPassword }` → `{ token }`. Old tokens are revoked. |
| `GET /me` | Auth | `{ id, name, email, role, avatar, isVerified }` |
| `DELETE /account` (or `POST /account/delete`) | Auth | **Permanently** deletes the account and all shop data (Play Store in-app deletion). Re-authentication is required: `{ password }` for password accounts, `{ credential }` (a fresh Google ID token for the same account) for Google accounts. Without either → `400 REAUTH_REQUIRED` with `details.method: "password"\|"google"`. Wrong password → `401 INVALID_CREDENTIALS`; a different Google account → `401 INVALID_GOOGLE_TOKEN`. Admins → `403 FORBIDDEN`. → `{ deleted: true, userId, removed: { products, sales, khataEntries, backups }, trialClaimKept: true }`. All existing tokens stop working. The email can register again but gets no second free trial. Use `POST /license/deletion-request` instead for the 30-day scheduled deletion. |

`user` = `{ id, name, email, role, avatar, isVerified }`.

## License `/license` (Auth, never license-gated)

| Method & path | Body → data |
| --- | --- |
| `GET /me` | Mobile `UserLicense` map: `uid, email, owner_name, shop_name, phone_number, plan_type (trial\|monthly\|yearly\|lifetime), is_active, trial_days, subscription_expires_at, country_code, app_version, personal_notice, deletion_scheduled_for, created_at, serverTime`. A license (with trial) is created on first call. |
| `POST /ping` | `{ app_version?, country_code? }` → `{ is_active, plan_type, subscription_expires_at, serverTime }`. `country_code` is stored only once and never overwritten. |
| `PUT /profile` | `{ owner_name?, shop_name?, phone_number? }` → license. Plan, expiry, country and audit fields are ignored. |
| `POST /deletion-request` | `{ reason? }` → license (deletion scheduled in 30 days) |
| `POST /deletion-cancel` | → license |

The trial is granted **once per email** (tracked by `TrialClaim`, which survives account purges and self-deletion). A re-registered email gets `trial_days: 0`.

## Payments `/payments` (Auth)

| Method & path | Body → data |
| --- | --- |
| `POST /requests` | `{ plan_type (monthly\|yearly\|lifetime), plan_title, currency, amount, payment_method, txn_reference, country_code? }` → `201` request (`status: "pending"`). `400 INVALID_TXN_REF` (needs ≥ 6 alphanumerics), `409 DUPLICATE_TXN_REF` (the reference is normalized, so spacing and dashes do not make it unique). |
| `GET /requests/latest` | Latest request or `null` |
| `GET /requests/me` | `{ items, nextCursor }` (default 20, max 100) |

## Shop `/shop` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /profile?omitLogo=true` | Full `ShopProfile`. Leave out `omitLogo` to receive `logoBase64`. |
| `PUT /profile` | Partial update. Accepts the mobile keys (`taxId`→`gstNumber`, `paperWidth`/`paper_size`→`paperSize`, 0/1 → booleans). `taxRate` is a decimal from 0 to 1. `logoBase64` must be PNG, JPEG, WEBP or GIF, 1.5 MB max. The response never includes the logo. Fields: name, address, phone, email, gstNumber, fssaiNumber, upiId, taxRate, taxInclusive, chargesTaxExcluded, packagingCharge, currencySymbol, paperSize (58mm\|80mm), receiptTemplate, footerText, show* toggles, stockPolicy (block\|warn), useLocalTimezone, UrbanPiper settings (`swiggyEnabled`, `zomatoEnabled`, `urbanPiperLocationId`…). |

## Categories `/categories` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /?includeDeleted=true` | `{ categories: [...], subcategories: [...] }` |
| `POST /` | `{ name }` creates a category. `{ name, categoryName }` creates a subcategory. Both are upserts. |
| `DELETE /:name?deactivate=true` | Soft-deletes the category and its subcategories. Like the mobile app, its **products are deleted** unless `deactivate=true`, in which case they are set inactive. Returns `{ productsAffected }`. |
| `DELETE /sub/:categoryName/:name?deactivate=true` | Same rule for a subcategory. |

## Products `/products` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /` | Query: `search, category, subCategory, includeInactive, lowStock, includeImages, limit, cursor, withCount, sync` (`sync=true` raises the max to 1000). Sorted by name. **`imageBase64` is omitted unless `includeImages=true`**. Use `hasImage` to know whether a product has one. |
| `GET /categories` | Legacy: distinct product category names |
| `GET /lookup?code=` | Matches barcode, SKU, variant barcode or clientId → `{ product, variantId }`, or `null` if nothing matches |
| `GET /:id` | Single product, image included |
| `POST /upsert` | Product body (below) → product + `created` (201 when new). Partial when updating by `id`/`clientId`. |
| `POST /batch-upsert` | `{ products: [...] }` (max 1000) → `{ inserted, updated, skippedCount, skipped: [{ index, message }] }` (first 50) |
| `POST /delete` | `{ ids: [...] }` (server ids or clientIds) → `{ deleted }`. Also removes stock movements. |
| `POST /active` | `{ ids, isActive }` → `{ updated }` |
| `POST /stock/adjust` | `{ productId, variantId?, changeQty (±), reason (restock\|adjustment\|damage\|return…), note? }` → movement `{ previousStock, newStock, … }`. Applied atomically. |
| `GET /:productId/movements` | `{ items, nextCursor }` |

Product body: `id|clientId, name*, price*, costPrice, mrp, taxRate (percent 0–100), category, subCategory, sku, barcode, unit, stockQty|stockQuantity (null = not tracked), lowStockThreshold (default 5; 0 is kept), trackInventory, isActive, imageBase64, imageUrl, variants: [{ id|clientId, name, price, costPrice, barcode, sku, stockQty }]`. Stock is tracked per variant only when the variant's `stockQty` is a number. Otherwise the product-level stock is used.

## Sales `/sales` (POS)

| Method & path | Notes |
| --- | --- |
| `POST /` | Create, or upsert when `billNumber` or `clientId` already exists. Returns `201` when created, `200` with `created: false` when replayed or edited. |
| `GET /` | Query: `from, to, tzOffsetMinutes, paymentMode` (`credit` matches every credit/due/khata/udhar variant), `orderChannel, search` (bill number, customer name or phone), `includeItems, limit, cursor, withCount`. The list omits `items`, `shop` and the totals breakdown. Each row has `id, clientId, billNumber, date, customerName, customerPhone, grandTotal, paymentMode, itemCount, khataDueAmount, orderChannel, tableOrToken`. |
| `GET /:id` | Full record (id, clientId or billNumber), including `items` and the `shop` snapshot (never the logo) |
| `PATCH /:id/payment` | `{ paymentMode?, splitPayments? }` → sale. The khata debit is re-synced. |
| `DELETE /:id` | Voids the sale: restores stock, deletes its khata debit → `{ id, billNumber, restoredItems }` |
| `DELETE /?confirm=true` | **Clear sales history** (mobile sales summary screen): permanently deletes **all** sales and resets the daily bill counter, so the next bill is `<DD><MM>1`. Khata entries and stock are not touched, same as the app. Without `confirm=true` (query or body `{ "confirm": true }`) → `400 CONFIRM_REQUIRED`. → `{ deleted, billSequenceReset: true }`. Other devices receive `{ entity: "sale", id: "*" }` in `/sync/pull` `deleted`, meaning: delete every local sale up to `deletedAt`. |

Create body:

```json
{
  "clientId": "sale_…", "billNumber": "optional", "date": "ISO",
  "customerName": "", "customerPhone": "",
  "items": [{ "productId": "id|clientId", "variantId": null, "name": "Chai", "variant": null,
              "quantity": 2, "unitPrice": 100, "taxRate": null, "costPrice": null }],
  "discount": 45,                       // or { "kind": "percent"|"flat", "value": 10 }
  "taxRate": 0.10, "taxInclusive": false, "packagingCharge": 0,
  "paymentMode": "Cash|Card|UPI / QR|Split|Credit / Due",
  "splitPayments": [{ "mode": "Cash", "amount": 100 }, { "mode": "Credit", "amount": 131 }],
  "tableOrToken": "Table 3", "orderChannel": "direct|takeaway|swiggy|zomato",
  "tzOffsetMinutes": 330, "grandTotal": 436.5
}
```

- **Bill number**: `<DD><MM><seq>` in shop time (IST by default), with the sequence resetting daily: `19121`, `19122`… Numbers are allocated atomically, and collisions are skipped automatically.
- **Stock**: decremented atomically, per item and in parallel. When stock is insufficient and `stockPolicy` is `block`, the request fails with `409 INSUFFICIENT_STOCK` (`details: [{ name, requested, available }]`) and every decrement is rolled back. With `warn`, the sale goes through and the response includes `stockWarnings`. Editing or replaying a sale applies only the **difference** between the old and new quantities.
- **Split**: the amounts must add up to `grandTotal` (within 0.05), otherwise `400 SPLIT_MISMATCH`.
- **Credit**: when the payment mode (or a split part) is credit/due/khata/udhar, exactly **one** khata debit `{ billNumber, type: "debit", note: "Bill <no>" }` is kept in sync for the credit amount (`khataDueAmount`).

## Khata `/khata` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /summary` | Per customer: `{ customerKey, customerName, customerPhone, totalDebit, totalCredit, dueBalance, entryCount, lastTransactionDate }`, sorted by due balance. Query: `search, onlyDue, withTotals` (adds `totals: { totalDue, customers }`), `limit, cursor`. |
| `GET /entries` | Query: `customerKey \| customerPhone, billNumber, type (debit\|credit), from, to, limit, cursor, sync` |
| `POST /entries` | `{ id\|clientId, customerName*, customerPhone, type: debit\|credit (due→debit, paid→credit), amount (>0), note, billNumber, date }` → `201` (upsert by clientId) |
| `PUT /entries/:id` | Partial update |
| `DELETE /entries/:id` | `{ id }` |

`customerKey` = the phone number when present, otherwise the lowercased name.

## Customers `/customers` (POS)

`GET /`: built from sales in a single aggregation → `{ items: [{ key, name, phone, visits, totalSpent, lastVisit, creditDue }], nextCursor }`. Query: `search, from, to, sort (spent\|recent\|visits), includeWalkIn, withKhata` (default true; `false` skips `creditDue`), `limit, cursor`.

## Tables `/tables` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /?summary=true` | All tables, sorted. With `summary`, the response leaves out `activeBill`, `printedKotQuantities` and `note`, and includes `itemCount` and `total`. |
| `POST /seed-defaults` | Creates `table_1`…`table_8` ("Table N", "Main Hall", 4 seats) if the shop has no tables → `{ created }` |
| `POST /` | `{ id\|clientId, name, section, seats, sortOrder, note }` |
| `GET /:id` | Full table: `activeBill` (mobile `Bill` map, logo stripped), `printedKotQuantities` `{ "<name>::<variant>": qty }`, `kotCount`, `occupiedAt`, `status` |
| `PUT /:id` | Partial. Setting `activeBill` marks the table occupied. `activeBill: null` clears it. |
| `DELETE /:id?force=true` | `409 TABLE_OCCUPIED` unless `force` |
| `POST /:id/kot` | `{ activeBill? }` → `{ kotNumber, items: [{ name, variant, quantity }], tableOrToken }`. Contains only items **not yet printed**. When nothing changed, `kotNumber` is `null` and `items` is `[]`. |
| `POST /merge` | `{ fromId, toId }` (aliases `fromTableId`/`toTableId`) → `{ mode: "merge"\|"shift", from, to }`. A merge sums items and printed KOT quantities and keeps the earlier `occupiedAt`. |
| `POST /:id/settle` | Sale body fields (`paymentMode, splitPayments, discount, customer…`) → `201 { sale, table }`. The table is cleared. |

Concurrent updates from two devices return `409 CONFLICT`. Re-read the table and retry.

## Held orders `/held-orders` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /?includeBill=true` | `{ items: [{ id, clientId, tag, itemCount, estimatedTotal, createdAt }], nextCursor }` |
| `GET /:id` | Includes `bill` |
| `POST /` | `{ id\|clientId, tag, bill }` (the bill can be an object or a JSON string) → `201` (upsert) |
| `DELETE /:id` | `{ id }` |

## Reports `/reports` (POS)

All reports accept `from`/`to` (default: today in IST).

| Method & path | Data |
| --- | --- |
| `GET /overview` | `{ from, to, revenue, bills, avgBill, itemsSold, taxTotal, discountTotal, packagingTotal, creditDue, netSales, costTotal, estimatedProfit, uncostedLines, paymentBreakdown: [{ mode, amount, count }] }`. `estimatedProfit` counts only lines that have a `costPrice`; `uncostedLines` is how many lines don't. |
| `GET /trend?bucket=day\|week\|month` | `{ bucket, points: [{ bucket: "2026-12-19" \| "2026-W51" \| "2026-12", revenue, bills, tax }] }` (`day` buckets are limited to ranges of 400 days) |
| `GET /top-items?limit=10` | `[{ name, variantName, category, quantity, revenue }]` (max 50) |
| `GET /low-stock?limit=` | Tracked products at or below `lowStockThreshold` |

## Upload `/upload` (POS)

`POST /image?folder=products|logos|uploads`: `multipart/form-data` with an `image` field (PNG, JPEG, WEBP or GIF, 5 MB max, checked by magic bytes) → `201 { path, storage: "cloudinary"|"local", publicId?, folder, sizeBytes }`. With Cloudinary configured, `path` is the public `https://res.cloudinary.com/...` URL, stored under `<CLOUDINARY_FOLDER>/<folder>`, and `publicId` is the Cloudinary id. Otherwise `path` is `/uploads/<folder>/<file>`, served by this server. Errors: `400 INVALID_FOLDER`, `400 INVALID_FILE`, `400 MISSING_FILE`, `502 UPLOAD_FAILED` (Cloudinary rejected the upload; nothing is stored).

## Sync `/sync` (POS)

| Method & path | Notes |
| --- | --- |
| `GET /pull?since=<ISO>&limit=500` | `deleted` may contain `{ entity: "sale", id: "*" }` after a "clear sales history" (delete all local sales). Returns `{ products, sales, khata, tables, heldOrders, categories, subcategories, deleted: [{ entity, id, clientId, deletedAt }], syncTime, nextCursor }`. When `nextCursor` is set, call again with `?cursor=` (no `since`). When it is `null`, store `syncTime` as the next `since`. Leave out `since` for a full pull. Max 1000 rows per entity per page. Products never include images. |
| `POST /push` | `{ products, sales\|sales_records, khata\|khata_entries, tables\|dining_tables, heldOrders\|held_orders, stockMovements, deleted: [{ entity, id\|clientId }] }`, max 500 per list, mobile or server shapes → per-entity `{ inserted, updated, failed }`, plus `invalid`, `deleted` and `serverTime`. This is **import mode**: no stock or khata side effects (the device already applied them). |

Multi-device rules for `POST /sync/push` (desktop + mobile working offline on one shop):

- **Stock travels as deltas.** Send `stockMovements: [{ clientId, productId, variantId?, changeQty (±), reason (sale\|restock\|adjustment\|damage\|return\|import\|void), note?, referenceId?, createdAt? }]` (`productId`/`variantId` accept the server id or the device clientId). Each one is applied once per `clientId`, so retries are safe and two devices selling offline never overwrite each other → `stockMovements: { applied, duplicate, skipped (unknown or untracked product), invalid }`. Push a product **without `stockQty`** to edit it without touching its server stock; send `stockQty` only for a new product or a deliberate stock count.
- **Sales are identified by `clientId`.** A new sale whose `billNumber` already belongs to another sale (two devices offline on the same day, or the same `DDMM` a year later) is stored as `<billNumber>-2`, `-3`… and reported in `sales.renamed: [{ clientId, from, billNumber }]`: update the local copy. A sale already on the server keeps its server number on replays.
- Push first, then pull. When applying pulled products, add back the device's own stock movements that are still unpushed.
- Shop profile and categories are not part of `push`: use `PUT /shop/profile` and `POST`/`DELETE /categories` (both appear in `pull`).

## Backup `/backup` (Auth. Write operations also need a license.)

| Method & path | Notes |
| --- | --- |
| `GET /export?gzip=true` | Streams a `Printigo_Full_Backup` (v2) file, compatible with the mobile restore. Gzip is returned as `application/gzip` (`.printigobackup`); otherwise JSON. |
| `GET /snapshots` | `[{ id, name, kind (manual\|auto\|safety), sizeBytes, platform, shopName, productCount, salesCount, khataCount, dueBalance, backupVersion, isPinned, createdAt }]` |
| `GET /snapshots/:id/download?format=json` | Downloads a stored snapshot so the device can restore it **locally** (the app's "download from cloud and restore" flow). Default: gzip `.printigobackup` (`application/gzip`). `format=json` returns the plain `Printigo_Full_Backup` JSON. Works with an expired plan. `404 NOT_FOUND`, `410 BACKUP_FILE_MISSING`. |
| `POST /snapshots?auto=true&pin=true` | Raw body, gzip or JSON (`Content-Type: application/gzip` or `application/json`). Both `Printigo_Full_Backup` and the legacy `NovaPOS_Full_Backup` are accepted. An `auto` upload identical to the latest snapshot (SHA-256 match) returns `200 { skipped: true }`. Otherwise `201 { snapshot, retentionRemoved }`. |
| `PATCH /snapshots/:id/pin` | `{ isPinned? }` (leave it out to toggle) |
| `POST /snapshots/:id/restore` | Replaces the shop's data. A **safety snapshot** is taken first. If the restore fails, the previous data is restored automatically → `422 RESTORE_FAILED` (`details.safetySnapshotId`). `500 RESTORE_ROLLBACK_FAILED` means you need to restore that safety snapshot manually. `410 BACKUP_FILE_MISSING`. |
| `DELETE /snapshots/:id` | `{ id }` |

Storage: with Cloudinary configured, backup files are stored as **private** `raw` files (never publicly reachable) and read back through signed links that expire after 5 minutes. If a Cloudinary upload fails (for example, the file is over the plan's raw-file size limit, 10 MB on the free plan), the backup is kept on the server's disk (`BACKUP_DIR`) instead of being lost. Without Cloudinary, everything goes to `BACKUP_DIR`.

Retention, applied after each upload or restore: the 10 newest snapshots, plus the newest snapshot of each of the last 12 months, plus every pinned snapshot.

## Aggregator `/aggregator` (Swiggy and Zomato via UrbanPiper)

| Method & path | Access | Notes |
| --- | --- | --- |
| `POST /webhook/urbanpiper` | Public + secret | When `URBANPIPER_WEBHOOK_SECRET` is set, send it as header `x-webhook-secret` (or `?secret=`); otherwise `401 INVALID_WEBHOOK_SECRET`. The shop is resolved from the store `merchant_ref_id` (`urbanPiperLocationId`). Delivery is idempotent per (shop, channel, externalOrderId). |
| `GET /orders?status=pending\|accepted\|rejected` | POS | List, never including `rawPayload` |
| `POST /orders/:id/accept` | POS | Creates the sale atomically (`clientId: agg_<id>`) → `{ order, sale }`. A second accept returns `409 ALREADY_PROCESSED`. |
| `POST /orders/:id/reject` | POS | Only pending orders can be rejected, otherwise `404` |
| `POST /simulate` | POS | `{ channel: swiggy\|zomato }` creates a test order |

## Admin `/admin` (Admin)

| Method & path | Notes |
| --- | --- |
| `GET /stats` | `{ totalUsers, activePaid, trial, expiringSoon, pendingPayments, pendingDeletions, serverTime }` |
| `GET /users` | Query: `search, plan_type, is_active, country_code, expired, pendingDeletion, limit, cursor`. Never includes `audit_log`. |
| `GET /users/:userId` | `{ user, license (with audit_log), shop, payments }` |
| `PATCH /users/:userId/license` | `{ plan_type?, subscription_expires_at?, extend_days? (±), is_active?, personal_notice?, trial_days? }`. Every change is appended to the audit log. |
| `POST /users/:userId/purge` | Deletes all of the user's data. The `TrialClaim` is kept, and payment requests are kept with personal data scrubbed. Admin accounts cannot be purged (`403 FORBIDDEN`). Uses the same wipe as `DELETE /auth/account`. |
| `GET /payments?status=pending\|approved\|rejected` | `{ items, nextCursor }` |
| `POST /payments/:id/approve` | Extends the license from `max(now, current expiry)`: monthly +30 days, yearly +365 days, lifetime → 2099-12-31. Idempotent: approving again returns `alreadyProcessed: true` without extending twice. |
| `POST /payments/:id/reject` | `{ reason? }`. `409 ALREADY_PROCESSED` if the request is no longer pending. |
| `PUT /config/app-control` | Partial update of the app-control config. Clears the 60 s cache. |
| `GET /deletions` | Users with a scheduled deletion |

## Error codes

`400` VALIDATION_ERROR, CONFIRM_REQUIRED, INVALID_ID, INVALID_CURSOR, INVALID_JSON, INVALID_OTP, OTP_EXPIRED, REAUTH_REQUIRED, ALREADY_VERIFIED, USE_GOOGLE_AUTH, INVALID_IMAGE, INVALID_FILE, INVALID_FOLDER, MISSING_FILE, INVALID_TXN_REF, SPLIT_MISMATCH, RANGE_TOO_LARGE, INVALID_BACKUP, EMPTY_BACKUP
`401` UNAUTHORIZED, INVALID_CREDENTIALS, TOKEN_REVOKED, INVALID_GOOGLE_TOKEN, INVALID_WEBHOOK_SECRET
`402` LICENSE_EXPIRED · `403` FORBIDDEN, ACCOUNT_DISABLED, ACCOUNT_SUSPENDED, CHANNEL_DISABLED, CORS_FORBIDDEN · `404` NOT_FOUND, SHOP_NOT_FOUND · `410` BACKUP_FILE_MISSING
`409` DUPLICATE_ENTRY, DUPLICATE_TXN_REF, CONFLICT, CLOCK_TAMPERED, INSUFFICIENT_STOCK, TOTAL_MISMATCH, TABLE_EMPTY, TABLE_OCCUPIED, ALREADY_PROCESSED
`413` PAYLOAD_TOO_LARGE, IMAGE_TOO_LARGE · `422` RESTORE_FAILED · `429` RATE_LIMITED, OTP_RECENTLY_SENT · `500` INTERNAL, GOOGLE_NOT_CONFIGURED, RESTORE_ROLLBACK_FAILED · `502` EMAIL_SEND_FAILED, UPLOAD_FAILED

## Scripts

| Command | Purpose |
| --- | --- |
| `npm start` / `npm run dev` | Run the server, or run it with watch mode |
| `npm run seed` | Creates the demo admin `admin@printigo.local / admin1234` and the owner `demo@printigo.local / demo1234`, with a yearly license, products, tables and sample sales. Idempotent. |
| `npm run migrate:legacy` then `npm run sync-indexes` | One-time upgrade of data written by the old backend |
| `npm test` | Runs both suites below |
| `npm run test:smoke` | 60 end-to-end checks against an in-memory MongoDB (never touches `DATABASE_URI` or a real Cloudinary account) |
| `npm run test:cloudinary` | 8 checks of the Cloudinary integration (real SDK, local HTTPS mock of the Cloudinary API; needs `openssl`) |
