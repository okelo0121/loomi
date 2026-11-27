import { and, eq } from 'drizzle-orm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CheckoutSheet } from '@/components/CheckoutSheet'
import { StkStatusPoller } from '@/components/StkStatusPoller'
import { createTestDb } from '@/db'
import { ledger_entries, orders, products } from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import {
  calculateOrderSplits,
  calculateReturnRefund,
  getDeliveryFee,
} from '@/lib/business-rules'
import { handleCheckoutPost } from '@/routes/api/checkout'
import { handleDevSimulatePaymentPost } from '@/routes/api/dev.simulate-payment'
import { handleOrderStatusGet } from '@/routes/api/orders.status'
import { handleCourierWebhookPost } from '@/routes/api/webhooks.courier'
import { handleIntasendWebhookPost } from '@/routes/api/webhooks.intasend'
import {
  EscrowTransitionError,
  processEscrowRelease,
  processReturnedToSeller,
} from '@/server/escrow-processor'
import { signCourierWebhookPayload } from '@/server/providers/courier'
import {
  CARD_CHECKOUT_MESSAGE,
  verifyWebhookChallenge,
} from '@/server/providers/intasend'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'
import {
  clearMemoryEscrowQueue,
  getEscrowJobState,
} from '@/server/queue'
import {
  clearMemoryLockStore,
  createMemoryLockStore,
} from '@/server/redis'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearMemoryLockStore()
  clearMemoryEscrowQueue()
  clearSmsOutbox()
  delete process.env.INTASEND_PUBLISHABLE_KEY
  delete process.env.INTASEND_SECRET_KEY
  delete process.env.INTASEND_IS_TEST
  delete process.env.ESCROW_RELEASE_DELAY_MS
  delete process.env.INTASEND_WEBHOOK_CHALLENGE
  delete process.env.COURIER_WEBHOOK_SECRET
  delete process.env.PUBLIC_BASE_URL
  process.env.NODE_ENV = 'test'
  vi.restoreAllMocks()

  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 20,
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`)
}

describe('Phase 4: MemoryLockStore atomic reservation, TTL clock & OTP', () => {
  it('enforces single-unit reservation concurrency and 300s TTL expiry with injectable now()', async () => {
    let fakeNow = 1_700_000_000_000
    const store = createMemoryLockStore({ now: () => fakeNow })
    const productId = SEED_IDS.products.maasaiDenimJacket

    const [r1, r2] = await Promise.all([
      store.tryReserveStockUnit({
        productId,
        reservationId: 'LM-RACE-1',
        availablePgStock: 1,
        ttlSec: 300,
      }),
      store.tryReserveStockUnit({
        productId,
        reservationId: 'LM-RACE-2',
        availablePgStock: 1,
        ttlSec: 300,
      }),
    ])

    expect([r1.acquired, r2.acquired].sort()).toEqual([false, true])
    expect(await store.countActiveStockLocks(productId)).toBe(1)

    // Still locked at 299.999s
    fakeNow += 299_999
    expect(await store.countActiveStockLocks(productId)).toBe(1)
    const blocked = await store.tryReserveStockUnit({
      productId,
      reservationId: 'LM-RACE-3',
      availablePgStock: 1,
      ttlSec: 300,
    })
    expect(blocked.acquired).toBe(false)

    // Expired at 300.000s -> next buyer acquires cleanly
    fakeNow += 1
    expect(await store.countActiveStockLocks(productId)).toBe(0)
    const afterExpiry = await store.tryReserveStockUnit({
      productId,
      reservationId: 'LM-RACE-4',
      availablePgStock: 1,
      ttlSec: 300,
    })
    expect(afterExpiry.acquired).toBe(true)
    expect(await store.countActiveStockLocks(productId)).toBe(1)

    // Release frees lock immediately
    expect(await store.releaseStockLock(productId, 'LM-RACE-4')).toBe(true)
    expect(await store.countActiveStockLocks(productId)).toBe(0)
  })

  it('supports single-use OTP verification and expiration', async () => {
    let fakeNow = 1_700_000_000_000
    const store = createMemoryLockStore({ now: () => fakeNow })

    await store.setOtp('254712345678', '482910', 300)
    expect(await store.verifyOtp('254712345678', '000000')).toBe(false)
    expect(await store.verifyOtp('254712345678', '482910')).toBe(true)
    // Single-use deleted
    expect(await store.verifyOtp('254712345678', '482910')).toBe(false)

    await store.setOtp('254712345678', '123456', 300)
    fakeNow += 300_000
    expect(await store.verifyOtp('254712345678', '123456')).toBe(false)
  })
})

describe('Phase 4: POST /api/checkout, idempotency, concurrency & status API', () => {
  it('handles idempotency replay (200), mismatched payload conflict (409), concurrent stock=1 guard (409), and lock release on failure', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Set stock_count = 1 on Maasai Denim Jacket for race test
    await db
      .update(products)
      .set({ stock_count: 1 })
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))

    const store = createMemoryLockStore()

    const payloadA = {
      productId: SEED_IDS.products.maasaiDenimJacket,
      selectedSize: 'M',
      deliveryMethod: 'pickup_mtaani',
      rail: 'mpesa_kes',
      buyerPhone: '0712345678',
      buyerLocation: 'Pickup Mtaani - Westlands Sarit',
      idempotencyKey: 'idem-checkout-001',
      stylistId: SEED_IDS.creators.amara,
      videoId: SEED_IDS.videos.amaraLook1,
    }

    const res1 = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', payloadA),
      db,
      store,
    )
    expect(res1.status).toBe(201)
    const json1 = (await res1.json()) as {
      ok: boolean
      idempotentReplay: boolean
      orderRef: string
      trackingToken: string
      status: string
      payeeName: string
      grandTotal: number
      canSimulate: boolean
    }
    expect(json1.ok).toBe(true)
    expect(json1.idempotentReplay).toBe(false)
    expect(json1.orderRef).toMatch(/^LM-/)
    expect(json1.status).toBe('PENDING_PAY')
    expect(json1.payeeName).toBe('LOOMI ESCROW')
    expect(json1.grandTotal).toBe(
      4500 + getDeliveryFee('pickup_mtaani', 'mpesa_kes'),
    )
    expect(json1.canSimulate).toBe(true)

    // Replay same idempotencyKey -> 200 with identical orderRef and single lock
    const resReplay = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', payloadA),
      db,
      store,
    )
    expect(resReplay.status).toBe(200)
    const jsonReplay = (await resReplay.json()) as typeof json1
    expect(jsonReplay.idempotentReplay).toBe(true)
    expect(jsonReplay.orderRef).toBe(json1.orderRef)
    expect(
      await store.countActiveStockLocks(SEED_IDS.products.maasaiDenimJacket),
    ).toBe(1)

    // Same idempotencyKey with different size -> 409 conflict
    const resConflict = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        ...payloadA,
        selectedSize: 'L',
      }),
      db,
      store,
    )
    expect(resConflict.status).toBe(409)

    // 2nd buyer competing for same stock_count=1 item -> 409 OUT_OF_STOCK
    const resSecondBuyer = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        ...payloadA,
        buyerPhone: '0798765432',
        idempotencyKey: 'idem-checkout-002',
      }),
      db,
      store,
    )
    expect(resSecondBuyer.status).toBe(409)

    // Status API returns safe payload (no buyer_phone or secrets)
    const statusRes = await handleOrderStatusGet(
      new Request(
        `http://localhost:3000/api/orders/status?ref=${encodeURIComponent(json1.orderRef)}`,
      ),
      db,
    )
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as Record<string, unknown>
    expect(statusJson.orderRef).toBe(json1.orderRef)
    expect(statusJson.status).toBe('PENDING_PAY')
    expect(statusJson.payeeName).toBe('LOOMI ESCROW')
    expect(statusJson).not.toHaveProperty('buyer_phone')
    expect(statusJson).not.toHaveProperty('buyerPhone')

    // Missing ref -> 400, unknown ref -> 404
    const missingRefRes = await handleOrderStatusGet(
      new Request('http://localhost:3000/api/orders/status'),
      db,
    )
    expect(missingRefRes.status).toBe(400)
    const unknownRefRes = await handleOrderStatusGet(
      new Request('http://localhost:3000/api/orders/status?ref=LM-DOESNOTEXIST'),
      db,
    )
    expect(unknownRefRes.status).toBe(404)

    // Provider failure during checkout releases Redis lock and cleans up partial PENDING_PAY order
    process.env.INTASEND_PUBLISHABLE_KEY = 'ISPubKey_test_123'
    process.env.INTASEND_SECRET_KEY = 'ISSecretKey_test_123'
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'IntaSend upstream down' }), {
        status: 502,
      }),
    )

    const failedRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.zuriSilkSlip,
        selectedSize: 'M',
        deliveryMethod: 'same_day_rider',
        rail: 'card_usd',
        buyerPhone: '+447700900123',
        buyerLocation: 'London, UK',
        idempotencyKey: 'idem-checkout-fail-003',
      }),
      db,
      store,
    )
    expect(failedRes.status).toBe(500)
    expect(
      await store.countActiveStockLocks(SEED_IDS.products.zuriSilkSlip),
    ).toBe(0)
    const leftover = await db
      .select()
      .from(orders)
      .where(eq(orders.idempotency_key, 'idem-checkout-fail-003'))
    expect(leftover).toHaveLength(0)
  })
})

