# Loomi

**Shoppable lookbooks, instant M-Pesa & card checkout, and two-way Shopify/WooCommerce sync for East African fashion brands & stylists.**

Built with **TanStack Start**, **React 19**, **Tailwind CSS v4**, **Drizzle ORM**, **Neon Postgres**, **Upstash Redis**, **Paystack (Kenya M-Pesa STK Push + Card + Split Subaccounts)**, **Cloudflare R2**, and **MobileSasa SMS**.

---

## Key Features

- **Vertical Video Lookbooks (`/@handle`)** — Mobile-first 9:16 shoppable reels with tagged SKUs, model fit notes, and stylist commission attribution.
- **1-Sheet Guest Checkout (`/buy/:slug`)** — Zero-signup checkout supporting **Paystack Kenya M-Pesa STK Push**, **Card (KES & USD)**, and **Paystack Split Subaccounts** (`subaccount` + `bearer: "subaccount"`) for direct merchant settlement.
- **Creator & Brand Studio (`/studio`, `/studio/upload`, `/studio/settings`)**:
  - Claim `@handle`, configure payout methods, and create/link a **Paystack Subaccount** (`ACCT_...`) for M-Pesa Paybill, Till, or Kenyan bank settlement.
  - **Two-Way Shopify & WooCommerce Store Sync**: 1-click Shopify OAuth & WooCommerce REST v3 catalog import, automatic `/buy/:slug` link generation, paid-order push (`orderCreate` with `DECREMENT_IGNORING_POLICY`), and inbound inventory/fulfillment webhooks.
  - Upload vertical lookbooks, publish SKUs with KES + USD pricing, and tag partner brand pieces.
- **Guest Order Tracking & Recovery (`/t/:token`, `/track`)** — Live parcel milestones, MobileSasa SMS tracking links, 6-digit phone OTP recovery, buyer confirmation, and photo-backed issue reporting via Cloudflare R2.
- **Atomic Concurrency & Locks (Upstash Redis)** — Serverless HTTP Redis (`@upstash/redis`) powering single-unit stock reservation locks, checkout idempotency keys, and OTP storage.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| App Framework | TanStack Start + React 19 + Vite 8 + Nitro |
| Styling | Tailwind CSS v4 + `@iconscout/react-unicons` |
| Database | Neon Serverless Postgres (`eu-central-1`) + Drizzle ORM (PGlite for isolated unit tests) |
| Locks / Cache / OTP | Upstash Redis (`@upstash/redis`, `eu-central-1`) |
| Payments | Paystack (Kenya M-Pesa STK Push, Card KES/USD, Split Subaccounts, HMAC-SHA512 webhooks) |
| Store Sync | Shopify Admin GraphQL + 1-Click OAuth & WooCommerce REST v3 |
| SMS | MobileSasa Bearer API (+ local `/api/dev/sms-outbox` fallback in dev/tests) |
| Media & Storage | Cloudflare R2 (S3 SigV4) + Cloudflare Stream |
| Auth | Signed HTTP-only session cookies + Google OAuth 2.0 + Phone OTP |
| Testing | Vitest (70 unit/integration tests) + Playwright E2E |

---

## Local Development

### Prerequisites
- Node.js 22+
- `pnpm` 10+

### 1. Install Dependencies
```bash
pnpm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env.local` (or `.env`) and fill in your credentials:
```bash
cp .env.example .env.local
```

> **Note:** Leaving `DATABASE_URL` unset runs Loomi locally on an embedded in-memory PGlite database with seeded demo data (`@amara`, `@zuri_atelier`, `@kawangware_studio`). Leaving `UPSTASH_REDIS_REST_URL` unset uses an in-memory lock store.

### 3. Push Database Schema (Neon Postgres)
```bash
pnpm db:push
```

