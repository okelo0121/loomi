# Loomi — Phase-by-Phase Implementation Plan (`IMPLEMENTATION_PLAN.md`)

**Project:** Loomi — Zero-DM Localized Fashion Storefront  
**Workspace:** `C:\Users\PC\Desktop\projects\loomi`  
**Stack:** TanStack Start (`@tanstack/react-start` + `@tanstack/react-router` + Vite + Nitro) · React 19 · TypeScript (`strict: true`) · Tailwind CSS v4 (`@tailwindcss/vite`) · PostgreSQL + Drizzle ORM (`pg` / `@electric-sql/pglite` fallback) · Redis + BullMQ (`ioredis` + `bullmq` / atomic in-memory TTL + delayed-queue fallback) · Cloudflare Stream · IntaSend · Africa's Talking.

---

## 0. Cross-Cutting Engineering & Platform Constraints

### 0.1 Windows Shell & `.cmd` Wrapper Mandate
On this Windows host, PowerShell `.ps1` shims (`npm.ps1`, `pnpm.ps1`, `npx.ps1`) are blocked by execution policy (`PSSecurityException`). Every shell command MUST use `.cmd` wrappers or `cmd /c`:
- `pnpm.cmd install`, `pnpm.cmd exec tsc --noEmit`, `pnpm.cmd exec vitest run`, `pnpm.cmd build`
- `npm.cmd ...`, `npx.cmd ...`
- Network package installation (`pnpm.cmd install`) and optional Docker commands require `BypassSandbox: true`.

### 0.2 Strict Sequential Phase Gate (`tsc --noEmit` = 0 Errors)
Per Requirement R1 and Acceptance Criteria:
- **No phase may start until the preceding phase compiles cleanly with ZERO TypeScript errors:**
  ```powershell
  pnpm.cmd exec tsc --noEmit
  ```
  Exit code MUST be `0` at the end of Phases 1, 2, 3, 4, and 5 before advancing.
- Every phase also runs relevant Vitest unit/integration checks before sign-off.

### 0.3 Dual-Mode Database Strategy (`pg` vs. `@electric-sql/pglite`)
Local PostgreSQL (`5432`) and Docker daemon are not running in the default environment. To ensure real PostgreSQL SQL semantics both in production and in zero-dependency local dev/CI:
1. `src/db/schema.ts` is written once using `drizzle-orm/pg-core` (`pgTable`, `text`, `integer`, `boolean`, `timestamp`, `jsonb`, `uuid`).
2. `src/db/index.ts` selects the driver by environment:
   - **`DATABASE_URL` set** (and not `pglite://`): connects via `pg.Pool` + `drizzle-orm/node-postgres`.
   - **`DATABASE_URL` absent**: falls back to `@electric-sql/pglite` + `drizzle-orm/pglite` — using in-memory `new PGlite()` during `VITEST` / `NODE_ENV=test` and persistent `.data/pglite` during `vite dev`.
3. `src/db/bootstrap.ts` ensures tables exist idempotently (via `drizzle-kit/api` `pushSchema` or idempotent DDL statements matching `src/db/schema.ts`) on local/test startup, while `docker-compose.yml` + `drizzle.config.ts` support real PostgreSQL migrations in containerized/production deployments.

### 0.4 Dual-Mode Redis & BullMQ Strategy (Why `ioredis-mock` Is Avoided)
- **Why `ioredis-mock` is explicitly avoided:** BullMQ relies heavily on custom Lua scripts (`defineCommand`, `EVAL`, `EVALSHA`, stream/key commands). `ioredis-mock` does not reliably execute BullMQ's Lua scripts, causing `ERR unknown command` / `EVALSHA` crashes and flaky test hangs.
- **Solution:**
  1. **Real Mode (`REDIS_URL` configured):**
     - `src/server/redis.ts` connects via `ioredis` (`maxRetriesPerRequest: null`) using atomic `SET key value PX ttl NX` and Lua script compare-and-delete unlock.
     - `src/server/queue.ts` instantiates real BullMQ `Queue('loomi-escrow', { connection })` and `Worker('loomi-escrow', processor, { connection })`.
  2. **Local/Test Fallback Mode (`REDIS_URL` absent):**
     - `src/server/redis.ts` uses an in-process `MemoryLockStore` (`Map<string, { value: string; expiresAt: number }>`) implementing the exact same atomic interface (`acquireStockLock`, `countActiveStockLocks`, `releaseStockLock`, `getIdempotency`, `setIdempotency`, `setOtp`, `verifyOtp`) with injectable clock support (`now()`) so Vitest can deterministically test 5-minute TTL expiration and concurrent race conditions without sleeps.
     - `src/server/queue.ts` uses an in-process `MemoryEscrowQueue` (`Map<string, NodeJS.Timeout>` + job state map) backed by the exact same pure `processEscrowRelease(orderId, deps)` function in `src/server/escrow-processor.ts` that BullMQ's `Worker` invokes.