describe('Phase 4: IntaSend webhook, simulate-payment guard, AT SMS & ledger splits', () => {
  it('rejects invalid webhook challenge (401), decrements PG stock atomically, inserts PENDING splits, releases Redis lock, sends SMS, and guards dev simulator', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.PUBLIC_BASE_URL = 'https://loomi.shop'
    process.env.INTASEND_WEBHOOK_CHALLENGE = 'super-secret-challenge'

    expect(verifyWebhookChallenge({ challenge: '' })).toBe(false)
    expect(verifyWebhookChallenge({ challenge: 12345 })).toBe(false)
    expect(verifyWebhookChallenge({ challenge: 'short' })).toBe(false)
    expect(verifyWebhookChallenge({ challenge: 'super-secret-challengX' })).toBe(
      false,
    )
    expect(verifyWebhookChallenge({ challenge: 'super-secret-challenge' })).toBe(
      true,
    )

    const store = createMemoryLockStore()

    const [beforeProduct] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    const initialStock = beforeProduct.stock_count

    const checkoutRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'L',
        deliveryMethod: 'pickup_mtaani',
        rail: 'mpesa_kes',
        buyerPhone: '0711223344',
        buyerLocation: 'Pickup Mtaani - Kilimani Yaya',
        idempotencyKey: 'idem-intasend-flow-1',
        stylistId: SEED_IDS.creators.amara,
      }),
      db,
      store,
    )
    expect(checkoutRes.status).toBe(201)
    const checkoutJson = (await checkoutRes.json()) as {
      orderRef: string
      trackingToken: string
      itemTotal: number
      deliveryFee: number
    }

    expect(
      await store.countActiveStockLocks(SEED_IDS.products.maasaiDenimJacket),
    ).toBe(1)

    // Invalid challenge rejected with 401
    const badChallengeRes = await handleIntasendWebhookPost(
      jsonRequest('http://localhost:3000/api/webhooks/intasend', 'POST', {
        challenge: 'wrong-challenge',
        api_ref: checkoutJson.orderRef,
        state: 'COMPLETE',
      }),
      db,
      store,
    )
    expect(badChallengeRes.status).toBe(401)

    // Valid IntaSend webhook confirms payment
    const goodWebhookRes = await handleIntasendWebhookPost(
      jsonRequest('http://localhost:3000/api/webhooks/intasend', 'POST', {
        challenge: 'super-secret-challenge',
        api_ref: checkoutJson.orderRef,
        state: 'COMPLETE',
        invoice_id: 'IS-INV-9988',
      }),
      db,
      store,
    )
    expect(goodWebhookRes.status).toBe(200)
    const webhookJson = (await goodWebhookRes.json()) as {
      ok: boolean
      idempotent: boolean
      status: string
      trackingUrl: string
    }
    expect(webhookJson.ok).toBe(true)
    expect(webhookJson.idempotent).toBe(false)
    expect(webhookJson.status).toBe('PAID_IN_ESCROW')
    expect(webhookJson.trackingUrl).toBe(
      `https://loomi.shop/t/${checkoutJson.trackingToken}`,
    )

    // PG stock decremented by 1 and Redis lock released
    const [afterProduct] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    expect(afterProduct.stock_count).toBe(initialStock - 1)
    expect(
      await store.countActiveStockLocks(SEED_IDS.products.maasaiDenimJacket),
    ).toBe(0)

    // PENDING ledger splits match calculateOrderSplits
    const [orderRow] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, checkoutJson.orderRef))
    const entries = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, orderRow.id))
    const expectedSplits = calculateOrderSplits({
      itemTotal: orderRow.item_total,
      stylistCommissionPct: beforeProduct.stylist_commission_pct,
      brandId: beforeProduct.brand_id,
      stylistId: SEED_IDS.creators.amara,
      allowStylistTagging: beforeProduct.allow_stylist_tagging,
    })

    const byType = new Map(entries.map((e) => [e.entry_type, e]))
    expect(byType.get('ESCROW_HOLD')?.amount).toBe(
      orderRow.item_total + orderRow.delivery_fee,
    )
    expect(byType.get('ESCROW_HOLD')?.status).toBe('PENDING')
    expect(byType.get('BRAND_SPLIT')?.amount).toBe(expectedSplits.brandSplit)
    expect(byType.get('BRAND_SPLIT')?.status).toBe('PENDING')
    expect(byType.get('STYLIST_SPLIT')?.amount).toBe(
      expectedSplits.stylistSplit,
    )
    expect(byType.get('STYLIST_SPLIT')?.recipient_id).toBe(
      SEED_IDS.creators.amara,
    )
    expect(byType.get('PLATFORM_FEE')?.amount).toBe(expectedSplits.platformFee)

    // Africa's Talking SMS outbox received tokenized tracking link
    const smsList = getSmsOutbox({ to: '254711223344' })
    expect(smsList).toHaveLength(1)
    expect(smsList[0].message).toContain(
      `https://loomi.shop/t/${checkoutJson.trackingToken}`,
    )

    // Idempotent webhook replay does not decrement stock or send a 2nd SMS
    const replayWebhookRes = await handleIntasendWebhookPost(
      jsonRequest('http://localhost:3000/api/webhooks/intasend', 'POST', {
        challenge: 'super-secret-challenge',
        api_ref: checkoutJson.orderRef,
        state: 'COMPLETE',
      }),
      db,
      store,
    )
    expect(replayWebhookRes.status).toBe(200)
    const replayWebhookJson = (await replayWebhookRes.json()) as {
      idempotent: boolean
    }
    expect(replayWebhookJson.idempotent).toBe(true)
    expect(getSmsOutbox({ to: '254711223344' })).toHaveLength(1)

    // Simulator endpoint: 403 in production, 403 with live IntaSend keys
    process.env.NODE_ENV = 'production'
    const prodSimRes = await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: checkoutJson.orderRef,
      }),
      db,
      store,
    )
    expect(prodSimRes.status).toBe(403)

    process.env.NODE_ENV = 'test'
    process.env.INTASEND_PUBLISHABLE_KEY = 'ISPubKey_live_1'
    process.env.INTASEND_SECRET_KEY = 'ISSecretKey_live_1'
    const liveKeysSimRes = await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: checkoutJson.orderRef,
      }),
      db,
      store,
    )
    expect(liveKeysSimRes.status).toBe(403)
  })
})

