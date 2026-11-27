import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@/db'
import { orders, products, store_connections } from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import { getEnv } from '@/lib/env'
import { handleAuthOtpPost } from '@/routes/api/auth.otp'
import { handleDevSimulatePaymentPost } from '@/routes/api/dev.simulate-payment'
import { handleShopifyAuthGet } from '@/routes/api/store.shopify-auth'
import { handleShopifyCallbackGet } from '@/routes/api/store.shopify-callback'
import {
  handleStudioProductsGet,
} from '@/routes/api/studio.products'
import {
  handleStudioStoreConnectDelete,
  handleStudioStoreConnectGet,
  handleStudioStoreConnectPost,
} from '@/routes/api/studio.store.connect'
import { handleStudioStoreSyncPost } from '@/routes/api/studio.store.sync'
import { handleStudioWalletGet } from '@/routes/api/studio.wallet'
import { handleIntasendWebhookPost } from '@/routes/api/webhooks.intasend'
import { handleStoreWebhookPost } from '@/routes/api/webhooks.store.$connectionId'
import { clearAuthOtps } from '@/server/auth'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'
import {
  decryptStoreSecret,
  encryptStoreSecret,
  normalizeShopifyShopDomain,
  signShopifyOAuthParams,
  signStoreWebhookPayload,
} from '@/server/providers/store-sync'
import {
  clearMemoryEscrowQueue,
  getEscrowJobState,
} from '@/server/queue'
import { clearMemoryLockStore } from '@/server/redis'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearAuthOtps()
  clearSmsOutbox()
  clearMemoryLockStore()
  clearMemoryEscrowQueue()
  vi.restoreAllMocks()
  delete process.env.MOBILESASA_TOKEN
  delete process.env.AT_API_KEY
  delete process.env.SHOPIFY_CLIENT_ID
  delete process.env.SHOPIFY_CLIENT_SECRET
  delete process.env.SHOPIFY_REDIRECT_URI
  process.env.NODE_ENV = 'test'

  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

function extractCookieValue(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy()
  return setCookieHeader!.split(';')[0]
}

function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  cookie?: string,
): Request {
  const headers: Record<string, string> = {}
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (cookie) {
    headers.Cookie = cookie
  }
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

async function loginAsSeedBrand(
  db: Awaited<ReturnType<typeof createTestDb>>['db'],
): Promise<string> {
  const sendRes = await handleAuthOtpPost(
    jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
      action: 'send',
      phone: '254711345601', // @soko_denim
    }),
    db,
  )
  const sendJson = (await sendRes.json()) as { devOtp: string }
  const verifyRes = await handleAuthOtpPost(
    jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
      action: 'verify',
      phone: '254711345601',
      code: sendJson.devOtp,
    }),
    db,
  )
  expect(verifyRes.status).toBe(200)
  return extractCookieValue(verifyRes.headers.get('Set-Cookie'))
}