### 4. Start Dev Server
```bash
pnpm dev
```
Open [http://localhost:3000](http://localhost:3000) and check [http://localhost:3000/api/health](http://localhost:3000/api/health).

### 5. Run Verification Checks
```bash
pnpm typecheck
pnpm test
pnpm build
```

---

## Production Deployment Guide

### Recommended Stack
- **Web App & API:** **Vercel** (zero-config Nitro/TanStack Start preset, automatic preview deployments, edge HTTPS) or **Railway / Render** (long-lived Node process if you later run background BullMQ workers).
- **Database:** **Neon Postgres** (`eu-central-1`, already provisioned).
- **Redis:** **Upstash Redis** (`eu-central-1`, already provisioned).
- **Object Storage:** **Cloudflare R2** (already provisioned).
- **Payments:** **Paystack** (Live Kenya keys).
- **SMS:** **MobileSasa** (already provisioned).

### Step 1: Set Production Environment Variables
Set the following variables in your hosting platform (e.g., **Vercel → Project Settings → Environment Variables**). Replace `https://yourdomain.com` with your live domain:

```env
NODE_ENV=production
PUBLIC_BASE_URL=https://yourdomain.com
SESSION_SECRET=<generate-64-char-random-hex>

# Neon Postgres
DATABASE_URL=<neon-pooled-connection-url>
DATABASE_URL_UNPOOLED=<neon-direct-connection-url>
NEON_BRANCH=production

# Upstash Redis
UPSTASH_REDIS_REST_URL=<upstash-rest-url>
UPSTASH_REDIS_REST_TOKEN=<upstash-rest-token>

# Paystack (Live Keys)
PAYSTACK_SECRET_KEY=sk_live_...
PAYSTACK_PUBLIC_KEY=pk_live_...
LOOMI_PLATFORM_FEE_PERCENT=3

# MobileSasa SMS
MOBILESASA_TOKEN=<mobilesasa-token>
MOBILESASA_SENDER_ID=LOOMI
MOBILESASA_WEBHOOK_SECRET=<optional-dlr-secret>

# Google OAuth
GOOGLE_CLIENT_ID=<google-client-id>
GOOGLE_CLIENT_SECRET=<google-client-secret>
GOOGLE_REDIRECT_URI=https://yourdomain.com/api/auth/google

# Shopify 1-Click OAuth
SHOPIFY_CLIENT_ID=<shopify-client-id>
SHOPIFY_CLIENT_SECRET=<shopify-client-secret>
SHOPIFY_REDIRECT_URI=https://yourdomain.com/api/store/shopify-callback

# Cloudflare R2 (Issue Photo & Asset Storage)
S3_BUCKET=loomi
S3_ENDPOINT=<r2-s3-endpoint>
S3_REGION=auto
S3_ACCESS_KEY_ID=<r2-access-key>
S3_SECRET_ACCESS_KEY=<r2-secret-key>
S3_PUBLIC_BASE_URL=<r2-public-url>

# Courier Webhook Security
COURIER_WEBHOOK_SECRET=<strong-random-secret>
```

### Step 2: Update External Callback & Webhook URLs (Replace `http://localhost:3000`)
Update every third-party dashboard to point to your production domain:

1. **Paystack Dashboard → Settings → API Keys & Webhooks:**
   - **Live Webhook URL:** `https://yourdomain.com/api/webhooks/paystack`
   - **Live Callback URL:** `https://yourdomain.com/track` *(individual orders dynamically pass `https://yourdomain.com/t/:token?reference=LM-...`)*
2. **Google Cloud Console → Credentials → OAuth 2.0 Client:**
   - **Authorized JavaScript origins:** `https://yourdomain.com`
   - **Authorized redirect URIs:** `https://yourdomain.com/api/auth/google`
3. **Shopify Partners Dashboard → App Setup / URLs:**
   - **App URL:** `https://yourdomain.com/studio/settings`
   - **Allowed redirection URL(s):** `https://yourdomain.com/api/store/shopify-callback`
   - *(Note: Disconnect and reconnect any Shopify store originally linked from `localhost` so Shopify registers production webhook URLs `https://yourdomain.com/api/webhooks/store/:connectionId`.)*
4. **MobileSasa Dashboard (Optional DLR Callback):**
   - **Delivery Report URL:** `https://yourdomain.com/api/webhooks/mobilesasa`
5. **Cloudflare R2 Bucket CORS (if uploading/serving directly):**
   - Allow origin `https://yourdomain.com`.

### Step 3: Post-Deploy Smoke Test
1. Visit `https://yourdomain.com/api/health` and confirm:
   - `db.mode === "postgres"`
   - `payments.mode === "paystack"`
   - `storage.mode === "s3"`
   - `sms.mode === "mobilesasa"`
   - `auth.googleOAuth === true`
2. Sign in to `/studio/settings`, create/link a Paystack Subaccount (`ACCT_...`), and connect your Shopify/WooCommerce store.
3. Run a small live KES checkout on `/buy/:slug` and confirm Paystack webhook delivery (`200 OK`), `SETTLED_INSTANT` status, Shopify order sync, and MobileSasa tracking SMS.

---

## Project Structure

```text
src/
├── components/        # PublicNavbar, CheckoutSheet, StkStatusPoller, VideoLookbook, StudioShell
├── db/                # Drizzle schema, Neon/PGlite client, idempotent bootstrap & seed
├── lib/               # Env loader, business rules, lookbook helpers, Upstash Redis client
├── routes/            # TanStack Start file-based pages & /api/* server routes
└── server/            # Checkout, Paystack/Shopify/WooCommerce/MobileSasa/R2 providers, Redis locks
tests/
├── unit/              # Vitest unit & integration suites
└── e2e/               # Playwright end-to-end specs
```
