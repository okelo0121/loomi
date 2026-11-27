# Loomi — Full Implementation Walkthrough (Phases 1–5)

**Project:** Loomi — Zero-DM Localized Fashion Storefront  
**Workspace:** `C:\Users\PC\Desktop\projects\loomi`  
**Stack:** TanStack Start (`@tanstack/react-start` + `@tanstack/react-router` + Vite 8 + Nitro) · React 19 · TypeScript (`strict: true`) · Tailwind CSS v4 · PostgreSQL + Drizzle ORM (`pg` / `@electric-sql/pglite`) · Redis + BullMQ (`ioredis` + `bullmq` / atomic in-memory fallback) · Cloudflare Stream · IntaSend · Africa's Talking · S3/R2 Storage · Vitest · Playwright.

All five phases of `docs/IMPLEMENTATION_PLAN.md` and `docs/BUSINESS_RULES.md` are implemented and verified (`tsc --noEmit` 0 errors, `54/54` Vitest tests, production `.output/server/index.mjs` build, and `6/6` Playwright E2E journeys).

---

## Architecture Overview

Every external dependency in Loomi runs in **dual mode** (configured via `src/lib/env.ts`): live production integrations when credentials/URLs are provided, and deterministic, real-semantics local fallbacks when absent so local development, Vitest, and Playwright run with zero external infrastructure.

```mermaid
flowchart LR
    Buyer["Mobile Buyer (IG/TikTok WebView)"] --> Lookbook["/@handle & /buy/:slug"]
    Lookbook --> Checkout["POST /api/checkout"]
    Checkout --> Redis["Redis / MemoryLockStore (5m Stock Lock & 15m Idempotency)"]
    Checkout --> IntaSend["IntaSend STK Push (LOOMI ESCROW) / Card USD"]
    IntaSend --> ISWebhook["POST /api/webhooks/intasend"]
    ISWebhook --> DB["PostgreSQL / PGlite (6 Drizzle Tables)"]
    ISWebhook --> AT["Africa's Talking SMS (/t/:token)"]
    Courier["Courier Webhook"] --> CWebhook["POST /api/webhooks/courier"]
    CWebhook --> Queue["BullMQ / MemoryEscrowQueue (48h Timer)"]
    Queue --> Escrow["processEscrowRelease / processReturnedToSeller"]
    Escrow --> DB
    Buyer --> Track["/t/:token & /track (OTP Lookup)"]
    Track --> Storage["S3/R2 or .data/uploads/issues/"]
    Creator["Brand / Stylist"] --> Studio["/studio, /studio/upload, /studio/settings"]
    Studio --> CF["Cloudflare Stream / Mock Stream"]
    Studio --> Payouts["IntaSend B2C / Bank / USDC"]
```

### Order & Escrow Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAY: POST /api/checkout (5m stock lock)
    PENDING_PAY --> PAID_IN_ESCROW: IntaSend COMPLETE webhook (stock -1, PENDING splits, SMS /t/token)
    PAID_IN_ESCROW --> DISPATCHED: Courier DISPATCHED webhook
    DISPATCHED --> DELIVERED: Courier DELIVERED webhook (schedules 48h timer)
    DELIVERED --> RELEASED: 48h timer expires OR Buyer Confirm Received
    PAID_IN_ESCROW --> RELEASED: Buyer Confirm Received
    DISPATCHED --> RELEASED: Buyer Confirm Received
    PAID_IN_ESCROW --> DISPUTED: Buyer Report Issue (photo required, pauses timer)
    DISPATCHED --> DISPUTED: Buyer Report Issue (photo required, pauses timer)
    DELIVERED --> DISPUTED: Buyer Report Issue (photo required, pauses timer)
    PAID_IN_ESCROW --> RETURNED_TO_SELLER: Courier RETURNED_TO_SELLER
    DISPATCHED --> RETURNED_TO_SELLER: Courier RETURNED_TO_SELLER
    DELIVERED --> RETURNED_TO_SELLER: Courier RETURNED_TO_SELLER
    DISPUTED --> RETURNED_TO_SELLER: Courier RETURNED_TO_SELLER
    RETURNED_TO_SELLER --> REFUNDED: Stock +1, splits zeroed, B2C/Card refund dispatched
