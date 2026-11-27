# Loomi — Auditable Business Rules (`BUSINESS_RULES.md`)

**Version:** 1.0 (Phase 0 Baseline)  
**Scope:** Financial arithmetic, ledger splits, delivery fees, returns & missed-pickup deductions, KES/USD dual pricing & FX conversion, creator payout withdrawals, stock reservation, idempotency, and 48-hour escrow lifecycle.  
**Reference Implementation Target:** `src/lib/business-rules.ts`, `src/db/schema.ts`, `src/server/redis.ts`, `src/server/escrow-processor.ts`, `src/server/queue.ts`.

---

## 1. Currency & Integer Minor-Unit Representation

To guarantee **zero floating-point rounding errors**, Loomi never stores or computes monetary amounts as IEEE-754 floats.

| Currency | Ledger Code | Storage Unit | Example Stored Value | Human Display |
|---|---|---|---|---|
| Kenyan Shilling | `KES` | **Whole KES** (integer) | `3500` | `KES 3,500` |
| US Dollar | `USD` | **USD Cents** (integer) | `3500` | `$35.00` |

### Rules
1. All prices (`products.price_kes`, `products.price_usd`), order totals (`orders.item_total`, `orders.delivery_fee`), and ledger amounts (`ledger_entries.amount`) are stored as PostgreSQL `integer` values.
2. All split, fee, refund, FX, and balance computations in `src/lib/business-rules.ts` MUST operate strictly on integers using `Math.floor` / `Math.ceil` and exact remainder subtraction.
3. Negative or non-integer monetary inputs MUST be rejected at validation boundaries (`zod` schemas and domain helpers).

---

## 2. Platform Fee & Zero-Drift Ledger Split Math

### 2.1 Constants & Commission Rules
- **`PLATFORM_FEE_BPS = 1000`** (**10.00%** of `item_total`).
- **Commissionable Base**: Only `item_total` (merchandise price) is split between Platform, Stylist, and Brand. `delivery_fee` is a pass-through logistics charge and is **never** included in `PLATFORM_FEE` or `STYLIST_SPLIT`.
- **`stylist_commission_pct`**:
  - Configured per SKU by the owning Brand (`products.stylist_commission_pct`).
  - Allowed integer range: **`0` to `30`** (0%–30%), default **`10`** (10%).
  - Applies **only** when **all** of the following are true:
    1. Order originated from a tagged video (`stylistId !== null`).
    2. Tagging creator is distinct from the owning brand (`stylistId !== brandId`). Self-tagged brand videos yield `stylistSplit = 0` so the brand keeps the entire post-platform remainder.
    3. Product permits stylist tagging (`product.allow_stylist_tagging === true`) at checkout validation time.

### 2.2 Exact Integer Split Formula
```ts
export const PLATFORM_FEE_BPS = 1000; // 10%
export const DEFAULT_STYLIST_COMMISSION_PCT = 10;
export const MIN_STYLIST_COMMISSION_PCT = 0;
export const MAX_STYLIST_COMMISSION_PCT = 30;

export function calculateOrderSplits(params: {
  itemTotal: number;
  stylistCommissionPct: number;
  hasEligibleStylist: boolean;
}) {
  const platformFee = Math.floor((params.itemTotal * PLATFORM_FEE_BPS) / 10_000);
  const stylistSplit = params.hasEligibleStylist
    ? Math.floor((params.itemTotal * params.stylistCommissionPct) / 100)
    : 0;
  const brandSplit = params.itemTotal - platformFee - stylistSplit;

  return { brandSplit, stylistSplit, platformFee };
}
```

### 2.3 Zero-Drift Mathematical Invariant
For every `itemTotal >= 0` and valid `stylistCommissionPct` in `[0..30]`:
```text
brandSplit + stylistSplit + platformFee === itemTotal
```
Because `brandSplit` receives the exact remainder (`itemTotal - platformFee - stylistSplit`), **zero minor units are ever lost or created** due to integer division.