### 0.5 Modern TanStack Start Conventions
- Vite plugin configuration (`vite.config.ts`):
  ```ts
  import { defineConfig } from 'vite'
  import tailwindcss from '@tailwindcss/vite'
  import tsConfigPaths from 'vite-tsconfig-paths'
  import { tanstackStart } from '@tanstack/react-start/plugin/vite'
  import viteReact from '@vitejs/plugin-react'
  import { nitro } from 'nitro/vite'
  ```
- API & Webhook routes (`src/routes/api/*.ts`): `createFileRoute('/api/...')({ server: { handlers: { GET, POST } } })` returning standard Web `Response.json(...)`.
- Route precedence: static routes (`/`, `/track`, `/studio/*`, `/buy/$slug`, `/t/$token`, `/api/*`) automatically take precedence over root-level `src/routes/$handle.tsx`.
- Playwright E2E config (`playwright.config.ts`): supports installed system Chrome (`channel: 'chrome'`) / Edge (`channel: 'msedge'`) when `%LOCALAPPDATA%\ms-playwright` Chromium is absent.

---

## Phase 1 — Project Scaffold, Drizzle Schema (`src/db/schema.ts`), Seed & Business Rules

**Requirements Covered:** R1, R2, Acceptance Criteria (Schema, Seed & Core Business Logic)