```

---

## Phase 1 — Project Scaffold, Drizzle Schema, Seed Data & Business Rules

Phase 1 established the TanStack Start + Vite + Nitro application shell, strict TypeScript configuration, dual-mode PostgreSQL layer, deterministic seed data, and zero-drift integer financial math.

### Key Deliverables
- **App & Build Configuration:** `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `drizzle.config.ts`, `docker-compose.yml`, `.env.example`, `src/router.tsx`, `src/routes/__root.tsx`, and `src/lib/env.ts`.
- **Database Schema (`src/db/schema.ts`):** Six PostgreSQL tables defined once with `drizzle-orm/pg-core` and exported shared TypeScript types:
  1. `creators` — unique normalized `@handle`, `role` (`brand` | `stylist` | `both`), payout method (`mpesa` | `bank` | `usdc`), `payout_destination`, `pickup_locker_id`, `fit_note`.
  2. `products` — `brand_id`, unique `slug`, integer `price_kes` (whole KES) and `price_usd` (USD cents), `sizes_json`, `stock_count`, `allow_stylist_tagging`, `stylist_commission_pct` (`0–30`).
  3. `videos` — `creator_id`, `stream_uid`, `hls_url`, `caption`.
  4. `video_tags` — `video_id`, `product_id`, `timestamp_sec`.
  5. `orders` — unique `ref_code` (`LM-...`), unique `tracking_token`, `buyer_phone`, `buyer_location`, `rail` (`mpesa_kes` | `card_usd`), `delivery_method`, `delivery_fee`, `item_total`, `status`, `delivered_at`, plus relational/audit columns (`product_id`, `stylist_id`, `selected_size`, `idempotency_key`, `intasend_invoice_id`, `dispute_reason`, `dispute_photo_url`).
  6. `ledger_entries` — `order_id`, `recipient_id`, `entry_type` (`ESCROW_HOLD`, `BRAND_SPLIT`, `STYLIST_SPLIT`, `PLATFORM_FEE`, `WITHDRAWAL`, `REFUND`), integer `amount`, `currency` (`KES` | `USD`), `status` (`PENDING` | `AVAILABLE` | `PAID_OUT`).
- **Dual-Mode DB & Seed (`src/db/index.ts`, `src/db/bootstrap.ts`, `src/db/seed.ts`):** Uses `pg.Pool` when `DATABASE_URL` is configured, falling back to `@electric-sql/pglite` (in-memory for Vitest, `.data/pglite` for dev). Seeds 5 creators (`@kawangware_studio`, `@zuri_atelier`, `@amara`, `@nairobi_drip`, `@mila_official`), 5 products (including `zuri-vault-trench-coat` with `allow_stylist_tagging: false`), 4 lookbook videos, 5 video tags, and 3 orders (`PAID_IN_ESCROW`, `DELIVERED`, and `RELEASED` diaspora USD).
- **Auditable Business Rules (`src/lib/business-rules.ts`):**
  - Strict integer minor-unit arithmetic (`KES` whole units, `USD` cents).
  - Zero-drift split formula: `platformFee = floor(itemTotal * 1000 / 10000)` (10%), `stylistSplit = floor(itemTotal * pct / 100)` when `stylistId !== brandId` and tagging is allowed, and `brandSplit = itemTotal - platformFee - stylistSplit` so `brandSplit + stylistSplit + platformFee === itemTotal`.
  - Delivery schedule (`pickup_mtaani`: KES 200 / $2.00; `same_day_rider`: KES 450 / $4.00; `dhl_diaspora`: KES 4,500 / $35.00), missed-pickup deduction (`delivery_fee` withheld on `missedPickup: true`), FX conversion (`LOOMI_FX_KES_PER_USD = 130`), and withdrawal thresholds (`KES 500` / `$10.00`, zero fee).
- **Unit Tests:** `tests/unit/business-rules.test.ts` (`14` tests) & `tests/unit/schema-seed.test.ts` (`4` tests).

---

## Phase 2 — Public Mobile Lookbook & Slide-Up Checkout Sheet

Phase 2 delivered the zero-DM buyer storefront optimized for Instagram and TikTok in-app WebViews.