describe('Phase 4: Courier webhook, 48h escrow worker, dispute block & RETURNED_TO_SELLER', () => {
  it('rejects invalid courier secret/signature (401), handles DISPATCHED and DELIVERED -> 48h auto-release (PENDING -> AVAILABLE)', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.COURIER_WEBHOOK_SECRET = 'courier-hmac-secret'
    process.env.ESCROW_RELEASE_DELAY_MS = '35'

    const store = createMemoryLockStore()

    // Create & pay a fresh order via dev simulator
    const checkoutRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'M',
        deliveryMethod: 'pickup_mtaani',
        rail: 'mpesa_kes',
        buyerPhone: '0722000111',
        buyerLocation: 'Pickup Mtaani - CBD Moi Ave',
        idempotencyKey: 'idem-courier-flow-1',
        stylistId: SEED_IDS.creators.amara,
      }),
      db,
      store,
    )
    const { orderRef } = (await checkoutRes.json()) as { orderRef: string }

    const simRes = await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef,
      }),
      db,
      store,
    )
    expect(simRes.status).toBe(200)

    // Invalid courier auth -> 401
    const unauthRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        { event: 'DISPATCHED', orderRef },
        { 'x-courier-secret': 'wrong-secret' },
      ),
      db,
    )
    expect(unauthRes.status).toBe(401)

    // Valid HMAC-SHA256 signature for DISPATCHED
    const dispatchBody = JSON.stringify({ event: 'DISPATCHED', orderRef })
    const dispatchSig = signCourierWebhookPayload(
      dispatchBody,
      'courier-hmac-secret',
    )
    const dispatchRes = await handleCourierWebhookPost(
      new Request('http://localhost:3000/api/webhooks/courier', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-courier-signature': `sha256=${dispatchSig}`,
        },
        body: dispatchBody,
      }),
      db,
    )
    expect(dispatchRes.status).toBe(200)
    expect(((await dispatchRes.json()) as { status: string }).status).toBe(
      'DISPATCHED',
    )

    // DELIVERED via Bearer secret -> schedules 48h (35ms in test) release job
    const deliverRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        { event: 'DELIVERED', orderRef },
        { Authorization: 'Bearer courier-hmac-secret' },
      ),
      db,
    )
    expect(deliverRes.status).toBe(200)
    const deliverJson = (await deliverRes.json()) as {
      status: string
      escrowJobId: string
      delayMs: number
    }
    expect(deliverJson.status).toBe('DELIVERED')
    expect(deliverJson.escrowJobId).toMatch(/^escrow-/)
    expect(deliverJson.delayMs).toBe(35)

    const [orderRow] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, orderRef))
    expect(orderRow.delivered_at).not.toBeNull()

    // Wait for scheduled 48h (35ms) worker execution
    await waitForCondition(async () => {
      const [latest] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, orderRow.id))
      return latest?.status === 'RELEASED'
    })

    expect(getEscrowJobState(orderRow.id)?.status).toBe('completed')

    const releasedEntries = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, orderRow.id))
    for (const entry of releasedEntries) {
      if (entry.entry_type === 'ESCROW_HOLD') {
        expect(entry.status).toBe('PAID_OUT')
      } else {
        expect(entry.status).toBe('AVAILABLE')
      }
    }
  })

  it('blocks escrow release when DISPUTED and cancels timer on buyerConfirmed release', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Seeded LM-100002 is DELIVERED; simulate buyer dispute
    await db
      .update(orders)
      .set({
        status: 'DISPUTED',
        dispute_reason: 'Wrong size delivered',
        dispute_photo_url: '/api/uploads/issues/proof.jpg',
      })
      .where(eq(orders.id, SEED_IDS.orders.deliveredOrder))

    const blockedResult = await processEscrowRelease(
      SEED_IDS.orders.deliveredOrder,
      { db },
    )
    expect(blockedResult.released).toBe(false)
    expect(blockedResult.skipped).toBe(true)
    expect(blockedResult.status).toBe('DISPUTED')

    await expect(
      processEscrowRelease(SEED_IDS.orders.deliveredOrder, {
        db,
        throwOnBlocked: true,
      }),
    ).rejects.toBeInstanceOf(EscrowTransitionError)

    // Seeded LM-100001 is PAID_IN_ESCROW; buyerConfirmed releases immediately
    const confirmedResult = await processEscrowRelease(
      SEED_IDS.orders.escrowOrder,
      { db, buyerConfirmed: true },
    )
    expect(confirmedResult.released).toBe(true)
    expect(confirmedResult.status).toBe('RELEASED')

    const entries = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, SEED_IDS.orders.escrowOrder))
    for (const entry of entries) {
      if (entry.entry_type === 'ESCROW_HOLD') {
        expect(entry.status).toBe('PAID_OUT')
      } else {
        expect(entry.status).toBe('AVAILABLE')
      }
    }
  })

  it('RETURNED_TO_SELLER cancels STYLIST_SPLIT, restores +1 stock, handles missedPickup deduction, guards RELEASED/PENDING_PAY (409), and is retry-safe', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.COURIER_WEBHOOK_SECRET = 'courier-secret-test'
    process.env.ESCROW_RELEASE_DELAY_MS = '60000'

    const store = createMemoryLockStore()

    // 1) Order with missedPickup: true (deducts delivery_fee)
    const [prodBefore] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))

    const chk1 = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'M',
        deliveryMethod: 'pickup_mtaani',
        rail: 'mpesa_kes',
        buyerPhone: '0722111222',
        buyerLocation: 'Pickup Mtaani - Westlands Sarit',
        idempotencyKey: 'idem-return-missed-1',
        stylistId: SEED_IDS.creators.amara,
      }),
      db,
      store,
    )
    const { orderRef: ref1 } = (await chk1.json()) as { orderRef: string }
    await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: ref1,
      }),
      db,
      store,
    )

    // Mark DELIVERED first so a 48h job is scheduled
    await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        { event: 'DELIVERED', orderRef: ref1 },
        { 'x-courier-secret': 'courier-secret-test' },
      ),
      db,
    )

    const [order1] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, ref1))
    expect(getEscrowJobState(order1.id)?.status).toBe('scheduled')

    const [stockAfterPay1] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    expect(stockAfterPay1.stock_count).toBe(prodBefore.stock_count - 1)

    const returnMissedRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        {
          event: 'RETURNED_TO_SELLER',
          orderRef: ref1,
          missedPickup: true,
          reason: 'Buyer missed 72h locker window',
        },
        { 'x-courier-secret': 'courier-secret-test' },
      ),
      db,
    )
    expect(returnMissedRes.status).toBe(200)
    const returnMissedJson = (await returnMissedRes.json()) as {
      status: string
      refundAmount: number
      deduction: number
    }
    const expectedMissed = calculateReturnRefund({
      itemTotal: order1.item_total,
      deliveryFee: order1.delivery_fee,
      missedPickup: true,
    })
    expect(returnMissedJson.status).toBe('REFUNDED')
    expect(returnMissedJson.refundAmount).toBe(expectedMissed.refundAmount)
    expect(returnMissedJson.deduction).toBe(order1.delivery_fee)

    // Scheduled 48h job cancelled
    expect(getEscrowJobState(order1.id)?.status).toBe('cancelled')

    // Stock restored +1
    const [stockAfterReturn1] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    expect(stockAfterReturn1.stock_count).toBe(prodBefore.stock_count)

    // Splits zeroed, ESCROW_HOLD PAID_OUT, REFUND entry inserted
    const entries1 = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, order1.id))
    const byType1 = new Map(entries1.map((e) => [e.entry_type, e]))
    expect(byType1.get('STYLIST_SPLIT')?.amount).toBe(0)
    expect(byType1.get('BRAND_SPLIT')?.amount).toBe(0)
    expect(byType1.get('PLATFORM_FEE')?.amount).toBe(0)
    expect(byType1.get('ESCROW_HOLD')?.status).toBe('PAID_OUT')
    expect(byType1.get('REFUND')?.amount).toBe(expectedMissed.refundAmount)
    expect(byType1.get('REFUND')?.status).toBe('PAID_OUT')

    // 2) Full refund when missedPickup: false + retry-safety on transient B2C error
    const chk2 = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.zuriSilkSlip,
        selectedSize: 'S',
        deliveryMethod: 'same_day_rider',
        rail: 'mpesa_kes',
        buyerPhone: '0733444555',
        buyerLocation: 'Kilimani',
        idempotencyKey: 'idem-return-retry-2',
      }),
      db,
      store,
    )
    const { orderRef: ref2 } = (await chk2.json()) as { orderRef: string }
    await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: ref2,
      }),
      db,
      store,
    )

    const [order2] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, ref2))
    const [stockBeforeReturn2] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.zuriSilkSlip))

    // First attempt fails external refund -> stays RETURNED_TO_SELLER with +1 stock & 1 REFUND entry
    await expect(
      processReturnedToSeller(order2.id, {
        missedPickup: false,
        db,
        initiateRefund: async () => {
          throw new Error('Simulated IntaSend B2C timeout')
        },
      }),
    ).rejects.toThrow('Simulated IntaSend B2C timeout')

    const [midOrder2] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order2.id))
    expect(midOrder2.status).toBe('RETURNED_TO_SELLER')

    // Retry succeeds without double-restoring stock or duplicating REFUND ledger row
    const retryResult = await processReturnedToSeller(order2.id, {
      missedPickup: false,
      db,
      initiateRefund: async (input) => ({
        mode: 'mock',
        refundId: 'rf_retry_ok',
        status: 'COMPLETED',
        amount: input.amount,
        currency: input.currency,
      }),
    })
    expect(retryResult.status).toBe('REFUNDED')
    expect(retryResult.deduction).toBe(0)
    expect(retryResult.refundAmount).toBe(
      order2.item_total + order2.delivery_fee,
    )

    const [stockAfterRetry2] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.zuriSilkSlip))
    expect(stockAfterRetry2.stock_count).toBe(
      stockBeforeReturn2.stock_count + 1,
    )

    const refundEntries2 = await db
      .select()
      .from(ledger_entries)
      .where(
        and(
          eq(ledger_entries.order_id, order2.id),
          eq(ledger_entries.entry_type, 'REFUND'),
        ),
      )
    expect(refundEntries2).toHaveLength(1)

    // 3) 409 on RELEASED order
    const releasedReturnRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        {
          event: 'RETURNED_TO_SELLER',
          orderId: SEED_IDS.orders.releasedDiasporaOrder,
          missedPickup: false,
        },
        { 'x-courier-secret': 'courier-secret-test' },
      ),
      db,
    )
    expect(releasedReturnRes.status).toBe(409)
  })

  it('guards concurrent RETURNED_TO_SELLER webhooks with per-order in-flight lock (only 1 external refund call, 409 REFUND_IN_PROGRESS) and releases lock for sequential retry after failure', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.COURIER_WEBHOOK_SECRET = 'courier-secret-race'
    process.env.INTASEND_WEBHOOK_CHALLENGE = 'race-challenge'

    const store = createMemoryLockStore()

    const [prodBefore] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))

    // Order 1: concurrent RETURNED_TO_SELLER webhooks during slow 60ms IntaSend B2C call
    const chk1 = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'M',
        deliveryMethod: 'pickup_mtaani',
        rail: 'mpesa_kes',
        buyerPhone: '0722888999',
        buyerLocation: 'Pickup Mtaani - Westlands',
        idempotencyKey: 'idem-return-concurrent-1',
      }),
      db,
      store,
    )
    expect(chk1.status).toBe(201)
    const { orderRef: ref1 } = (await chk1.json()) as { orderRef: string }

    const sim1 = await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: ref1,
      }),
      db,
      store,
    )
    expect(sim1.status).toBe(200)

    // Enable live IntaSend client and install a 60ms-delayed fetch spy on /send-money/initiate/
    process.env.INTASEND_PUBLISHABLE_KEY = 'ISPubKey_test_race'
    process.env.INTASEND_SECRET_KEY = 'ISSecretKey_test_race'
    process.env.INTASEND_IS_TEST = 'true'

    let sendMoneyCalls = 0
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/send-money/initiate/')) {
          sendMoneyCalls += 1
          await new Promise((resolve) => setTimeout(resolve, 60))
          return new Response(
            JSON.stringify({
              invoice: { invoice_id: `is_b2c_rf_${sendMoneyCalls}` },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      })

    const [resA, resB] = await Promise.all([
      handleCourierWebhookPost(
        jsonRequest(
          'http://localhost:3000/api/webhooks/courier',
          'POST',
          {
            event: 'RETURNED_TO_SELLER',
            orderRef: ref1,
            missedPickup: false,
          },
          { 'x-courier-secret': 'courier-secret-race' },
        ),
        db,
        store,
      ),
      handleCourierWebhookPost(
        jsonRequest(
          'http://localhost:3000/api/webhooks/courier',
          'POST',
          {
            event: 'RETURNED_TO_SELLER',
            orderRef: ref1,
            missedPickup: false,
          },
          { 'x-courier-secret': 'courier-secret-race' },
        ),
        db,
        store,
      ),
    ])

    expect(sendMoneyCalls).toBe(1)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const statuses = [resA.status, resB.status].sort((a, b) => a - b)
    expect(statuses).toEqual([200, 409])

    const winnerRes = resA.status === 200 ? resA : resB
    const conflictRes = resA.status === 409 ? resA : resB
    expect(((await winnerRes.json()) as { status: string }).status).toBe(
      'REFUNDED',
    )
    const conflictJson = (await conflictRes.json()) as {
      ok: boolean
      code: string
    }
    expect(conflictJson.ok).toBe(false)
    expect(conflictJson.code).toBe('REFUND_IN_PROGRESS')

    const [order1] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, ref1))
    expect(order1.status).toBe('REFUNDED')

    const [prodAfter1] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    expect(prodAfter1.stock_count).toBe(prodBefore.stock_count)

    const refunds1 = await db
      .select()
      .from(ledger_entries)
      .where(
        and(
          eq(ledger_entries.order_id, order1.id),
          eq(ledger_entries.entry_type, 'REFUND'),
        ),
      )
    expect(refunds1).toHaveLength(1)

    // Order 2: transient external refund failure releases lock so sequential retry recovers cleanly
    delete process.env.INTASEND_PUBLISHABLE_KEY
    delete process.env.INTASEND_SECRET_KEY

    const [prod2Before] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.zuriSilkSlip))

    const chk2 = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.zuriSilkSlip,
        selectedSize: 'M',
        deliveryMethod: 'same_day_rider',
        rail: 'mpesa_kes',
        buyerPhone: '0733999000',
        buyerLocation: 'Kilimani',
        idempotencyKey: 'idem-return-sequential-retry-2',
      }),
      db,
      store,
    )
    expect(chk2.status).toBe(201)
    const { orderRef: ref2 } = (await chk2.json()) as { orderRef: string }
    await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: ref2,
      }),
      db,
      store,
    )

    process.env.INTASEND_PUBLISHABLE_KEY = 'ISPubKey_test_race'
    process.env.INTASEND_SECRET_KEY = 'ISSecretKey_test_race'

    let retryAttempt = 0
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/send-money/initiate/')) {
        retryAttempt += 1
        if (retryAttempt === 1) {
          return new Response(JSON.stringify({ error: 'Upstream timeout' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({ invoice: { invoice_id: 'is_b2c_rf_recovered' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const failRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        { event: 'RETURNED_TO_SELLER', orderRef: ref2, missedPickup: false },
        { 'x-courier-secret': 'courier-secret-race' },
      ),
      db,
      store,
    )
    expect(failRes.status).toBe(500)

    const [midOrder2] = await db
      .select()
      .from(orders)
      .where(eq(orders.ref_code, ref2))
    expect(midOrder2.status).toBe('RETURNED_TO_SELLER')

    // Sequential retry MUST succeed because finally released the per-order lock
    const recoverRes = await handleCourierWebhookPost(
      jsonRequest(
        'http://localhost:3000/api/webhooks/courier',
        'POST',
        { event: 'RETURNED_TO_SELLER', orderRef: ref2, missedPickup: false },
        { 'x-courier-secret': 'courier-secret-race' },
      ),
      db,
      store,
    )
    expect(recoverRes.status).toBe(200)
    expect(((await recoverRes.json()) as { status: string }).status).toBe(
      'REFUNDED',
    )

    const [prod2After] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.zuriSilkSlip))
    expect(prod2After.stock_count).toBe(prod2Before.stock_count)

    const refunds2 = await db
      .select()
      .from(ledger_entries)
      .where(
        and(
          eq(ledger_entries.order_id, midOrder2.id),
          eq(ledger_entries.entry_type, 'REFUND'),
        ),
      )
    expect(refunds2).toHaveLength(1)
  })

  it('enforces stylistId mismatch (409 IDEMPOTENCY_CONFLICT) and reconstructs card_usd checkoutUrl & message in DB idempotency fallback after 900s cache expiry', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.PUBLIC_BASE_URL = 'https://loomi.shop'

    let fakeNow = 1_700_000_000_000
    const store = createMemoryLockStore({ now: () => fakeNow })

    const cardPayload = {
      productId: SEED_IDS.products.maasaiDenimJacket,
      selectedSize: 'M',
      deliveryMethod: 'dhl_diaspora',
      rail: 'card_usd',
      buyerPhone: '+447700900456',
      buyerLocation: 'London, UK',
      idempotencyKey: 'idem-db-fallback-card-1',
      stylistId: SEED_IDS.creators.amara,
      videoId: SEED_IDS.videos.amaraLook1,
    }

    const freshRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', cardPayload),
      db,
      store,
      fakeNow,
    )
    expect(freshRes.status).toBe(201)
    const freshJson = (await freshRes.json()) as {
      orderRef: string
      trackingToken: string
      rail: string
      checkoutUrl?: string
      message: string
      idempotentReplay: boolean
    }
    expect(freshJson.rail).toBe('card_usd')
    expect(freshJson.checkoutUrl).toBe(
      `https://loomi.shop/t/${freshJson.trackingToken}`,
    )
    expect(freshJson.message).toBe(CARD_CHECKOUT_MESSAGE)
    expect(freshJson.message).not.toContain('M-Pesa')

    // Advance clock beyond CHECKOUT_IDEMPOTENCY_TTL_SEC (900s) so cache expires -> forces DB fallback
    fakeNow += 901 * 1000
    expect(
      await store.getIdempotency('checkout', cardPayload.idempotencyKey, fakeNow),
    ).toBeNull()

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    // Mismatched stylistId (null instead of amara) MUST fail with 409 IDEMPOTENCY_CONFLICT
    const mismatchNullRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        ...cardPayload,
        stylistId: null,
        videoId: null,
      }),
      db,
      store,
      fakeNow,
    )
    expect(mismatchNullRes.status).toBe(409)
    expect(
      ((await mismatchNullRes.json()) as { code: string }).code,
    ).toBe('IDEMPOTENCY_CONFLICT')

    // Mismatched stylistId (another creator) MUST fail with 409 IDEMPOTENCY_CONFLICT
    const mismatchOtherRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        ...cardPayload,
        stylistId: SEED_IDS.creators.milaOfficial,
        videoId: null,
      }),
      db,
      store,
      fakeNow,
    )
    expect(mismatchOtherRes.status).toBe(409)
    expect(
      ((await mismatchOtherRes.json()) as { code: string }).code,
    ).toBe('IDEMPOTENCY_CONFLICT')

    // Identical card_usd replay after cache expiry returns 200 with checkoutUrl & card message without charging again
    const replayRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', cardPayload),
      db,
      store,
      fakeNow,
    )
    expect(replayRes.status).toBe(200)
    const replayJson = (await replayRes.json()) as typeof freshJson
    expect(replayJson.idempotentReplay).toBe(true)
    expect(replayJson.orderRef).toBe(freshJson.orderRef)
    expect(replayJson.rail).toBe('card_usd')
    expect(replayJson.checkoutUrl).toBe(freshJson.checkoutUrl)
    expect(replayJson.message).toBe(CARD_CHECKOUT_MESSAGE)
    expect(replayJson.message).not.toContain('M-Pesa')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('Phase 4: UI SSR sanity for StkStatusPoller & CheckoutSheet', () => {
  it('renders StkStatusPoller with LOOMI ESCROW payee, simulator button when pending, and /t/:token link when paid', () => {
    const pendingHtml = renderToStaticMarkup(
      createElement(StkStatusPoller, {
        orderRef: 'LM-555111',
        trackingToken: 'trk_abc123',
        initialStatus: 'PENDING_PAY',
        rail: 'mpesa_kes',
        grandTotal: 4700,
        currency: 'KES',
        canSimulate: true,
      }),
    )
    expect(pendingHtml).toContain('LM-555111')
    expect(pendingHtml).toContain('LOOMI ESCROW')
    expect(pendingHtml).toContain('Simulate Payment Success')
    expect(pendingHtml).not.toContain('href="/t/trk_abc123"')

    const paidHtml = renderToStaticMarkup(
      createElement(StkStatusPoller, {
        orderRef: 'LM-555111',
        trackingToken: 'trk_abc123',
        initialStatus: 'PAID_IN_ESCROW',
        rail: 'mpesa_kes',
        grandTotal: 4700,
        currency: 'KES',
        canSimulate: true,
      }),
    )
    expect(paidHtml).toContain('Payment Confirmed in Loomi Escrow')
    expect(paidHtml).toContain('href="/t/trk_abc123"')
    expect(paidHtml).not.toContain('Simulate Payment Success')

    // CheckoutSheet renders cleanly when videoId is passed
    const sheetHtml = renderToStaticMarkup(
      createElement(CheckoutSheet, {
        open: true,
        onClose: () => {},
        videoId: SEED_IDS.videos.amaraLook1,
        items: [
          {
            id: SEED_IDS.products.maasaiDenimJacket,
            slug: 'maasai-shuka-denim-jacket',
            title: 'Maasai Shuka Panel Denim Jacket',
            price_kes: 4500,
            price_usd: 3500,
            sizes_json: ['S', 'M', 'L'],
            stock_count: 5,
            allow_stylist_tagging: true,
            stylist_commission_pct: 10,
            image_url: null,
            brand_id: SEED_IDS.creators.kawangwareStudio,
            brandHandle: 'kawangware_studio',
            brandName: 'Kawangware Studio',
            stylistId: SEED_IDS.creators.amara,
            stylistHandle: 'amara',
          },
        ],
      }),
    )
    expect(sheetHtml).toContain('Escrow-Protected Checkout')
  })
})