describe('Two-Way External Store Connector & Auto-Import Bridge', () => {
  it('encrypts and decrypts store credentials with AES-256-GCM, unique IVs, and tamper detection', () => {
    const secret = 'cs_live_nairobi_9f8e7d6c5b4a'
    const enc1 = encryptStoreSecret(secret)
    const enc2 = encryptStoreSecret(secret)

    expect(enc1).not.toBe(secret)
    expect(enc1).not.toBe(enc2) // unique random IV each time
    expect(enc1.startsWith('v1:')).toBe(true)
    expect(decryptStoreSecret(enc1)).toBe(secret)
    expect(decryptStoreSecret(enc2)).toBe(secret)

    // Tampered ciphertext must throw
    const parts = enc1.split(':')
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA${parts[3]!.slice(4)}`
    expect(() => decryptStoreSecret(tampered)).toThrow()
  })

  it('connects WooCommerce store with encrypted secrets, imports products with unique /buy/:slug links, and upserts cleanly on re-sync', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const cookie = await loginAsSeedBrand(db)

    const connectRes = await handleStudioStoreConnectPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'POST',
        {
          platform: 'woocommerce',
          storeUrl: 'https://demo-store.woocommerce.mock',
          consumerKey: 'ck_test_secret_key_123',
          consumerSecret: 'cs_test_secret_val_456',
        },
        cookie,
      ),
      db,
    )
    expect(connectRes.status).toBe(201)
    const connectJson = (await connectRes.json()) as {
      ok: boolean
      mode: string
      connection: {
        id: string
        platform: string
        store_url: string
        webhook_secret: string
        webhookUrl: string
        status: string
      }
    }
    expect(connectJson.ok).toBe(true)
    expect(connectJson.mode).toBe('mock')
    expect(connectJson.connection.platform).toBe('woocommerce')
    expect(connectJson.connection.status).toBe('connected')
    expect(connectJson.connection.webhookUrl).toContain(
      `/api/webhooks/store/${connectJson.connection.id}`,
    )

    // Verify encrypted at rest in DB (no plaintext keys stored)
    const [dbConn] = await db
      .select()
      .from(store_connections)
      .where(eq(store_connections.id, connectJson.connection.id))
      .limit(1)
    expect(dbConn).toBeDefined()
    expect(dbConn!.api_key_encrypted).not.toContain('ck_test_secret_key_123')
    expect(dbConn!.api_secret_encrypted).not.toContain('cs_test_secret_val_456')
    expect(decryptStoreSecret(dbConn!.api_key_encrypted)).toBe(
      'ck_test_secret_key_123',
    )
    expect(decryptStoreSecret(dbConn!.api_secret_encrypted)).toBe(
      'cs_test_secret_val_456',
    )

    // GET never leaks encrypted or raw keys
    const listRes = await handleStudioStoreConnectGet(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'GET',
        undefined,
        cookie,
      ),
      db,
    )
    expect(listRes.status).toBe(200)
    const listText = await listRes.text()
    expect(listText).not.toContain('ck_test_secret_key_123')
    expect(listText).not.toContain('cs_test_secret_val_456')

    // Sync products (first run imports)
    const syncRes1 = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: connectJson.connection.id },
        cookie,
      ),
      db,
    )
    expect(syncRes1.status).toBe(200)
    const syncJson1 = (await syncRes1.json()) as {
      ok: boolean
      importedCount: number
      updatedCount: number
      products: Array<{
        id: string
        slug: string
        buyUrl: string
        external_product_id: string
        stock_count: number
      }>
    }
    expect(syncJson1.ok).toBe(true)
    expect(syncJson1.importedCount).toBe(2)
    expect(syncJson1.updatedCount).toBe(0)
    expect(syncJson1.products[0]!.buyUrl).toBe(
      `/buy/${syncJson1.products[0]!.slug}`,
    )
    expect(
      new Set(syncJson1.products.map((p) => p.slug)).size,
    ).toBe(syncJson1.products.length)

    // Re-sync updates cleanly without duplicating
    const syncRes2 = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: connectJson.connection.id },
        cookie,
      ),
      db,
    )
    const syncJson2 = (await syncRes2.json()) as {
      importedCount: number
      updatedCount: number
      products: Array<{ id: string; slug: string }>
    }
    expect(syncJson2.importedCount).toBe(0)
    expect(syncJson2.updatedCount).toBe(2)
    expect(syncJson2.products.map((p) => p.slug).sort()).toEqual(
      syncJson1.products.map((p) => p.slug).sort(),
    )
  })

  it('pushes PAID_IN_ESCROW orders to WooCommerce REST v3 (set_paid: true) and Shopify Admin GraphQL (orderCreate)', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const cookie = await loginAsSeedBrand(db)

    // 1. Live-adapter WooCommerce connect + sync + outbound order via mocked fetch
    const wcFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input, init) => {
        const url = String(input)
        // WooCommerce validation
        if (url.includes('/wp-json/wc/v3/system_status')) {
          return new Response(
            JSON.stringify({
              environment: { site_url: 'https://nairobi-atelier.co.ke' },
              settings: { currency: 'KES' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        // WooCommerce product list
        if (url.includes('/wp-json/wc/v3/products?')) {
          return new Response(
            JSON.stringify([
              {
                id: 801,
                name: 'Rift Valley Chore Jacket',
                status: 'publish',
                type: 'simple',
                price: '5400',
                stock_quantity: 6,
                images: [{ src: 'https://cdn.example.com/chore.jpg' }],
                attributes: [{ name: 'Size', options: ['M', 'L'] }],
              },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        // WooCommerce outbound order creation
        if (url.includes('/wp-json/wc/v3/orders') && init?.method === 'POST') {
          const parsedBody = JSON.parse(String(init.body)) as {
            set_paid: boolean
            line_items: Array<{ product_id: number; quantity: number }>
          }
          expect(parsedBody.set_paid).toBe(true)
          expect(parsedBody.line_items[0]?.product_id).toBe(801)
          return new Response(JSON.stringify({ id: 99104 }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        // Shopify Admin GraphQL
        if (url.includes('atelier-ke.myshopify.com/admin/api/2025-01/graphql.json')) {
          const gql = JSON.parse(String(init?.body ?? '{}')) as {
            query: string
            variables?: Record<string, unknown>
          }
          if (gql.query.includes('shop { name currencyCode }')) {
            return new Response(
              JSON.stringify({
                data: { shop: { name: 'Atelier KE', currencyCode: 'USD' } },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          if (gql.query.includes('products(first: 50')) {
            return new Response(
              JSON.stringify({
                data: {
                  products: {
                    nodes: [
                      {
                        id: 'gid://shopify/Product/7701',
                        title: 'Karen Silk Kimono',
                        status: 'ACTIVE',
                        featuredImage: { url: 'https://cdn.example.com/kimono.jpg' },
                        variants: {
                          nodes: [
                            {
                              id: 'gid://shopify/ProductVariant/77011',
                              title: 'S',
                              price: '45.00',
                              inventoryQuantity: 4,
                            },
                            {
                              id: 'gid://shopify/ProductVariant/77012',
                              title: 'M',
                              price: '45.00',
                              inventoryQuantity: 3,
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          if (gql.query.includes('orderCreate(')) {
            const orderInput = gql.variables?.order as {
              financialStatus?: string
              phone?: string
              lineItems?: Array<{ variantId?: string }>
            }
            const optionsInput = gql.variables?.options as {
              inventoryBehaviour?: string
            }
            expect(orderInput.financialStatus).toBe('PAID')
            expect(orderInput.phone).toBe('+254733444555')
            expect(orderInput.lineItems?.[0]?.variantId).toBe(
              'gid://shopify/ProductVariant/77012',
            )
            expect(optionsInput?.inventoryBehaviour).toBe(
              'DECREMENT_IGNORING_POLICY',
            )
            return new Response(
              JSON.stringify({
                data: {
                  orderCreate: {
                    order: { id: 'gid://shopify/Order/550091', name: '#1091' },
                    userErrors: [],
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
        }
        throw new Error(`Unexpected fetch URL in test: ${url}`)
      },
    )

    // Connect + sync WooCommerce
    const wcConnect = await handleStudioStoreConnectPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'POST',
        {
          platform: 'woocommerce',
          storeUrl: 'https://nairobi-atelier.co.ke',
          consumerKey: 'ck_live_wc_1',
          consumerSecret: 'cs_live_wc_1',
        },
        cookie,
      ),
      db,
    )
    expect(wcConnect.status).toBe(201)
    const wcConnId = ((await wcConnect.json()) as { connection: { id: string } })
      .connection.id

    const wcSync = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: wcConnId },
        cookie,
      ),
      db,
    )
    const wcProductId = (
      (await wcSync.json()) as { products: Array<{ id: string }> }
    ).products[0]!.id

    // Create a PENDING_PAY Loomi order for the synced WooCommerce product
    const [wcOrder] = await db
      .insert(orders)
      .values({
        ref_code: 'LM-WC-801',
        tracking_token: 'tok-wc-801-escrow',
        product_id: wcProductId,
        buyer_phone: '254722111222',
        buyer_location: 'Westlands, Nairobi',
        selected_size: 'M',
        item_total: 5400,
        delivery_method: 'pickup_mtaani',
        delivery_fee: 150,
        rail: 'mpesa_kes',
        status: 'PENDING_PAY',
      })
      .returning()

    const wcWebhookRes = await handleIntasendWebhookPost(
      jsonRequest('http://localhost:3000/api/webhooks/intasend', 'POST', {
        challenge: getEnv().INTASEND_WEBHOOK_CHALLENGE,
        state: 'COMPLETE',
        api_ref: wcOrder.ref_code,
        invoice_id: 'INV-WC-801',
      }),
      db,
    )
    expect(wcWebhookRes.status).toBe(200)
    const wcWebhookJson = (await wcWebhookRes.json()) as {
      ok: boolean
      status: string
      externalOrderId?: string
    }
    expect(wcWebhookJson.ok).toBe(true)
    expect(wcWebhookJson.status).toBe('PAID_IN_ESCROW')
    expect(wcWebhookJson.externalOrderId).toBe('99104')

    const [updatedWcOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, wcOrder.id))
      .limit(1)
    expect(updatedWcOrder!.external_order_id).toBe('99104')

    // 2. Connect + sync Shopify + outbound orderCreate
    const shConnect = await handleStudioStoreConnectPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'POST',
        {
          platform: 'shopify',
          storeUrl: 'https://atelier-ke.myshopify.com',
          adminAccessToken: 'shpat_live_987654',
        },
        cookie,
      ),
      db,
    )
    expect(shConnect.status).toBe(201)
    const shConnId = ((await shConnect.json()) as { connection: { id: string } })
      .connection.id

    const shSync = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: shConnId },
        cookie,
      ),
      db,
    )
    const shProductId = (
      (await shSync.json()) as { products: Array<{ id: string }> }
    ).products[0]!.id

    const [shOrder] = await db
      .insert(orders)
      .values({
        ref_code: 'LM-SH-7701',
        tracking_token: 'tok-sh-7701-escrow',
        product_id: shProductId,
        buyer_phone: '254733444555',
        buyer_location: 'Kilimani, Nairobi',
        selected_size: 'M',
        item_total: 4500,
        delivery_method: 'pickup_mtaani',
        delivery_fee: 150,
        rail: 'card_usd',
        status: 'PENDING_PAY',
      })
      .returning()

    const shWebhookRes = await handleDevSimulatePaymentPost(
      jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
        orderRef: shOrder.ref_code,
        state: 'COMPLETE',
      }),
      db,
    )
    expect(shWebhookRes.status).toBe(200)
    const shWebhookJson = (await shWebhookRes.json()) as {
      externalOrderId?: string
      externalOrderName?: string
    }
    expect(shWebhookJson.externalOrderId).toBe('gid://shopify/Order/550091')
    expect(shWebhookJson.externalOrderName).toBe('#1091')
    expect(wcFetchSpy).toHaveBeenCalled()

    // Studio wallet exposes externalOrderId + externalStorePlatform for the Synced badge
    const walletRes = await handleStudioWalletGet(
      jsonRequest(
        'http://localhost:3000/api/studio/wallet',
        'GET',
        undefined,
        cookie,
      ),
      db,
    )
    expect(walletRes.status).toBe(200)
    const walletJson = (await walletRes.json()) as {
      entries: Array<{
        orderRefCode: string | null
        externalOrderId: string | null
        externalStorePlatform: string | null
      }>
    }
    const shopifyEntry = walletJson.entries.find(
      (e) => e.orderRefCode === shOrder.ref_code,
    )
    expect(shopifyEntry?.externalOrderId).toBe('gid://shopify/Order/550091')
    expect(shopifyEntry?.externalStorePlatform).toBe('shopify')
  })

  it('rejects invalid HMAC signatures with 401 and processes valid inbound stock & fulfillment webhooks', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const cookie = await loginAsSeedBrand(db)

    // Connect mock Shopify store and sync products
    const connectRes = await handleStudioStoreConnectPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'POST',
        {
          platform: 'shopify',
          storeUrl: 'https://demo-store.shopify.mock',
          adminAccessToken: 'shpat_mock_token_123',
        },
        cookie,
      ),
      db,
    )
    const connectJson = (await connectRes.json()) as {
      connection: { id: string; webhook_secret: string }
    }
    const { id: connId, webhook_secret: secret } = connectJson.connection

    const syncRes = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: connId },
        cookie,
      ),
      db,
    )
    const syncJson = (await syncRes.json()) as {
      products: Array<{ id: string; external_product_id: string }>
    }
    const syncedProduct = syncJson.products[0]!

    // 1. Missing or invalid X-Shopify-Hmac-Sha256 -> 401
    const stockPayload = JSON.stringify({
      admin_graphql_api_id: syncedProduct.external_product_id,
      variants: [
        {
          admin_graphql_api_id: 'gid://shopify/ProductVariant/90011',
          option1: 'S',
          inventory_quantity: 0,
        },
        {
          admin_graphql_api_id: 'gid://shopify/ProductVariant/90012',
          option1: 'M',
          inventory_quantity: 2,
        },
      ],
    })

    const badSigRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${connId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Topic': 'products/update',
          'X-Shopify-Hmac-Sha256': 'tampered-signature==',
        },
        body: stockPayload,
      }),
      connId,
      db,
    )
    expect(badSigRes.status).toBe(401)

    // 2. Valid HMAC stock webhook updates stock_count & sizes_json
    const validStockSig = signStoreWebhookPayload(stockPayload, secret)
    const stockRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${connId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Topic': 'products/update',
          'X-Shopify-Hmac-Sha256': validStockSig,
        },
        body: stockPayload,
      }),
      connId,
      db,
    )
    expect(stockRes.status).toBe(200)
    const stockJson = (await stockRes.json()) as {
      ok: boolean
      event: string
      stock_count: number
      sizes_json: string[]
    }
    expect(stockJson.ok).toBe(true)
    expect(stockJson.event).toBe('stock_synced')
    expect(stockJson.stock_count).toBe(2)
    expect(stockJson.sizes_json).toEqual(['M'])

    const [updatedProd] = await db
      .select()
      .from(products)
      .where(eq(products.id, syncedProduct.id))
      .limit(1)
    expect(updatedProd!.stock_count).toBe(2)
    expect(updatedProd!.sizes_json).toEqual(['M'])

    // 3. Valid fulfillment webhooks (DISPATCHED -> DELIVERED) update order, send SMS, schedule 48h escrow timer
    const [paidOrder] = await db
      .insert(orders)
      .values({
        ref_code: 'LM-INBOUND-1',
        tracking_token: 'tok-inbound-1',
        product_id: syncedProduct.id,
        buyer_phone: '254799888777',
        buyer_location: 'Lavington, Nairobi',
        selected_size: 'M',
        item_total: 6200,
        delivery_method: 'pickup_mtaani',
        delivery_fee: 150,
        rail: 'mpesa_kes',
        status: 'PAID_IN_ESCROW',
        external_order_id: 'gid://shopify/Order/6001',
      })
      .returning()

    const dispatchBody = JSON.stringify({
      order_id: '6001',
      fulfillment_status: 'fulfilled',
    })
    const dispatchRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${connId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Topic': 'fulfillments/create',
          'X-Shopify-Hmac-Sha256': signStoreWebhookPayload(
            dispatchBody,
            secret,
          ),
        },
        body: dispatchBody,
      }),
      connId,
      db,
    )
    expect(dispatchRes.status).toBe(200)
    const [afterDispatch] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, paidOrder.id))
      .limit(1)
    expect(afterDispatch!.status).toBe('DISPATCHED')

    const deliverBody = JSON.stringify({
      order_id: 'gid://shopify/Order/6001',
      fulfillment_status: 'fulfilled',
      shipment_status: 'delivered',
    })
    const deliverRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${connId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Topic': 'fulfillments/update',
          'X-Shopify-Hmac-Sha256': signStoreWebhookPayload(deliverBody, secret),
        },
        body: deliverBody,
      }),
      connId,
      db,
    )
    expect(deliverRes.status).toBe(200)
    const deliverJson = (await deliverRes.json()) as {
      ok: boolean
      event: string
      status: string
      escrowJobId: string
    }
    expect(deliverJson.ok).toBe(true)
    expect(deliverJson.event).toBe('delivery_synced')
    expect(deliverJson.status).toBe('DELIVERED')
    expect(deliverJson.escrowJobId).toBeTruthy()

    const [afterDeliver] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, paidOrder.id))
      .limit(1)
    expect(afterDeliver!.status).toBe('DELIVERED')
    expect(afterDeliver!.delivered_at).toBeInstanceOf(Date)

    // Buyer received SMS for DISPATCHED and DELIVERED
    const sms = getSmsOutbox({ to: '254799888777' })
    expect(sms.length).toBeGreaterThanOrEqual(2)
    expect(sms.some((m) => m.message.includes('dispatched'))).toBe(true)
    expect(sms.some((m) => m.message.includes('delivered'))).toBe(true)

    // 48h escrow timer was scheduled
    const job = getEscrowJobState(paidOrder.id)
    expect(job).not.toBeNull()
    expect(job!.status).toBe('scheduled')
  })

  it('rejects invalid WooCommerce X-WC-Webhook-Signature with 401', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const [conn] = await db
      .insert(store_connections)
      .values({
        creator_id: SEED_IDS.creators.kawangwareStudio,
        platform: 'woocommerce',
        store_url: 'https://demo-store.woocommerce.mock',
        api_key_encrypted: encryptStoreSecret('ck_abc'),
        api_secret_encrypted: encryptStoreSecret('cs_def'),
        webhook_secret: 'whsec_wc_verify_test',
        status: 'connected',
      })
      .returning()

    const payload = JSON.stringify({ id: 5001, stock_quantity: 0 })
    const badRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${conn.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-WC-Webhook-Topic': 'product.updated',
          'X-WC-Webhook-Signature': 'wrong-wc-hmac',
        },
        body: payload,
      }),
      conn.id,
      db,
    )
    expect(badRes.status).toBe(401)
  })

  it('completes 1-click Shopify OAuth (initiate, HMAC + CSRF verification, token exchange, auto-import, webhook registration, disconnect)', async () => {
    process.env.SHOPIFY_CLIENT_ID = 'shopify-client-test-123'
    process.env.SHOPIFY_CLIENT_SECRET = 'shpss_test_secret_456'
    process.env.SHOPIFY_REDIRECT_URI =
      'http://localhost:3000/api/store/shopify-callback'

    expect(normalizeShopifyShopDomain('mombasa-atelier')).toBe(
      'mombasa-atelier.myshopify.com',
    )
    expect(
      normalizeShopifyShopDomain('https://Mombasa-Atelier.myshopify.com/admin'),
    ).toBe('mombasa-atelier.myshopify.com')
    expect(() => normalizeShopifyShopDomain('evil.com')).toThrow()

    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Unauthenticated initiate -> 401
    const unauthRes = await handleShopifyAuthGet(
      new Request(
        'http://localhost:3000/api/store/shopify-auth?shop=mombasa-atelier',
      ),
      db,
    )
    expect(unauthRes.status).toBe(401)

    const sessionCookie = await loginAsSeedBrand(db)

    // 1. Initiate OAuth -> 302 to Shopify authorize URL + HttpOnly state cookie
    const initRes = await handleShopifyAuthGet(
      new Request(
        'http://localhost:3000/api/store/shopify-auth?shop=mombasa-atelier',
        { headers: { Cookie: sessionCookie } },
      ),
      db,
    )
    expect(initRes.status).toBe(302)
    const location = initRes.headers.get('Location')
    expect(location).toBeTruthy()
    const authUrl = new URL(location!)
    expect(authUrl.origin).toBe('https://mombasa-atelier.myshopify.com')
    expect(authUrl.pathname).toBe('/admin/oauth/authorize')
    expect(authUrl.searchParams.get('client_id')).toBe(
      'shopify-client-test-123',
    )
    expect(authUrl.searchParams.get('scope')).toBe(
      'read_products,write_orders,read_inventory',
    )
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/store/shopify-callback',
    )
    const state = authUrl.searchParams.get('state')!
    expect(state).toBeTruthy()

    const setCookie = initRes.headers.get('Set-Cookie')!
    expect(setCookie).toContain('loomi_shopify_oauth_state=')
    expect(setCookie).toContain('HttpOnly')
    const stateCookiePair = extractCookieValue(setCookie)

    // 2. Callback rejects bad HMAC with 401
    const badHmacRes = await handleShopifyCallbackGet(
      new Request(
        `http://localhost:3000/api/store/shopify-callback?shop=mombasa-atelier.myshopify.com&code=auth-code-1&state=${encodeURIComponent(state)}&hmac=deadbeef`,
        { headers: { Cookie: stateCookiePair } },
      ),
      db,
    )
    expect(badHmacRes.status).toBe(401)

    // 3. Callback rejects missing/mismatched state cookie with 401
    const callbackParams = {
      code: 'auth-code-valid',
      shop: 'mombasa-atelier.myshopify.com',
      state,
      timestamp: '1732640000',
    }
    const validHmac = signShopifyOAuthParams(
      callbackParams,
      'shpss_test_secret_456',
    )
    const callbackQs = new URLSearchParams({
      ...callbackParams,
      hmac: validHmac,
    }).toString()

    const noCookieRes = await handleShopifyCallbackGet(
      new Request(
        `http://localhost:3000/api/store/shopify-callback?${callbackQs}`,
      ),
      db,
    )
    expect(noCookieRes.status).toBe(401)

    // 4. Valid callback exchanges code, imports products, registers 3 webhooks, redirects to /studio/settings?store=connected
    const registeredTopics: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (
        url ===
        'https://mombasa-atelier.myshopify.com/admin/oauth/access_token'
      ) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          client_id: string
          client_secret: string
          code: string
        }
        expect(body.client_id).toBe('shopify-client-test-123')
        expect(body.client_secret).toBe('shpss_test_secret_456')
        expect(body.code).toBe('auth-code-valid')
        return new Response(
          JSON.stringify({
            access_token: 'shpat_oauth_perm_token_999',
            scope: 'read_products,write_orders,read_inventory',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (
        url ===
        'https://mombasa-atelier.myshopify.com/admin/api/2025-01/graphql.json'
      ) {
        const gql = JSON.parse(String(init?.body ?? '{}')) as {
          query: string
          variables?: { topic?: string }
        }
        if (gql.query.includes('products(first: 50')) {
          return new Response(
            JSON.stringify({
              data: {
                products: {
                  nodes: [
                    {
                      id: 'gid://shopify/Product/8801',
                      title: 'Swahili Coastal Kaftan',
                      status: 'ACTIVE',
                      featuredImage: {
                        url: 'https://cdn.example.com/kaftan.jpg',
                      },
                      variants: {
                        nodes: [
                          {
                            id: 'gid://shopify/ProductVariant/88011',
                            title: 'M',
                            price: '65.00',
                            inventoryQuantity: 5,
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (gql.query.includes('webhookSubscriptionCreate')) {
          if (gql.variables?.topic) {
            registeredTopics.push(gql.variables.topic)
          }
          return new Response(
            JSON.stringify({
              data: {
                webhookSubscriptionCreate: {
                  webhookSubscription: {
                    id: `gid://shopify/WebhookSubscription/${registeredTopics.length}`,
                    topic: gql.variables?.topic,
                  },
                  userErrors: [],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const callbackRes = await handleShopifyCallbackGet(
      new Request(
        `http://localhost:3000/api/store/shopify-callback?${callbackQs}`,
        { headers: { Cookie: stateCookiePair } },
      ),
      db,
    )
    expect(callbackRes.status).toBe(302)
    expect(callbackRes.headers.get('Location')).toBe(
      'http://localhost:3000/studio/settings?store=connected',
    )

    // Verify all 3 webhooks registered
    expect(registeredTopics).toEqual([
      'PRODUCTS_UPDATE',
      'INVENTORY_LEVELS_UPDATE',
      'ORDERS_FULFILLED',
    ])

    // Verify encrypted permanent token stored & product auto-imported
    const [conn] = await db
      .select()
      .from(store_connections)
      .where(
        eq(store_connections.store_url, 'https://mombasa-atelier.myshopify.com'),
      )
      .limit(1)
    expect(conn).toBeDefined()
    expect(conn!.status).toBe('connected')
    expect(conn!.api_secret_encrypted).not.toContain('shpat_oauth_perm_token_999')
    expect(decryptStoreSecret(conn!.api_secret_encrypted)).toBe(
      'shpat_oauth_perm_token_999',
    )

    const [importedProduct] = await db
      .select()
      .from(products)
      .where(eq(products.store_connection_id, conn!.id))
      .limit(1)
    expect(importedProduct).toBeDefined()
    expect(importedProduct!.title).toBe('Swahili Coastal Kaftan')
    expect(importedProduct!.slug).toBe('swahili-coastal-kaftan')

    // 5. Inbound Shopify webhook signed with SHOPIFY_CLIENT_SECRET succeeds
    const invPayload = JSON.stringify({
      admin_graphql_api_id: 'gid://shopify/Product/8801',
      variants: [
        {
          admin_graphql_api_id: 'gid://shopify/ProductVariant/88011',
          option1: 'M',
          inventory_quantity: 1,
        },
      ],
    })
    const invRes = await handleStoreWebhookPost(
      new Request(`http://localhost:3000/api/webhooks/store/${conn!.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Topic': 'products/update',
          'X-Shopify-Hmac-Sha256': signStoreWebhookPayload(
            invPayload,
            'shpss_test_secret_456',
          ),
        },
        body: invPayload,
      }),
      conn!.id,
      db,
    )
    expect(invRes.status).toBe(200)
    const [afterInv] = await db
      .select()
      .from(products)
      .where(eq(products.id, importedProduct!.id))
      .limit(1)
    expect(afterInv!.stock_count).toBe(1)

    // 6. Disconnect removes store from active connections list
    const discRes = await handleStudioStoreConnectDelete(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'DELETE',
        { connectionId: conn!.id },
        sessionCookie,
      ),
      db,
    )
    expect(discRes.status).toBe(200)

    const listAfterRes = await handleStudioStoreConnectGet(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'GET',
        undefined,
        sessionCookie,
      ),
      db,
    )
    const listAfterJson = (await listAfterRes.json()) as {
      connections: Array<{ id: string }>
    }
    expect(listAfterJson.connections.some((c) => c.id === conn!.id)).toBe(false)
  })

  it('handles Shopify untracked/0 inventory variants cleanly and returns synced products via GET /api/studio/products?scope=own', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const cookie = await loginAsSeedBrand(db)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (
        url === 'https://nairobi-snow.myshopify.com/admin/api/2025-01/graphql.json'
      ) {
        const gql = JSON.parse(String(init?.body ?? '{}')) as { query: string }
        if (gql.query.includes('shop { name currencyCode }')) {
          return new Response(
            JSON.stringify({
              data: { shop: { name: 'Nairobi Snow', currencyCode: 'USD' } },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (gql.query.includes('products(first: 50')) {
          return new Response(
            JSON.stringify({
              data: {
                shop: { currencyCode: 'USD' },
                products: {
                  nodes: [
                    {
                      id: 'gid://shopify/Product/1001',
                      title: 'Untracked Gift Card',
                      featuredImage: { url: 'https://cdn.shopify.com/gc.jpg' },
                      variants: {
                        nodes: [
                          {
                            id: 'gid://shopify/ProductVariant/10011',
                            title: '$10',
                            price: '10.00',
                            inventoryQuantity: 0,
                            inventoryPolicy: 'DENY',
                            inventoryItem: { tracked: false },
                          },
                        ],
                      },
                    },
                    {
                      id: 'gid://shopify/Product/1002',
                      title: 'Tracked Sold Out Board',
                      featuredImage: null,
                      variants: {
                        nodes: [
                          {
                            id: 'gid://shopify/ProductVariant/10021',
                            title: 'Default Title',
                            price: '100.00',
                            inventoryQuantity: 0,
                            inventoryPolicy: 'DENY',
                            inventoryItem: { tracked: true },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const connectRes = await handleStudioStoreConnectPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/connect',
        'POST',
        {
          platform: 'shopify',
          storeUrl: 'https://nairobi-snow.myshopify.com',
          adminAccessToken: 'shpat_inventory_test',
        },
        cookie,
      ),
      db,
    )
    expect(connectRes.status).toBe(201)
    const connectPayload = (await connectRes.json()) as {
      connection: { id: string; creator_id: string }
    }
    const connId = connectPayload.connection.id
    const loggedInCreatorId = connectPayload.connection.creator_id

    const syncRes = await handleStudioStoreSyncPost(
      jsonRequest(
        'http://localhost:3000/api/studio/store/sync',
        'POST',
        { connectionId: connId },
        cookie,
      ),
      db,
    )
    expect(syncRes.status).toBe(200)

    const ownRes = await handleStudioProductsGet(
      jsonRequest(
        'http://localhost:3000/api/studio/products?scope=own',
        'GET',
        undefined,
        cookie,
      ),
      db,
    )
    expect(ownRes.status).toBe(200)
    const ownJson = (await ownRes.json()) as {
      ok: boolean
      products: Array<{
        title: string
        price_kes: number
        price_usd: number
        stock_count: number
        storePlatform: string | null
        brand_id: string
      }>
    }

    const giftCard = ownJson.products.find(
      (p) => p.title === 'Untracked Gift Card',
    )
    const soldOut = ownJson.products.find(
      (p) => p.title === 'Tracked Sold Out Board',
    )

    expect(giftCard).toBeDefined()
    expect(giftCard!.brand_id).toBe(loggedInCreatorId)
    expect(giftCard!.price_usd).toBe(1000)
    expect(giftCard!.price_kes).toBe(1300) // Math.round(10 * 130)
    expect(giftCard!.stock_count).toBe(99) // untracked -> sellable
    expect(giftCard!.storePlatform).toBe('shopify')

    expect(soldOut).toBeDefined()
    expect(soldOut!.price_kes).toBe(13000)
    expect(soldOut!.stock_count).toBe(0) // tracked out-of-stock still shown in own catalog
    expect(soldOut!.storePlatform).toBe('shopify')
  })
})