### Key Deliverables
- **Lookbook Data Layer (`src/server/lookbook.server.ts`, `src/server/lookbook.ts`, `src/lib/lookbook-helpers.ts`):** Server functions and handle normalization (`/@handle` and `/handle` both resolve to lowercase handle) with creator/video/tag/product hydration and cross-brand attribution resolution.
- **Vertical Video Lookbook (`src/components/VideoLookbook.tsx`):** Full-screen `9:16` `h-[100dvh]` snap-scroll vertical feed (`playsInline`, tap-to-mute/unmute, `hls.js` + native fallback), creator avatar, `@handle` badge, `fit_note` pill, and floating `"Shop Look"` button opening checkout in place without a route reload.
- **Slide-Up Checkout Sheet (`src/components/CheckoutSheet.tsx`):** Smooth `72dvh` bottom sheet with backdrop dismiss, tagged product cards displaying `"Fulfilled by [Brand] · Styled by @[Stylist]"` when `video.creator_id !== product.brand_id`, interactive size pills with live stock badges, delivery method selector, `M-Pesa (KES)` vs `Diaspora Card (USD)` rail toggle, and guest-only inputs (`buyer_location`, `buyer_phone` — no signup/password).
- **Public Routes:**
  - `src/routes/$handle.tsx` (`/@handle` & `/handle`) — full vertical lookbook + checkout sheet.
  - `src/routes/buy.$slug.tsx` (`/buy/:slug`) — single-product direct buy link with `CheckoutSheet` pre-opened on load (`initialOpen={true}`) and optional stylist attribution query params.
- **Unit Tests:** `tests/unit/lookbook-data.test.ts` (`9` tests).

---

## Phase 3 — Creator Onboarding, Tagging Studio & Escrow Wallet

Phase 3 built creator authentication, self-serve onboarding, video upload & partner-brand tagging, and the separated dual-currency escrow wallet.

### Key Deliverables
- **Auth & Providers:**
  - `src/server/auth.ts`: HMAC-SHA256 signed `HttpOnly` cookie (`loomi_session`), 6-digit phone OTP generation/verification, and Google OAuth with deterministic local fallback.
  - `src/server/providers/africas-talking.ts` & `src/server/providers/sms-outbox.ts`: Live Africa's Talking SMS API when credentials are present; inspectable local outbox (`/api/dev/sms-outbox`) when absent.
  - `src/server/providers/cloudflare-stream.ts` & `src/routes/api/uploads.mock-stream.$uid.ts`: Cloudflare Stream direct upload URL issuance with local upload simulator fallback.
  - `src/server/providers/payouts.ts`: Creator payout dispatch (`MPESA-B2C`, `PESALINK` bank, `USDC`), including `USD -> KES` FX conversion at `LOOMI_FX_KES_PER_USD` for local payout methods.
- **Studio Domain & API Routes (`src/server/studio.server.ts`):**
  - Auth: `src/routes/api/auth.otp.ts`, `src/routes/api/auth.google.ts`, `src/routes/api/auth.session.ts`.
  - Profile & Catalog: `src/routes/api/studio.profile.ts` (`409 Conflict` on duplicate `@handle`), `src/routes/api/studio.upload-url.ts`, `src/routes/api/studio.products.ts`, `src/routes/api/studio.videos.ts` (enforces `allow_stylist_tagging === true` for cross-brand tags).
  - Wallet & Payouts: `src/routes/api/studio.wallet.ts` and `src/routes/api/studio.withdraw.ts` (per-creator lock + idempotency key + minimum threshold & balance validation).
- **Studio UI (`src/components/StudioShell.tsx`):**
  - `src/routes/studio/settings.tsx` (`/studio/settings`): 60-second Phone OTP / Google login, `@handle` claim (pre-filled from `?handle=`), role selector, payout destination, Pickup Mtaani locker, and `fit_note`.
  - `src/routes/studio/upload.tsx` (`/studio/upload`): Direct phone video upload via signed URL, own SKU creation, and partner SKU search/tagging with timestamps.
  - `src/routes/studio/index.tsx` (`/studio`): Wallet dashboard separating **`Pending Escrow`** from **`Available Balance`** per currency (`KES` and `USD`), ledger table, and one-tap withdrawal flow.
- **Unit Tests:** `tests/unit/studio.test.ts` (`6` tests).

---

## Phase 4 — IntaSend STK Push, Redis Locking, Webhooks & 48h Escrow Worker

Phase 4 wired end-to-end transactional checkout, concurrency-safe stock locking, webhook ingestion, delayed 48-hour escrow release, and returns/refunds.

### Key Deliverables
- **Concurrency & Locking (`src/server/redis.ts`):** Dual-mode `ioredis` (atomic `SET PX NX` + Lua unlock) and in-process `MemoryLockStore` (injectable clock for deterministic TTL testing — avoiding `ioredis-mock`). Supports 5-minute (`300s`) stock reservations, 15-minute (`900s`) checkout idempotency, OTP TTLs, and per-order in-flight refund locks (`409 REFUND_IN_PROGRESS` on concurrent webhooks).
- **Payment & Courier Providers (`src/server/providers/intasend.ts`, `src/server/providers/courier.ts`):**
  - IntaSend M-Pesa STK Push with **`LOOMI ESCROW`** narrative, Card USD checkout, B2C/card refunds, and constant-time webhook `challenge` verification (`401` on mismatch), plus simulator mode.
  - Courier webhook HMAC/secret signature verification (`401` on mismatch).