**Worked Examples (KES):**
- `itemTotal = 3500`, `hasEligibleStylist = true`, `stylistCommissionPct = 10`:
  - `platformFee = Math.floor(3500 * 1000 / 10000) = 350`
  - `stylistSplit = Math.floor(3500 * 10 / 100) = 350`
  - `brandSplit = 3500 - 350 - 350 = 2800`
  - Sum = `2800 + 350 + 350 = 3500`
- `itemTotal = 1999`, `hasEligibleStylist = true`, `stylistCommissionPct = 10`:
  - `platformFee = Math.floor(1999 * 1000 / 10000) = 199`
  - `stylistSplit = Math.floor(1999 * 10 / 100) = 199`
  - `brandSplit = 1999 - 199 - 199 = 1601`
  - Sum = `1601 + 199 + 199 = 1999`
- `itemTotal = 3500`, `hasEligibleStylist = false`:
  - `platformFee = 350`, `stylistSplit = 0`, `brandSplit = 3150`, Sum = `3500`.

### 2.4 Ledger Entries Created on `PAID_IN_ESCROW`
When IntaSend webhook confirms payment (`PENDING_PAY -> PAID_IN_ESCROW`):
1. `ESCROW_HOLD`: `amount = item_total + delivery_fee`, `recipient_id = null`, `status = 'PENDING'` (records gross buyer escrow hold).
2. `BRAND_SPLIT`: `amount = brandSplit`, `recipient_id = brandId`, `status = 'PENDING'`.
3. `STYLIST_SPLIT`: `amount = stylistSplit`, `recipient_id = stylistId`, `status = 'PENDING'` (**inserted only if `stylistSplit > 0`**).
4. `PLATFORM_FEE`: `amount = platformFee`, `recipient_id = null`, `status = 'PENDING'`.

When escrow is released (48h `DELIVERED` worker OR buyer `"Confirm Received"`):
- Order transitions to `RELEASED`.
- `BRAND_SPLIT`, `STYLIST_SPLIT`, and `PLATFORM_FEE` transition `status: 'PENDING' -> 'AVAILABLE'`.
- `ESCROW_HOLD` transitions `status: 'PENDING' -> 'PAID_OUT'` (marking gross escrow hold as settled into the cleared split entries).

---

## 3. Delivery Fees & `RETURNED_TO_SELLER` Missed-Pickup Rules

### 3.1 Delivery Fee Schedule
| `delivery_method` Key | Display Name | `mpesa_kes` Fee (whole KES) | `card_usd` Fee (USD cents) | SLA / Notes |
|---|---|---|---|---|
| `pickup_mtaani` | Pickup Mtaani Locker | **200** (`KES 200`) | **200** (`$2.00`) | 1–2 business days; held 72h at agent/locker |
| `same_day_rider` | Same-Day Rider | **450** (`KES 450`) | **400** (`$4.00`) | Same-day Nairobi metro dispatch |
| `dhl_diaspora` | DHL Diaspora | **4500** (`KES 4,500`) | **3500** (`$35.00`) | 3–5 business days tracked international |

Total charged to buyer at checkout:
```text
checkoutTotal = item_total + delivery_fee
```

### 3.2 `RETURNED_TO_SELLER` Accounting & Missed-Pickup Deduction
When `POST /api/webhooks/courier` receives event `RETURNED_TO_SELLER` with boolean `missedPickup`:

1. **Idempotency & State Guard**:
   - Allowed prior order states: `PAID_IN_ESCROW`, `DISPATCHED`, `DELIVERED`, `DISPUTED`.
   - If already `RETURNED_TO_SELLER` or `REFUNDED`, return `200 OK` without duplicating stock restoration or refunds.
   - If `RELEASED` or `PENDING_PAY`, reject transition with `409 Conflict`.
2. **Cancel Pending 48h Escrow Job**:
   - Remove/clear any scheduled `escrow-<orderId>` job in BullMQ / in-memory queue.
3. **Cancel `STYLIST_SPLIT` & Unreleased Splits**:
   - Zero out unreleased `PENDING` split entries (`BRAND_SPLIT`, `STYLIST_SPLIT`, `PLATFORM_FEE` -> `amount = 0`, keeping `status` strictly within `'PENDING' | 'AVAILABLE' | 'PAID_OUT'` per schema contract, and setting `ESCROW_HOLD` to `status = 'PAID_OUT'` on refund).
   - Effect: Creator `Pending Escrow` and `Available Balance` immediately exclude the cancelled order (`STYLIST_SPLIT = 0`, `BRAND_SPLIT = 0`).