### 1.1 Files to Create
- `package.json`, `tsconfig.json`, `vite.config.ts`, `drizzle.config.ts`, `vitest.config.ts`, `docker-compose.yml`, `.env.example`, `.gitignore`
- `src/styles.css`, `src/router.tsx`, `src/routes/__root.tsx`
- `src/lib/env.ts` — Typed environment configuration & provider mode detection (`pg` vs `pglite`, `redis` vs `memory`, IntaSend, Africa's Talking, Cloudflare Stream, Storage, `LOOMI_FX_KES_PER_USD`, `ESCROW_RELEASE_DELAY_MS`).
- `src/lib/business-rules.ts` — Pure integer split math, delivery fee catalog, missed-pickup refund math, KES/USD FX helpers, MSISDN/bank/USDC payout validation, withdrawal threshold checks.
- `src/db/schema.ts` — All 6 PostgreSQL tables + relations + exported shared TypeScript types.
- `src/db/index.ts` — Dual-mode Drizzle client (`pg` / `@electric-sql/pglite`).
- `src/db/bootstrap.ts` — Idempotent schema initializer for local/PGlite & test runs.
- `src/db/seed.ts` — Deterministic seed data (brands, stylists, `both` creators, products with `allow_stylist_tagging` true/false, vertical HLS/MP4 videos, `video_tags`, and sample orders for E2E/dev).
- `tests/unit/business-rules.test.ts`, `tests/unit/schema-seed.test.ts`

### 1.2 Exact Database Schema (`src/db/schema.ts`)
All 6 tables use `pgTable` from `drizzle-orm/pg-core`:

1. **`creators`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `handle`: `text('handle').notNull().unique()` (lowercase normalized handle, e.g. `'amara'`, `'zuri'`)
   - `phone`: `text('phone')`
   - `email`: `text('email')`
   - `role`: `text('role').$type<'brand' | 'stylist' | 'both'>().notNull().default('brand')`
   - `payout_method`: `text('payout_method').$type<'mpesa' | 'bank' | 'usdc'>().notNull().default('mpesa')`
   - `payout_destination`: `text('payout_destination')`
   - `pickup_locker_id`: `text('pickup_locker_id')`
   - `fit_note`: `text('fit_note')`
   - `avatar_url`: `text('avatar_url')` *(nullable display helper)*
   - `created_at`: `timestamp('created_at', { withTimezone: true }).defaultNow().notNull()`

2. **`products`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `brand_id`: `uuid('brand_id').notNull().references(() => creators.id, { onDelete: 'cascade' })`
   - `slug`: `text('slug').notNull().unique()`
   - `title`: `text('title').notNull()`
   - `price_kes`: `integer('price_kes').notNull()`
   - `price_usd`: `integer('price_usd').notNull()` *(integer USD cents)*
   - `sizes_json`: `jsonb('sizes_json').$type<string[]>().notNull().default(['S', 'M', 'L'])`
   - `stock_count`: `integer('stock_count').notNull().default(0)`
   - `allow_stylist_tagging`: `boolean('allow_stylist_tagging').notNull().default(true)`
   - `stylist_commission_pct`: `integer('stylist_commission_pct').notNull().default(10)`
   - `image_url`: `text('image_url')` *(nullable thumbnail for cards)*
   - `created_at`: `timestamp('created_at', { withTimezone: true }).defaultNow().notNull()`

3. **`videos`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `creator_id`: `uuid('creator_id').notNull().references(() => creators.id, { onDelete: 'cascade' })`
   - `stream_uid`: `text('stream_uid').notNull()`
   - `hls_url`: `text('hls_url').notNull()`
   - `caption`: `text('caption').notNull().default('')`
   - `created_at`: `timestamp('created_at', { withTimezone: true }).defaultNow().notNull()`

4. **`video_tags`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `video_id`: `uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' })`
   - `product_id`: `uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' })`
   - `timestamp_sec`: `integer('timestamp_sec').notNull().default(0)`

5. **`orders`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `ref_code`: `text('ref_code').notNull().unique()` *(prefix `'LM-'`, e.g., `'LM-849201'`)*
   - `tracking_token`: `text('tracking_token').notNull().unique()`
   - `buyer_phone`: `text('buyer_phone').notNull()`
   - `buyer_location`: `text('buyer_location').notNull()`
   - `rail`: `text('rail').$type<'mpesa_kes' | 'card_usd'>().notNull()`
   - `delivery_method`: `text('delivery_method').$type<'pickup_mtaani' | 'same_day_rider' | 'dhl_diaspora'>().notNull()`
   - `delivery_fee`: `integer('delivery_fee').notNull()`
   - `item_total`: `integer('item_total').notNull()`
   - `status`: `text('status').$type<'PENDING_PAY' | 'PAID_IN_ESCROW' | 'DISPATCHED' | 'DELIVERED' | 'DISPUTED' | 'RELEASED' | 'RETURNED_TO_SELLER' | 'REFUNDED'>().notNull().default('PENDING_PAY')`
   - `delivered_at`: `timestamp('delivered_at', { withTimezone: true })`
   - `created_at`: `timestamp('created_at', { withTimezone: true }).defaultNow().notNull()`
   - *(Audit & Relational Columns)*: `product_id` (`uuid` fk `products.id`), `stylist_id` (nullable `uuid` fk `creators.id`), `selected_size` (`text`), `idempotency_key` (nullable unique `text`), `intasend_invoice_id` (nullable `text`), `dispute_reason` (nullable `text`), `dispute_photo_url` (nullable `text`)

6. **`ledger_entries`**
   - `id`: `uuid('id').defaultRandom().primaryKey()`
   - `order_id`: `uuid('order_id').references(() => orders.id, { onDelete: 'cascade' })` *(nullable only for creator `WITHDRAWAL` entries or linked to representative order)*
   - `recipient_id`: `uuid('recipient_id').references(() => creators.id, { onDelete: 'set null' })` *(nullable for `ESCROW_HOLD`, `PLATFORM_FEE`, `REFUND`)*
   - `entry_type`: `text('entry_type').$type<'ESCROW_HOLD' | 'BRAND_SPLIT' | 'STYLIST_SPLIT' | 'PLATFORM_FEE' | 'WITHDRAWAL' | 'REFUND'>().notNull()`
   - `amount`: `integer('amount').notNull()`
   - `currency`: `text('currency').$type<'KES' | 'USD'>().notNull()`
   - `status`: `text('status').$type<'PENDING' | 'AVAILABLE' | 'PAID_OUT'>().notNull()`
   - `created_at`: `timestamp('created_at', { withTimezone: true }).defaultNow().notNull()`

7. **Exported Shared TypeScript Types**:
   - Row select & insert types (`Creator`, `NewCreator`, `Product`, `NewProduct`, `Video`, `NewVideo`, `VideoTag`, `NewVideoTag`, `Order`, `NewOrder`, `LedgerEntry`, `NewLedgerEntry`)
   - Enum/union types (`CreatorRole`, `PayoutMethod`, `PaymentRail`, `DeliveryMethod`, `OrderStatus`, `LedgerEntryType`, `Currency`, `LedgerStatus`).

### 1.3 Phase 1 Verification Gate
- `pnpm.cmd install` succeeds (`BypassSandbox: true`).
- `pnpm.cmd exec tsc --noEmit` exits `0` with zero errors.
- `pnpm.cmd exec vitest run tests/unit/business-rules.test.ts tests/unit/schema-seed.test.ts` passes.

---

## Phase 2 — Public Mobile Lookbook & Slide-Up Bottom Sheet

**Requirements Covered:** R3 (3.1, 3.2, 3.3), Acceptance Criteria (Lookbook & `/buy/:slug` UI)

### 2.1 Files to Create
- `src/components/VideoLookbook.tsx`:
  - Full-screen `9:16` vertical container (`h-[100dvh]`, snap-scroll vertical feed `snap-y snap-mandatory`) tuned for Instagram/TikTok in-app WebViews (`playsInline`, `webkit-playsinline`, tap-to-mute/unmute, resilient `hls.js` + native `<video>` HLS/MP4 fallback).
  - Creator header overlay: creator avatar, `@handle` badge, and `fit_note` pill.
  - Bottom floating `"Shop Look"` pill button (plus tagged item count badge) that opens `CheckoutSheet` **in-place without any page reload**.
- `src/components/CheckoutSheet.tsx`:
  - Smooth CSS-transition slide-up bottom sheet covering **72% of viewport height (`h-[72dvh]`)** with backdrop dismiss and zero route reload.
  - **Tagged Item Cards**: renders tagged products; when `video.creator_id !== product.brand_id`, displays exact attribution badge `"Fulfilled by [Brand] · Styled by @[Stylist]"`.
  - **Size Pills**: interactive selection from `product.sizes_json` (`XS`..`XL` etc.), showing remaining stock badge (`stock_count`).
  - **Delivery Method Selector**: `Pickup Mtaani Locker` (`KES 200` / `$2.00`), `Same-Day Rider` (`KES 450` / `$4.00`), `DHL Diaspora` (`KES 4,500` / `$35.00`).
  - **Dual-Rail Toggle**: `M-Pesa (KES)` vs `Diaspora Card (USD)` dynamically updating item price, delivery fee, and total via `src/lib/business-rules.ts`.
  - **Guest-Only Checkout Inputs**: `buyer_location` (pickup locker or delivery address) + `buyer_phone` (M-Pesa / WhatsApp notification phone) — **zero buyer account signup / password fields**.
  - Phase 2 submission handler calls `onSubmitCheckout` (wired to live `POST /api/checkout` + `StkStatusPoller.tsx` in Phase 4).
- `src/routes/$handle.tsx` (`loomi.shop/@handle` & `/handle`):
  - Normalizes `params.handle.replace(/^@/, '').toLowerCase()`.
  - Server loader queries Drizzle DB (`creators`, `videos`, `video_tags`, `products`, brand creator info); returns 404 UI if handle not found.
  - Renders `VideoLookbook` + `CheckoutSheet`.
- `src/routes/buy.$slug.tsx` (`loomi.shop/buy/:slug`):
  - Server loader fetches product by `slug` + brand info (+ optional `?video=` / `?stylist=` attribution).
  - Renders product backdrop + **`CheckoutSheet` immediately open (`initialOpen={true}`) with that single product pre-selected**.

### 2.2 Phase 2 Verification Gate
- `pnpm.cmd exec tsc --noEmit` exits `0`.
- Component/route loader tests verify `/@handle` normalization, `"Fulfilled by [Brand] · Styled by @[Stylist]"` attribution logic, 72dvh sheet behavior, dual-rail price switching, and `/buy/:slug` pre-opened sheet state.

---

## Phase 3 — Creator Onboarding, Tagging Studio & Escrow Wallet

**Requirements Covered:** R4 (4.1, 4.2, 4.3)

### 3.1 Auth, Session & Provider Foundations
- `src/server/providers/africas-talking.ts`:
  - Real Africa's Talking REST client (`https://api.africastalking.com/version1/messaging`) when `AT_USERNAME` & `AT_API_KEY` are set; deterministic inspectable outbox (`smsOutbox`) when absent.
- `src/server/providers/cloudflare-stream.ts`:
  - Real Cloudflare Stream `POST /accounts/{accountId}/stream/direct_upload` when `CLOUDFLARE_ACCOUNT_ID` & `CLOUDFLARE_STREAM_TOKEN` are set; local upload simulator (`/api/uploads/mock-stream/:uid`) returning playable sample HLS/MP4 URLs when absent.
- `src/server/auth.ts`:
  - Signed HMAC-SHA256 HTTP-only cookie (`loomi_session`) storing `{ creatorId, handle }`.
  - Phone OTP generation/verification (uses `redis.ts` / memory store with deterministic test/dev OTP visibility in local mode) and Google OAuth helper (real OAuth when `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` set; deterministic local dev Google sign-in fallback when absent).

### 3.2 API Routes (Phase 3)
- `POST /api/auth/otp` (`src/routes/api/auth.otp.ts`): Send 6-digit OTP to phone or verify OTP + set `loomi_session` cookie.
- `GET|POST /api/auth/google` (`src/routes/api/auth.google.ts`): Google OAuth callback / local dev Google sign-in flow.
- `GET /api/auth/session` (`src/routes/api/auth.session.ts`): Returns current authenticated creator session or `null`.
- `GET|POST /api/studio/profile` (`src/routes/api/studio.profile.ts`): Claim/update unique `@handle`, `role` (`'brand' | 'stylist' | 'both'`), `payout_method`, `payout_destination`, `pickup_locker_id`, `fit_note`. Rejects duplicate `@handle` with `409 Conflict`.
- `POST /api/studio/upload-url` (`src/routes/api/studio.upload-url.ts`): Issues Cloudflare Stream direct upload signed URL (`{ uid, uploadURL, hlsUrl }`).
- `GET|POST /api/studio/products` (`src/routes/api/studio.products.ts`):
  - `GET ?q=...&taggable=true`: Searches creator's own SKUs or partner brand SKUs where `allow_stylist_tagging = true`.
  - `POST`: Creates a new SKU owned by authenticated creator (`title`, `slug`, `price_kes`, optional `price_usd`, `sizes_json`, `stock_count`, `allow_stylist_tagging`, `stylist_commission_pct`).
- `POST /api/studio/videos` (`src/routes/api/studio.videos.ts`): Persists uploaded video (`stream_uid`, `hls_url`, `caption`) and `video_tags` (`product_id`, `timestamp_sec`), enforcing `product.allow_stylist_tagging === true` when `product.brand_id !== creator.id`.
- `GET /api/studio/wallet` (`src/routes/api/studio.wallet.ts`): Returns separated `KES` and `USD` `pendingEscrow` vs `availableBalance` + recent `ledger_entries`.
- `POST /api/studio/withdraw` (`src/routes/api/studio.withdraw.ts`): Validates min thresholds (`KES 500` / `$10.00`), destination format, available balance, idempotency key; inserts `WITHDRAWAL` and invokes IntaSend payout.

### 3.3 Studio UI Routes
- `src/routes/studio/settings.tsx`: 60-second Phone OTP / Google sign-in + onboarding form to claim `@handle` (pre-fills `?handle=` from landing page), pick role (`Brand` / `Stylist` / `Both`), configure M-Pesa / Bank / USDC payout destination, default Pickup Mtaani locker, and `fit_note`.
- `src/routes/studio/upload.tsx`: Direct phone video upload via Cloudflare Stream signed URL + tab/panel to create own SKUs and search & tag partner brand SKUs (`allow_stylist_tagging = true`) with `timestamp_sec`.
- `src/routes/studio/index.tsx`: Loomi Wallet dashboard clearly separating **`Pending Escrow`** (in transit / 48h hold) from **`Available Balance`** (cleared for withdrawal) per currency (`KES` & `USD`), plus one-tap withdrawal modal & ledger table.

### 3.4 Phase 3 Verification Gate
- `pnpm.cmd exec tsc --noEmit` exits `0`.
- Integration tests verify OTP onboarding, unique `@handle` claim, `allow_stylist_tagging = false` enforcement on cross-brand tagging, and `Pending Escrow` vs `Available Balance` wallet math.

---

## Phase 4 — IntaSend M-Pesa STK Push, Redis Locking, Webhooks & 48h Escrow Worker

**Requirements Covered:** R5 (5.1, 5.2, 5.3), Acceptance Criteria (Concurrency, Webhooks, Escrow, Returns)

### 4.1 Core Server Modules
- `src/server/redis.ts`:
  - Dual-mode (`ioredis` when `REDIS_URL` present; atomic `MemoryLockStore` when absent — no `ioredis-mock`).
  - Methods:
    - `acquireStockLock(productId, reservationId, ttlSec = 300)`
    - `countActiveStockLocks(productId)`
    - `releaseStockLock(productId, reservationId)`
    - `getIdempotency(scope, key)` / `setIdempotency(scope, key, payload, ttlSec)`
    - `setOtp(phone, code, ttlSec)` / `verifyOtp(phone, code)`
- `src/server/providers/intasend.ts`:
  - Real IntaSend API (`https://api.intasend.com/api/v1/`) when `INTASEND_PUBLISHABLE_KEY` & `INTASEND_SECRET_KEY` are set; deterministic local simulator when absent.
  - `initiateStkPush({ amountKes, phone, orderRef })` -> uses narrative **`LOOMI ESCROW`**.
  - `initiateCardCheckout({ amountUsdCents, orderRef, redirectUrl })`.
  - `initiateB2CRefundOrPayout({ amount, currency, destination, method, reference })`.
  - `verifyWebhookChallenge(payload)` -> validates `payload.challenge === env.INTASEND_WEBHOOK_CHALLENGE` (using constant-time string comparison).
- `src/server/escrow-processor.ts`:
  - Pure transactional domain handlers shared by BullMQ worker, memory timer, `"Confirm Received"`, and courier webhook:
    - `processEscrowRelease(orderId, opts?)` -> transitions `DELIVERED` (or `PAID_IN_ESCROW`/`DISPATCHED` when `buyerConfirmed: true`) -> `RELEASED`, updates `BRAND_SPLIT`, `STYLIST_SPLIT`, `PLATFORM_FEE` from `PENDING` to `AVAILABLE`, and `ESCROW_HOLD` to `PAID_OUT`. Aborts cleanly if `DISPUTED`, `RETURNED_TO_SELLER`, or `REFUNDED`.
    - `processReturnedToSeller(orderId, { missedPickup, reason })` -> cancels `STYLIST_SPLIT` (and `BRAND_SPLIT`/`PLATFORM_FEE`), restores `+1` stock atomically, calculates missed-pickup deduction (`delivery_fee` deducted when `missedPickup === true`, full `item_total + delivery_fee` otherwise), inserts `REFUND`, triggers IntaSend B2C / card refund, sets `RETURNED_TO_SELLER` -> `REFUNDED`.
- `src/server/queue.ts`:
  - Dual-mode (`bullmq` `Queue` + `Worker` when `REDIS_URL` present; `MemoryEscrowQueue` when absent).
  - `scheduleEscrowRelease(orderId, delayMs = env.ESCROW_RELEASE_DELAY_MS)` (default `172_800_000` ms = 48h).
  - `cancelEscrowRelease(orderId)` (called on `"Confirm Received"`, `"Report Issue"`, and `RETURNED_TO_SELLER`).
- `src/server/providers/courier.ts`:
  - Verifies `x-courier-signature` / `COURIER_WEBHOOK_SECRET` (HMAC-SHA256 or shared secret) with local simulator support.

### 4.2 API & UI Routes (Phase 4)
- `POST /api/checkout` (`src/routes/api/checkout.ts`):
  1. Validates Zod payload (`productId`, `selectedSize`, `deliveryMethod`, `rail`, `buyerPhone`, `buyerLocation`, `idempotencyKey`, optional `stylistId`).
  2. Checks 15-minute idempotency cache (`loomi:idemp:checkout:<key>`); returns cached response if found.
  3. Checks live stock (`product.stock_count - countActiveStockLocks(productId) >= 1`), acquires 5-minute Redis lock (`300s`).
  4. Inserts `orders` row (`ref_code = 'LM-...'`, `tracking_token`, `status = 'PENDING_PAY'`).
  5. Calls IntaSend STK Push (`LOOMI ESCROW`) or Card Checkout; stores idempotency record (`900s`); returns `{ orderRef, trackingToken, status: 'PENDING_PAY', rail, checkoutUrl? }`.
- `GET /api/orders/status` (`src/routes/api/orders.status.ts`):
  - Returns `{ orderRef, status, trackingToken, rail, itemTotal, deliveryFee }` for `StkStatusPoller.tsx`.
- `src/components/StkStatusPoller.tsx`:
  - Embedded in `CheckoutSheet.tsx` once checkout submits; polls `/api/orders/status?ref=LM-...` every 2s, shows `"Check your M-Pesa phone — Payee: LOOMI ESCROW"`, includes a local-mode `"Simulate Payment Success"` helper button when IntaSend is in simulator mode, and transitions seamlessly to tracking link `/t/:trackingToken` upon `PAID_IN_ESCROW`.
- `POST /api/webhooks/intasend` (`src/routes/api/webhooks.intasend.ts`):
  1. Verifies webhook `challenge` (`401` on mismatch).
  2. Inside DB transaction: locks/reads order by `api_ref` / `ref_code`. Idempotent if already `PAID_IN_ESCROW` or later.
  3. On `COMPLETE` state: executes atomic `UPDATE products SET stock_count = stock_count - 1 WHERE id = $1 AND stock_count >= 1` (`409` if race exhausted stock).
  4. Updates order to `PAID_IN_ESCROW`, inserts `ESCROW_HOLD` + `PENDING` `BRAND_SPLIT` / `STYLIST_SPLIT` / `PLATFORM_FEE` via `calculateOrderSplits()`.
  5. Releases Redis stock lock and sends tokenized SMS tracking link (`https://.../t/<tracking_token>`) via Africa's Talking.
- `POST /api/webhooks/courier` (`src/routes/api/webhooks.courier.ts`):
  1. Verifies courier webhook secret/signature (`401` on mismatch).
  2. On `DISPATCHED`: updates order `status = 'DISPATCHED'`.
  3. On `DELIVERED`: sets `status = 'DELIVERED'`, `delivered_at = now()`, queues 48h `scheduleEscrowRelease(order.id)`.
  4. On `RETURNED_TO_SELLER`: calls `processReturnedToSeller(order.id, { missedPickup })`.

### 4.3 Phase 4 Verification Gate
- `pnpm.cmd exec tsc --noEmit` exits `0`.
- Integration tests cover all R5 & Acceptance Criteria backend cases:
  - Checkout idempotency (duplicate submit returns same `orderRef`, single lock)
  - 5-minute Redis stock reservation concurrency (`stock_count = 1`, two concurrent buyers -> 2nd gets `409`; TTL expiry frees reservation)
  - IntaSend webhook invalid challenge rejected (`401`), valid webhook decrements PG stock atomically, inserts `PENDING` splits, dispatches AT SMS containing `/t/<token>`
  - Courier `DELIVERED` schedules 48h release; after 48h (simulated/fast delay), splits move `PENDING -> AVAILABLE`
  - Courier `RETURNED_TO_SELLER` cancels `STYLIST_SPLIT`, restores `+1` stock, deducts `delivery_fee` on `missedPickup: true` (full refund on `false`), triggers B2C refund.

---

## Phase 5 — Guest Tracking (`/t/:token`, `/track`), Landing Page (`/`) & Unified Providers

**Requirements Covered:** R6 (6.1, 6.2, 6.3, 6.4), Acceptance Criteria (Tracking, Landing, E2E)

### 5.1 Files to Create
- `src/server/providers/storage.ts`:
  - Issue photo upload storage: S3/R2-compatible upload when `S3_BUCKET` / `S3_ENDPOINT` configured; local `.data/uploads/issues/` disk storage served via `GET /api/uploads/issues/$filename` when absent.
- `src/routes/api/uploads.issue-photo.ts` & `src/routes/api/uploads.issues.$filename.ts`:
  - Validates MIME type (`image/jpeg`, `image/png`, `image/webp`) and file size (`<= 5 MB`); returns `{ url }`.
- `src/routes/api/orders.$token.confirm.ts`:
  - `POST /api/orders/:token/confirm`: Buyer `"Confirm Received"` -> cancels 48h escrow timer and runs `processEscrowRelease(order.id, { buyerConfirmed: true })`.
- `src/routes/api/orders.$token.dispute.ts`:
  - `POST /api/orders/:token/dispute`: Buyer `"Report Issue"` -> requires non-empty `disputePhotoUrl` (must be uploaded photo URL) + `reason`; sets `order.status = 'DISPUTED'`, saves `dispute_photo_url` & `dispute_reason`, and cancels/pauses 48h release timer.
- `src/routes/t.$token.tsx`:
  - Guest tracking page showing live parcel status timeline (`PAID_IN_ESCROW` -> `DISPATCHED` -> `DELIVERED` -> `RELEASED` / `DISPUTED` / `RETURNED_TO_SELLER` / `REFUNDED`), item & delivery details, `"Confirm Received"` button, and `"Report Issue"` modal requiring photo upload before submission.
- `src/routes/api/track.otp.ts` & `src/routes/track.tsx`:
  - Phone + SMS OTP lookup for buyers who lost their Loomi SMS tracking link. Sends 6-digit OTP via Africa's Talking (with local outbox fallback), verifies OTP, and returns the buyer's matching orders with direct links to `/t/:tracking_token`.
- `src/routes/index.tsx`:
  - Loomi landing page featuring hero headline **`"Turn your Reels into 15-second M-Pesa checkouts"`**, **`"Claim your loomi.shop/@handle"`** interactive input (navigates to `/studio/settings?handle=...`), interactive mobile lookbook preview card, and header navigation link to **`/track`**.
- `playwright.config.ts` + `tests/e2e/*.spec.ts`:
  - Full browser E2E suite verifying all user journeys end-to-end.

### 5.2 Phase 5 Verification Gate
- `pnpm.cmd exec tsc --noEmit` exits `0`.
- `pnpm.cmd exec vitest run` passes 100% of unit & integration tests.
- `pnpm.cmd build` compiles production Nitro + TanStack Start bundle cleanly (`.output/server/index.mjs`).
- `pnpm.cmd exec playwright test` passes 100% of E2E browser journeys.

---

## Verification Checklists (Mapped to R1–R6 & Acceptance Criteria)

### A. Unit & Integration Test Matrix (Vitest)
| Test ID | Requirement | Assertion |
|---|---|---|
| `U-01` | R1.2 / AC | `calculateOrderSplits`: 10% `PLATFORM_FEE`, 0–30% `STYLIST_SPLIT` only when `stylistId !== brandId`, `brandSplit + stylistSplit + platformFee === itemTotal` for odd & even numbers (0 rounding drift). |
| `U-02` | R1.2 / AC | `calculateRefund`: `missedPickup = true` deducts `delivery_fee` (`refund = item_total`); `missedPickup = false` refunds full `item_total + delivery_fee`. |
| `U-03` | R1.2 / AC | `convertUsdCentsToKes` & `deriveDefaultUsdCents`: `LOOMI_FX_KES_PER_USD = 130`; withdrawal validation rejects `< KES 500` / `< $10.00` or `> availableBalance`; zero withdrawal fee. |
| `I-01` | R2 / AC | `src/db/schema.ts` & `seed.ts`: all 6 tables push cleanly into PGlite/Postgres, foreign keys and unique constraints hold, shared TS types match. |
| `I-02` | R5.1 / AC | `POST /api/checkout`: idempotency key prevents duplicate orders/locks; 5-minute (`300s`) Redis lock reserves stock, blocks 2nd buyer when `stock_count = 1`, and releases upon TTL expiry. |
| `I-03` | R5.2 / AC | `POST /api/webhooks/intasend`: rejects invalid `challenge` (`401`); valid webhook decrements `products.stock_count` atomically, sets `PAID_IN_ESCROW`, inserts `PENDING` splits, and writes tokenized `/t/:token` SMS to AT outbox. |
| `I-04` | R5.3 / AC | `POST /api/webhooks/courier` (`DELIVERED`): queues 48h job; expiry promotes `PENDING` splits -> `AVAILABLE` and order -> `RELEASED`. |
| `I-05` | R6.1 / AC | `POST /api/orders/:token/confirm`: immediately releases escrow (`AVAILABLE`, `RELEASED`) and cancels pending 48h job. |
| `I-06` | R6.1 / AC | `POST /api/orders/:token/dispute`: fails (`400`) without uploaded photo; with photo transitions to `DISPUTED` and pauses/blocks 48h release. |
| `I-07` | R5.3 / AC | `POST /api/webhooks/courier` (`RETURNED_TO_SELLER`): cancels `STYLIST_SPLIT`, increments `stock_count + 1`, applies missed-pickup deduction, triggers IntaSend B2C/card refund, sets `REFUNDED`. |
| `I-08` | R4.1–R4.3 | Creator studio APIs: OTP login, unique `@handle` claim, `allow_stylist_tagging` enforcement, separated `KES`/`USD` `Pending Escrow` vs `Available Balance`, and withdrawal debit. |
| `I-09` | R6.2 / R6.4 | Lost-link `/api/track/otp`: sends OTP via AT outbox and verifies OTP to return buyer tracking links; all providers run cleanly with and without credentials. |

### B. End-to-End Browser Test Matrix (Playwright)
| E2E ID | Requirement | Browser Verification Flow |
|---|---|---|
| `E2E-01` | R3.1, R3.2, R3.3 | Navigate to `/@<stylist_handle>`: verify 9:16 vertical player, creator avatar, fit note, `"Shop Look"` pill opens 72% `CheckoutSheet` without page reload, card shows `"Fulfilled by [Brand] · Styled by @[Stylist]"`, size pills, delivery selector, KES/USD toggle, guest-only inputs (no signup). |
| `E2E-02` | R3.3 | Navigate to `/buy/<slug>`: verify `CheckoutSheet` opens immediately on load with that single product pre-selected. |
| `E2E-03` | R5.1, R5.2 | Complete guest checkout on `/@<handle>` -> `StkStatusPoller` renders `LOOMI ESCROW` status -> trigger IntaSend webhook simulator -> redirects/links to `/t/:token` with `PAID_IN_ESCROW`. |
| `E2E-04` | R4.1, R4.2, R4.3 | Visit `/studio/settings` -> complete Phone OTP / Google onboarding, claim `@handle`, set role & M-Pesa payout & pickup locker -> visit `/studio/upload`, request CF Stream upload URL, create own SKU & tag `allow_stylist_tagging = true` partner SKU -> visit `/studio` wallet showing separated `Pending Escrow` vs `Available Balance`. |
| `E2E-05` | R6.1 | On `/t/:token`: verify live parcel status; test `"Report Issue"` validation (requires photo upload) and photo-backed dispute pausing 48h release; on another delivered order, click `"Confirm Received"` and verify immediate `RELEASED` state & creator `Available Balance` update. |
| `E2E-06` | R6.2, R6.3 | Visit `/`: verify `"Turn your Reels into 15-second M-Pesa checkouts"`, `"Claim your loomi.shop/@handle"` input, interactive mobile preview, and header `/track` link; visit `/track` and complete Phone + SMS OTP order lookup. |