- **Transactional Checkout & Escrow Engine (`src/server/checkout.server.ts`, `src/server/escrow-processor.ts`, `src/server/queue.ts`):**
  - `processEscrowRelease`: Transitions `DELIVERED` (or `PAID_IN_ESCROW`/`DISPATCHED` when `buyerConfirmed: true`) -> `RELEASED`, promoting `BRAND_SPLIT`, `STYLIST_SPLIT`, and `PLATFORM_FEE` from `PENDING` -> `AVAILABLE` and `ESCROW_HOLD` -> `PAID_OUT`; aborts cleanly on `DISPUTED`, `RETURNED_TO_SELLER`, or `REFUNDED`.
  - `processReturnedToSeller`: Cancels pending 48h job, zeros unreleased splits (including `STYLIST_SPLIT`), atomically restores `stock_count + 1`, applies missed-pickup `delivery_fee` deduction when `missedPickup: true` (full refund when `false`), dispatches IntaSend refund with retry-safety, and sets `REFUNDED`.
  - `src/server/queue.ts`: Dual-mode BullMQ `Queue`/`Worker` (`loomi-escrow`) and `MemoryEscrowQueue` sharing `processEscrowRelease`.
- **API Routes & Live Poller:**
  - `src/routes/api/checkout.ts`, `src/routes/api/orders.status.ts`, `src/routes/api/webhooks.intasend.ts`, `src/routes/api/webhooks.courier.ts`, and `src/routes/api/dev.simulate-payment.ts`.
  - `src/components/StkStatusPoller.tsx`: Embedded inside `CheckoutSheet`, polls order status every 2s, displays `LOOMI ESCROW` prompt, offers a local-mode `"Simulate Payment Success"` helper, and links directly to `/t/:trackingToken` upon confirmation.
- **Integration Tests:** `tests/unit/checkout-escrow.test.ts` (`10` tests).

---

## Phase 5 — Dispute Photo Storage, Guest Tracking, Lost-Link OTP, Landing Page & E2E Suite

Phase 5 completed the buyer post-purchase experience, landing page, and full-stack browser verification.

### Key Deliverables
- **Dispute Photo Storage & Upload Routes (`R1`):**
  - `src/server/providers/storage.ts`: AWS SigV4 `PUT` upload to S3/R2 when `S3_BUCKET` & `S3_ENDPOINT` are configured; local `.data/uploads/issues/` disk fallback when absent; strict MIME (`image/jpeg`, `image/png`, `image/webp`) and size (`0 < bytes <= 5 MB`) validation plus `isSafeIssueFilename` path-traversal guard.
  - `src/routes/api/uploads.issue-photo.ts` (`POST /api/uploads/issue-photo` -> `{ url }`) and `src/routes/api/uploads.issues.$filename.ts` (`GET /api/uploads/issues/:filename`).
- **Buyer Order Action Endpoints (`R2`):**
  - `src/routes/api/orders.$token.confirm.ts` (`POST /api/orders/:token/confirm`): Cancels the 48h escrow timer and runs `processEscrowRelease(order.id, { buyerConfirmed: true })`.
  - `src/routes/api/orders.$token.dispute.ts` (`POST /api/orders/:token/dispute`): Requires non-empty uploaded `disputePhotoUrl` and `reason` (`400` if photo is missing), atomically sets `order.status = 'DISPUTED'`, persists `dispute_photo_url` and `dispute_reason`, and cancels/pauses the 48h release timer.