4. **Restore Stock (`+1`)**:
   - Atomically execute `UPDATE products SET stock_count = stock_count + 1 WHERE id = order.product_id`.
5. **Compute Refund & Missed-Pickup Deduction**:
   - `grossPaid = order.item_total + order.delivery_fee`
   - **If `missedPickup === true`** (buyer did not collect from Pickup Mtaani locker within 72h or missed rider delivery attempts):
     - `deduction = order.delivery_fee`
     - `refundAmount = order.item_total` (`grossPaid - order.delivery_fee`)
   - **If `missedPickup === false`** (merchant defect, wrong item, or courier failure):
     - `deduction = 0`
     - `refundAmount = order.item_total + order.delivery_fee`
6. **Ledger & External Refund Dispatch**:
   - Insert `REFUND` ledger entry: `amount = refundAmount`, `currency = orderCurrency`, `recipient_id = null`, `status = 'PAID_OUT'`.
   - Transition order status to `RETURNED_TO_SELLER`.
   - Invoke IntaSend refund (`MPESA-B2C` to `order.buyer_phone` for `mpesa_kes`, or card refund for `card_usd`) for `refundAmount`.
   - Once refund dispatch succeeds, transition order status to `REFUNDED`.

---

## 4. KES / USD Dual Pricing & FX Conversion Rules

1. **Explicit Dual Pricing**:
   - Every product row stores both `price_kes` (whole KES) and `price_usd` (USD cents).
   - Brands may set both values independently to tailor local vs. diaspora pricing.
2. **Auto-Conversion Default (`LOOMI_FX_KES_PER_USD = 130`)**:
   - Configurable via `process.env.LOOMI_FX_KES_PER_USD`, defaulting to **`130` KES = 1 USD**.
   - When `price_usd` is omitted during SKU creation (`/studio/upload`), compute:
     ```ts
     priceUsdCents = Math.ceil(priceKes / fxKesPerUsd) * 100
     ```
     (Example: `KES 2,600` -> `$20.00` = `2000` cents; `KES 3,000` -> `Math.ceil(3000 / 130) * 100 = 2400` cents = `$24.00`).
3. **Rail Currency Isolation**:
   - `mpesa_kes`: Buyer pays `price_kes + delivery_fee_kes` via IntaSend M-Pesa STK Push (`LOOMI ESCROW`). All ledger entries for that order use `currency = 'KES'`.
   - `card_usd`: Buyer pays `price_usd + delivery_fee_usd` via IntaSend Card Checkout. All ledger entries for that order use `currency = 'USD'`.
4. **Separated `/studio` Wallet & FX Conversion on Withdrawal**:
   - `/studio` displays `Pending Escrow` and `Available Balance` **separated by currency (`KES` bucket and `USD` bucket)**—never silently summed together.
   - If a creator with `payout_method = 'mpesa'` (or Kenyan `bank`) requests withdrawal from their **`USD` Available Balance**, Loomi converts the withdrawn USD cents into whole KES at `LOOMI_FX_KES_PER_USD` (`130`):
     ```ts
     kesB2cAmount = Math.floor((usdCents * fxKesPerUsd) / 100)
     ```
     The `WITHDRAWAL` ledger entry debits `usdCents` in `currency = 'USD'`, while the IntaSend payout dispatches `kesB2cAmount` KES.

---

## 5. Creator Payout Withdrawal Rules

1. **Minimum Withdrawal Thresholds**:
   - `KES`: **`500` KES** (`amount >= 500`)
   - `USD`: **`1000` USD cents** (`amount >= $10.00`)
2. **Withdrawal Fee**:
   - **`WITHDRAWAL_FEE = 0`** (KES 0 / $0.00 in v1). Creators receive 100% of their cleared `Available Balance`.
