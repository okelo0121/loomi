import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@/db'
import {
  creators,
  ledger_entries,
  orders,
  products,
  store_connections,
} from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import { getDeliveryFee } from '@/lib/business-rules'
import { handleCheckoutPost } from '@/routes/api/checkout'
import { handlePaystackVerifyRequest } from '@/routes/api/payments.paystack.verify'
import {
  handlePaystackSubaccountGet,
  handlePaystackSubaccountPost,
} from '@/routes/api/studio.paystack-subaccount'
import { handlePaystackWebhookPost } from '@/routes/api/webhooks.paystack'
import { buildSessionCookie } from '@/server/auth'
import { encryptStoreSecret } from '@/server/providers/store-sync'
import {
  buildGuestReceiptEmail,
  formatPaystackMpesaPhone,
  signPaystackWebhookPayload,
  verifyPaystackWebhookSignature,
} from '@/server/providers/paystack'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'
import { clearMemoryLockStore, createMemoryLockStore } from '@/server/redis'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearMemoryLockStore()
  clearSmsOutbox()
  delete process.env.PAYSTACK_SECRET_KEY
  delete process.env.PAYSTACK_PUBLIC_KEY
  delete process.env.LOOMI_PLATFORM_FEE_PERCENT
  delete process.env.PUBLIC_BASE_URL
  delete process.env.MOBILESASA_TOKEN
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