- **Guest Tracking & Lost-Link OTP Lookup (`R3`):**
  - `src/server/tracking.server.ts` & `src/server/tracking.ts`: Order tracking loaders with masked buyer phone and normalized phone lookup candidates.
  - `src/routes/t.$token.tsx` (`/t/:token`): Guest tracking page with live status timeline (`PAID_IN_ESCROW` -> `DISPATCHED` -> `DELIVERED` -> `RELEASED` / `DISPUTED` / `RETURNED_TO_SELLER` / `REFUNDED`), item & delivery summary, `"Confirm Received"` button, and `"Report Issue"` modal requiring photo upload before submission.
  - `src/routes/api/track.otp.ts` & `src/routes/track.tsx` (`/track`): Phone + 6-digit SMS OTP lookup (via Africa's Talking / local outbox) returning matching orders with direct links to `/t/:tracking_token`.
- **Landing Page (`R4`):**
  - `src/routes/index.tsx` (`/`): Hero headline `"Turn your Reels into 15-second M-Pesa checkouts"`, interactive `"Claim your loomi.shop/@handle"` input navigating to `/studio/settings?handle=...`, interactive mobile lookbook preview card, and header link to `/track`.
  - `src/routes/__root.tsx` (`data-hydrated` readiness attribute) and regenerated `src/routeTree.gen.ts`.
- **Integration & E2E Tests (`R5`):**
  - `tests/unit/phase5-tracking.test.ts` (`11` tests covering `I-05`, `I-06`, `I-09`, MIME/size/path-traversal validation, and S3 SigV4 `fetch` spy).
  - `playwright.config.ts` (auto-falls back to installed system Chrome/Edge), `tests/e2e/helpers.ts`, and `tests/e2e/loomi.spec.ts` (`E2E-01`–`E2E-06`).

---

## Route & Endpoint Directory

### UI Routes
| Route | File | Purpose |
|---|---|---|
| `/` | `src/routes/index.tsx` | Loomi landing page, `@handle` claim, interactive preview, `/track` nav |
| `/@:handle` / `/:handle` | `src/routes/$handle.tsx` | 9:16 mobile vertical lookbook + slide-up guest checkout sheet |
| `/buy/:slug` | `src/routes/buy.$slug.tsx` | Direct single-SKU checkout with sheet pre-opened |
| `/t/:token` | `src/routes/t.$token.tsx` | Guest order tracking, `"Confirm Received"`, photo-backed `"Report Issue"` |
| `/track` | `src/routes/track.tsx` | Lost-link Phone + SMS OTP order lookup |
| `/studio` | `src/routes/studio/index.tsx` | Creator Escrow Wallet (`Pending Escrow` vs `Available Balance` in KES & USD) |
| `/studio/upload` | `src/routes/studio/upload.tsx` | Video upload, SKU creation, and partner-brand tagging |
| `/studio/settings` | `src/routes/studio/settings.tsx` | Creator OTP/Google onboarding, `@handle` claim, payout & locker settings |

### API & Webhook Routes
| Endpoint | File | Purpose |
|---|---|---|
| `POST /api/auth/otp` | `src/routes/api/auth.otp.ts` | Creator phone OTP request & verify (`loomi_session` cookie) |
| `GET\|POST /api/auth/google` | `src/routes/api/auth.google.ts` | Google OAuth callback / local dev sign-in |
| `GET /api/auth/session` | `src/routes/api/auth.session.ts` | Current authenticated creator session |
| `GET\|POST /api/studio/profile` | `src/routes/api/studio.profile.ts` | Claim/update `@handle`, role, payout method, locker, `fit_note` |
| `POST /api/studio/upload-url` | `src/routes/api/studio.upload-url.ts` | Cloudflare Stream direct upload signed URL |
| `GET\|POST /api/studio/products` | `src/routes/api/studio.products.ts` | Search own/taggable partner SKUs & create SKUs |
| `POST /api/studio/videos` | `src/routes/api/studio.videos.ts` | Persist uploaded videos & validated `video_tags` |
| `GET /api/studio/wallet` | `src/routes/api/studio.wallet.ts` | Separated KES/USD escrow & available balances + ledger |
| `POST /api/studio/withdraw` | `src/routes/api/studio.withdraw.ts` | Creator withdrawal with idempotency, thresholds & IntaSend payout |
| `POST /api/checkout` | `src/routes/api/checkout.ts` | Guest checkout, 5m stock lock, 15m idempotency, STK Push / Card init |
| `GET /api/orders/status` | `src/routes/api/orders.status.ts` | Live order status polling for `StkStatusPoller` |
| `POST /api/webhooks/intasend` | `src/routes/api/webhooks.intasend.ts` | Payment confirmation, atomic stock decrement, splits, tracking SMS |
| `POST /api/webhooks/courier` | `src/routes/api/webhooks.courier.ts` | `DISPATCHED`, `DELIVERED` (48h timer), `RETURNED_TO_SELLER` (refund) |
| `POST /api/orders/:token/confirm` | `src/routes/api/orders.$token.confirm.ts` | Buyer `"Confirm Received"` -> immediate escrow release |
| `POST /api/orders/:token/dispute` | `src/routes/api/orders.$token.dispute.ts` | Buyer `"Report Issue"` (photo required) -> `DISPUTED`, pauses timer |
| `POST /api/uploads/issue-photo` | `src/routes/api/uploads.issue-photo.ts` | Validated dispute photo upload (S3/R2 or local disk) |
| `GET /api/uploads/issues/:filename` | `src/routes/api/uploads.issues.$filename.ts` | Serves local dispute photos with traversal protection |
| `POST /api/track/otp` | `src/routes/api/track.otp.ts` | Lost-link phone + 6-digit SMS OTP lookup |
| `POST /api/dev/simulate-payment` | `src/routes/api/dev.simulate-payment.ts` | Local simulator trigger for IntaSend payment completion |
| `GET /api/dev/sms-outbox` | `src/routes/api/dev.sms-outbox.ts` | Local Africa's Talking SMS outbox inspector |
| `POST /api/uploads/mock-stream/:uid` | `src/routes/api/uploads.mock-stream.$uid.ts` | Local Cloudflare Stream upload receiver |

---

## Verification Summary (Independently Audited)

All acceptance gates from `docs/IMPLEMENTATION_PLAN.md` passed end-to-end:

| Gate | Command | Result |
|---|---|---|
| **TypeScript Check** | `pnpm.cmd exec tsc --noEmit` | **Passed** (`exit 0`, `0` errors) |
| **Vitest Unit & Integration** | `pnpm.cmd exec vitest run` | **Passed** (`6/6` files, `54/54` tests) |
| **Production Build** | `pnpm.cmd build` | **Passed** (`.output/server/index.mjs`, `24,071` bytes) |
| **Playwright E2E (`E2E-01`–`E2E-06`)** | `pnpm.cmd exec playwright test` | **Passed** (`6/6` browser journeys in `28.7s`) |
| **Git State** | `git status` / `git log` | Uncommitted working tree (`0` commits created) |

### Test Suite Breakdown
- **Vitest (`54` tests across `6` files):**
  - `tests/unit/business-rules.test.ts`: `14` tests (`U-01`–`U-03`)
  - `tests/unit/schema-seed.test.ts`: `4` tests (`I-01`)
  - `tests/unit/lookbook-data.test.ts`: `9` tests (Phase 2 lookbook & `/buy/:slug`)
  - `tests/unit/studio.test.ts`: `6` tests (`I-08` creator auth, tagging & wallet)
  - `tests/unit/checkout-escrow.test.ts`: `10` tests (`I-02`, `I-03`, `I-04`, `I-07`, concurrency & retry safety)
  - `tests/unit/phase5-tracking.test.ts`: `11` tests (`I-05`, `I-06`, `I-09`, dispute photo upload validation & S3 SigV4)
- **Playwright E2E (`6` journeys in `tests/e2e/loomi.spec.ts`):**
  - `E2E-01`: `/@amara` mobile lookbook, `"Shop Look"` 72dvh sheet without reload, `"Fulfilled by ... · Styled by @amara"` attribution, size/delivery/rail toggle, guest-only form.
  - `E2E-02`: `/buy/maasai-shuka-denim-jacket` opens with `CheckoutSheet` pre-opened and product pre-selected.
  - `E2E-03`: Guest checkout -> `StkStatusPoller` (`LOOMI ESCROW`) -> payment simulation -> `/t/:token` (`PAID_IN_ESCROW`).
  - `E2E-04`: `/studio/settings` OTP onboarding & `@handle` claim -> `/studio/upload` video upload, own SKU creation & partner SKU tagging -> `/studio` wallet verification.
  - `E2E-05`: `/t/:token` photo-required `"Report Issue"` validation + dispute pause, and `"Confirm Received"` immediate `RELEASED` + `Available Balance` update.
  - `E2E-06`: `/` landing page headline, handle claim navigation, mobile preview, `/track` link, and Phone + SMS OTP order lookup.

---

## Running Loomi Locally (Windows `.cmd` Wrappers)

Because PowerShell `.ps1` shims are restricted by execution policy on this host, use `.cmd` wrappers:

```powershell
# Start local dev server (PGlite + in-memory Redis/Queue + provider simulators)
pnpm.cmd dev

# Typecheck, unit/integration tests, production build, and Playwright E2E
pnpm.cmd exec tsc --noEmit
pnpm.cmd exec vitest run
pnpm.cmd build
pnpm.cmd exec playwright test
```