3. **Supported Payout Methods & Destination Validation**:
   - `mpesa`: Kenyan phone number normalized to `2547XXXXXXXX` or `2541XXXXXXXX` (accepts `07...`, `01...`, `+254...`, `254...`). Dispatched via IntaSend `MPESA-B2C`.
   - `bank`: `<BANK_CODE>:<ACCOUNT_NUMBER>` format (non-empty alphanumeric bank code + numeric account digits). Dispatched via IntaSend bank/PesaLink payout.
   - `usdc`: Valid EVM address (`^0x[a-fA-F0-9]{40}$`) or Solana base58 address (`^[1-9A-HJ-NP-Za-km-z]{32,44}$`). Settled 1:1 from `USD` balance.
4. **Available Balance Formula & Concurrency Guard**:
   - For `(creatorId, currency)`:
     ```text
     pendingEscrow    = SUM(amount WHERE recipient_id = creatorId AND currency = C AND entry_type IN ('BRAND_SPLIT','STYLIST_SPLIT') AND status = 'PENDING')
     availableGross   = SUM(amount WHERE recipient_id = creatorId AND currency = C AND entry_type IN ('BRAND_SPLIT','STYLIST_SPLIT') AND status = 'AVAILABLE')
     totalWithdrawn   = SUM(amount WHERE recipient_id = creatorId AND currency = C AND entry_type = 'WITHDRAWAL')
     availableBalance = availableGross - totalWithdrawn
     ```
   - Every `POST /api/studio/withdraw` requires `idempotencyKey`.
   - Acquires Redis/in-memory lock `loomi:withdraw:<creatorId>:<currency>` (TTL 30s) and checks `loomi:idemp:withdraw:<idempotencyKey>`.
   - Inside a DB transaction, verifies `amount >= minThreshold` and `amount <= availableBalance`; otherwise returns `400 Bad Request`.
   - Inserts `WITHDRAWAL` (`amount`, `currency`, `status = 'PAID_OUT'`) and dispatches payout via IntaSend.

---

## 6. Concurrency, Reservation TTL & 48-Hour Escrow Timing Rules

| Rule | Constant / Env Var | Default Value | Behavior |
|---|---|---|---|
| **Redis Stock Reservation** | `STOCK_RESERVATION_TTL_SEC` | `300` (5 minutes) | Acquired on `POST /api/checkout` (`loomi:lock:<productId>:<orderRef>`). Available stock = `product.stock_count - countActiveReservations(productId)`. Released immediately on `webhooks.intasend.ts` payment confirmation, or auto-expires after 300s if buyer abandons checkout. |
| **Checkout Idempotency** | `CHECKOUT_IDEMPOTENCY_TTL_SEC` | `900` (15 minutes) | Stored at `loomi:idemp:checkout:<idempotencyKey>`. Duplicate submit within 15m returns the original `orderRef` and checkout response without double-reserving stock or triggering a second STK Push. |
| **48h Escrow Hold** | `ESCROW_RELEASE_DELAY_MS` | `172_800_000` (48 hours) | Queued on courier `DELIVERED` webhook (`jobId = escrow-<orderId>`). Configurable via `ESCROW_RELEASE_DELAY_MS` for deterministic automated tests. At expiry, promotes `PENDING` splits to `AVAILABLE` **only if** `order.status === 'DELIVERED'`. |
| **Immediate Release** | `"Confirm Received"` | `0 ms` (immediate) | Buyer triggers `POST /api/orders/:token/confirm` on `/t/:token`. Allowed from `PAID_IN_ESCROW`, `DISPATCHED`, `DELIVERED` (idempotent on `RELEASED`, rejected on `DISPUTED` / `RETURNED_TO_SELLER` / `REFUNDED`). Cancels pending 48h job and runs atomic `processEscrowRelease(orderId)`. |
| **Dispute Pause** | `"Report Issue"` | Paused indefinitely | Buyer triggers `POST /api/orders/:token/dispute` on `/t/:token`. **Requires a valid uploaded issue photo URL** (`disputePhotoUrl`) + reason; rejected with `400` without photo. Sets `order.status = 'DISPUTED'` and cancels/blocks the 48h release timer so splits remain locked in `PENDING`. |