describe('Paystack Kenya M-Pesa STK Push, Card, Subaccounts & Direct Settlement', () => {
  it('formats Kenyan M-Pesa phones, fallback guest emails, and verifies HMAC-SHA512 webhook signatures', () => {
    expect(formatPaystackMpesaPhone('0712345678')).toBe('+254712345678')
    expect(formatPaystackMpesaPhone('254712345678')).toBe('+254712345678')
    expect(formatPaystackMpesaPhone('+254712345678')).toBe('+254712345678')

    expect(buildGuestReceiptEmail('254712345678')).toBe(
      '254712345678@guest.loomi.shop',
    )
    expect(buildGuestReceiptEmail('254712345678', 'buyer@example.com')).toBe(
      'buyer@example.com',
    )

    const raw = JSON.stringify({ event: 'charge.success', data: { reference: 'LM-123' } })
    const secret = 'sk_test_paystack_secret_12345'
    const sig = signPaystackWebhookPayload(raw, secret)
    expect(verifyPaystackWebhookSignature(raw, sig, secret)).toBe(true)
    expect(verifyPaystackWebhookSignature(raw, 'bad-signature', secret)).toBe(
      false,
    )
    expect(verifyPaystackWebhookSignature(`${raw} `, sig, secret)).toBe(false)
  })

  it('creates and saves a Paystack subaccount with LOOMI_PLATFORM_FEE_PERCENT (default 3%)', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.PAYSTACK_SECRET_KEY = 'sk_test_subaccount_key'
    process.env.LOOMI_PLATFORM_FEE_PERCENT = '3'

    let capturedBody: Record<string, unknown> | null = null
    let capturedUrl = ''
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input, init) => {
      capturedUrl = String(input)
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      return new Response(
        JSON.stringify({
          status: true,
          message: 'Subaccount created',
          data: {
            subaccount_code: 'ACCT_kenya_zuri_001',
            business_name: 'Zuri Atelier Nairobi',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const cookie = buildSessionCookie({
      creatorId: SEED_IDS.creators.zuriAtelier,
      handle: 'zuri_atelier',
    })

    const postRes = await handlePaystackSubaccountPost(
      jsonRequest(
        'http://localhost:3000/api/studio/paystack-subaccount',
        'POST',
        {
          businessName: 'Zuri Atelier Nairobi',
          settlementBank: 'MPPAYBILL',
          accountNumber: '522522:1104892301',
        },
        { Cookie: cookie },
      ),
      db,
    )

    expect(postRes.status).toBe(200)
    const postJson = (await postRes.json()) as {
      ok: boolean
      mode: string
      paystackSubaccountCode: string
      platformFeePercent: number
    }
    expect(postJson.ok).toBe(true)
    expect(postJson.mode).toBe('paystack')
    expect(postJson.paystackSubaccountCode).toBe('ACCT_kenya_zuri_001')
    expect(postJson.platformFeePercent).toBe(3)

    expect(capturedUrl).toBe('https://api.paystack.co/subaccount')
    expect(capturedBody).toMatchObject({
      business_name: 'Zuri Atelier Nairobi',
      settlement_bank: 'MPPAYBILL',
      account_number: '522522:1104892301',
      percentage_charge: 3,
    })

    const [creatorRow] = await db
      .select()
      .from(creators)
      .where(eq(creators.id, SEED_IDS.creators.zuriAtelier))
      .limit(1)
    expect(creatorRow.paystack_subaccount_code).toBe('ACCT_kenya_zuri_001')
    expect(creatorRow.paystack_settlement_bank).toBe('MPPAYBILL')
    expect(creatorRow.paystack_account_number).toBe('522522:1104892301')

    const getRes = await handlePaystackSubaccountGet(
      new Request('http://localhost:3000/api/studio/paystack-subaccount', {
        headers: { Cookie: cookie },
      }),
      db,
    )
    expect(getRes.status).toBe(200)
    const getJson = (await getRes.json()) as {
      ok: boolean
      subaccount: { paystackSubaccountCode: string }
    }
    expect(getJson.subaccount.paystackSubaccountCode).toBe(
      'ACCT_kenya_zuri_001',
    )
  })

  it('initializes Paystack M-Pesa STK Push and Card transactions with subaccount split & bearer=subaccount', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.PAYSTACK_SECRET_KEY = 'sk_test_checkout_key'
    process.env.PUBLIC_BASE_URL = 'https://loomi.shop'

    // Link subaccount on Kawangware Studio
    await db
      .update(creators)
      .set({
        paystack_subaccount_code: 'ACCT_kawangware_split',
        paystack_business_name: 'Kawangware Studio',
      })
      .where(eq(creators.id, SEED_IDS.creators.kawangwareStudio))

    const store = createMemoryLockStore()
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >
      calls.push({ url, body })

      if (url.endsWith('/charge')) {
        return new Response(
          JSON.stringify({
            status: true,
            message: 'Charge attempted',
            data: {
              reference: body.reference,
              status: 'pay_offline',
              display_text: 'Please complete the M-Pesa prompt on your phone',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      return new Response(
        JSON.stringify({
          status: true,
          message: 'Authorization URL created',
          data: {
            authorization_url: 'https://checkout.paystack.com/loomi-card-test',
            access_code: 'ac_loomi_999',
            reference: body.reference,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    // 1. M-Pesa STK Push
    const mpesaRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'M',
        deliveryMethod: 'pickup_mtaani',
        rail: 'mpesa_kes',
        buyerPhone: '0712345678',
        buyerLocation: 'Pickup Mtaani - Westlands Sarit',
        idempotencyKey: 'idem-ps-mpesa-1',
      }),
      db,
      store,
    )
    expect(mpesaRes.status).toBe(201)
    const mpesaJson = (await mpesaRes.json()) as {
      ok: boolean
      orderRef: string
      provider: string
      grandTotal: number
      canSimulate: boolean
    }
    expect(mpesaJson.provider).toBe('paystack')
    expect(mpesaJson.canSimulate).toBe(false)

    const expectedKesTotal =
      4500 + getDeliveryFee('pickup_mtaani', 'mpesa_kes')
    expect(calls[0].url).toBe('https://api.paystack.co/charge')
    expect(calls[0].body).toMatchObject({
      currency: 'KES',
      amount: Math.round(expectedKesTotal * 100),
      email: '254712345678@guest.loomi.shop',
      reference: mpesaJson.orderRef,
      mobile_money: {
        phone: '+254712345678',
        provider: 'mpesa',
      },
      subaccount: 'ACCT_kawangware_split',
      bearer: 'subaccount',
    })

    // 2. Card / Checkout (USD)
    const cardRes = await handleCheckoutPost(
      jsonRequest('http://localhost:3000/api/checkout', 'POST', {
        productId: SEED_IDS.products.maasaiDenimJacket,
        selectedSize: 'L',
        deliveryMethod: 'dhl_diaspora',
        rail: 'card_usd',
        buyerPhone: '+447700900123',
        buyerLocation: 'London, UK',
        idempotencyKey: 'idem-ps-card-1',
      }),
      db,
      store,
    )
    expect(cardRes.status).toBe(201)
    const cardJson = (await cardRes.json()) as {
      ok: boolean
      orderRef: string
      trackingToken: string
      checkoutUrl?: string
      accessCode?: string
      provider?: string
    }
    expect(cardJson.provider).toBe('paystack')
    expect(cardJson.checkoutUrl).toBe(
      'https://checkout.paystack.com/loomi-card-test',
    )
    expect(cardJson.accessCode).toBe('ac_loomi_999')

    expect(calls[1].url).toBe('https://api.paystack.co/transaction/initialize')
    expect(calls[1].body).toMatchObject({
      currency: 'USD',
      amount: 3500 + getDeliveryFee('dhl_diaspora', 'card_usd'),
      email: '447700900123@guest.loomi.shop',
      reference: cardJson.orderRef,
      subaccount: 'ACCT_kawangware_split',
      bearer: 'subaccount',
    })
  })

  it('verifies Paystack webhook HMAC-SHA512, transitions to SETTLED_INSTANT, pushes Shopify orderCreate, sends SMS, and supports verify fallback idempotently', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const secret = 'sk_test_paystack_webhook_secret'
    process.env.PAYSTACK_SECRET_KEY = secret
    process.env.PUBLIC_BASE_URL = 'https://loomi.shop'

    // Connect Shopify store to Kawangware Studio and link Maasai Denim Jacket
    const [conn] = await db
      .insert(store_connections)
      .values({
        creator_id: SEED_IDS.creators.kawangwareStudio,
        platform: 'shopify',
        store_url: 'https://kawangware-shop.myshopify.com',
        api_key_encrypted: encryptStoreSecret('shpat_paystack_test'),
        api_secret_encrypted: encryptStoreSecret('shpat_paystack_test'),
        webhook_secret: 'whsec_test',
        status: 'connected',
      })
      .returning()

    await db
      .update(products)
      .set({
        stock_count: 4,
        store_connection_id: conn.id,
        external_product_id: 'gid://shopify/Product/8801',
        external_variant_map_json: {
          M: 'gid://shopify/ProductVariant/9901',
        },
      })
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))

    const [pendingOrder] = await db
      .insert(orders)
      .values({
        ref_code: 'LM-PS-4401',
        tracking_token: 'trk_ps_4401',
        buyer_phone: '254712345678',
        buyer_location: 'Pickup Mtaani - Westlands Sarit',
        rail: 'mpesa_kes',
        delivery_method: 'pickup_mtaani',
        delivery_fee: 200,
        item_total: 4500,
        status: 'PENDING_PAY',
        product_id: SEED_IDS.products.maasaiDenimJacket,
        stylist_id: SEED_IDS.creators.amara,
        selected_size: 'M',
        idempotency_key: 'idem-ps-wh-4401',
      })
      .returning()

    const store = createMemoryLockStore()
    await store.acquireStockLock(
      SEED_IDS.products.maasaiDenimJacket,
      pendingOrder.ref_code,
    )

    let shopifyOrderCreateCalled = false
    let shopifyPayload: Record<string, unknown> | null = null

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('kawangware-shop.myshopify.com/admin/api/')) {
        shopifyOrderCreateCalled = true
        shopifyPayload = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >
        return new Response(
          JSON.stringify({
            data: {
              orderCreate: {
                order: {
                  id: 'gid://shopify/Order/770123',
                  name: '#1234',
                },
                userErrors: [],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const webhookBody = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 90123456,
        reference: pendingOrder.ref_code,
        status: 'success',
        amount: 470000,
        currency: 'KES',
        channel: 'mobile_money',
      },
    })

    // Invalid signature -> 401
    const invalidRes = await handlePaystackWebhookPost(
      new Request('http://localhost:3000/api/webhooks/paystack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': 'deadbeef',
        },
        body: webhookBody,
      }),
      db,
      store,
    )
    expect(invalidRes.status).toBe(401)

    // Valid HMAC-SHA512 signature -> SETTLED_INSTANT + Shopify orderCreate + SMS
    const validSig = signPaystackWebhookPayload(webhookBody, secret)
    const okRes = await handlePaystackWebhookPost(
      new Request('http://localhost:3000/api/webhooks/paystack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': validSig,
        },
        body: webhookBody,
      }),
      db,
      store,
    )
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      ok: boolean
      idempotent: boolean
      status: string
      externalOrderId?: string
      trackingUrl?: string
    }
    expect(okJson.ok).toBe(true)
    expect(okJson.idempotent).toBe(false)
    expect(okJson.status).toBe('SETTLED_INSTANT')
    expect(okJson.externalOrderId).toBe('gid://shopify/Order/770123')
    expect(okJson.trackingUrl).toBe('https://loomi.shop/t/trk_ps_4401')

    expect(shopifyOrderCreateCalled).toBe(true)
    const shopifyVars = (shopifyPayload as { variables?: Record<string, unknown> } | null)
      ?.variables
    expect(shopifyVars?.options).toMatchObject({
      inventoryBehaviour: 'DECREMENT_IGNORING_POLICY',
    })

    // Stock decremented (4 -> 3) and reservation lock released
    const [prodAfter] = await db
      .select()
      .from(products)
      .where(eq(products.id, SEED_IDS.products.maasaiDenimJacket))
    expect(prodAfter.stock_count).toBe(3)
    expect(
      await store.countActiveStockLocks(SEED_IDS.products.maasaiDenimJacket),
    ).toBe(0)

    // Ledger splits marked AVAILABLE immediately on SETTLED_INSTANT
    const entries = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, pendingOrder.id))
    const brandSplit = entries.find((e) => e.entry_type === 'BRAND_SPLIT')
    expect(brandSplit?.status).toBe('AVAILABLE')

    // Tracking SMS sent with /t/trk_ps_4401
    const sms = getSmsOutbox()
    expect(sms.length).toBe(1)
    expect(sms[0].message).toContain('https://loomi.shop/t/trk_ps_4401')

    // Fallback /api/payments/paystack/verify is idempotent when already SETTLED_INSTANT
    const verifyRes = await handlePaystackVerifyRequest(
      jsonRequest('http://localhost:3000/api/payments/paystack/verify', 'POST', {
        reference: pendingOrder.ref_code,
      }),
      db,
      store,
    )
    expect(verifyRes.status).toBe(200)
    const verifyJson = (await verifyRes.json()) as {
      ok: boolean
      verified: boolean
      idempotent: boolean
      status: string
    }
    expect(verifyJson.ok).toBe(true)
    expect(verifyJson.verified).toBe(true)
    expect(verifyJson.idempotent).toBe(true)
    expect(verifyJson.status).toBe('SETTLED_INSTANT')
  })

  it('finalizes a PENDING_PAY order via /api/payments/paystack/verify fallback when webhook has not arrived yet', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.PAYSTACK_SECRET_KEY = 'sk_test_verify_fallback'
    process.env.PUBLIC_BASE_URL = 'https://loomi.shop'

    const [pendingOrder] = await db
      .insert(orders)
      .values({
        ref_code: 'LM-PS-5502',
        tracking_token: 'trk_ps_5502',
        buyer_phone: '254799000111',
        buyer_location: 'Kilimani, Nairobi',
        rail: 'mpesa_kes',
        delivery_method: 'same_day_rider',
        delivery_fee: 450,
        item_total: 4500,
        status: 'PENDING_PAY',
        product_id: SEED_IDS.products.maasaiDenimJacket,
        selected_size: 'S',
        idempotency_key: 'idem-ps-verify-5502',
      })
      .returning()

    const store = createMemoryLockStore()

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: true,
          message: 'Verification successful',
          data: {
            id: 777666555,
            status: 'success',
            reference: pendingOrder.ref_code,
            amount: 495000,
            currency: 'KES',
            channel: 'mobile_money',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const verifyRes = await handlePaystackVerifyRequest(
      new Request(
        `http://localhost:3000/api/payments/paystack/verify?reference=${encodeURIComponent(pendingOrder.ref_code)}`,
      ),
      db,
      store,
    )
    expect(verifyRes.status).toBe(200)
    const verifyJson = (await verifyRes.json()) as {
      ok: boolean
      verified: boolean
      idempotent: boolean
      status: string
    }
    expect(verifyJson.ok).toBe(true)
    expect(verifyJson.verified).toBe(true)
    expect(verifyJson.idempotent).toBe(false)
    expect(verifyJson.status).toBe('SETTLED_INSTANT')
  })
})
