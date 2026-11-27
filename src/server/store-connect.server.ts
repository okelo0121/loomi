import '@tanstack/react-start/server-only'
import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import type { LoomiDb } from '@/db'
import {
  orders,
  products,
  store_connections,
  type Order,
  type Product,
  type StoreConnection,
  type StorePlatform,
} from '@/db/schema'
import { getCurrencyForRail } from '@/lib/business-rules'
import { getEnv } from '@/lib/env'
import { sendSms } from '@/server/providers/mobilesasa'
import {
  createExternalStoreOrder,
  decryptStoreSecret,
  encryptStoreSecret,
  fetchExternalStoreProducts,
  normalizeStoreUrl,
  registerShopifyWebhooks,
  StoreSyncError,
  validateExternalStoreConnection,
  verifyStoreWebhookSignature,
  type StoreCredentials,
} from '@/server/providers/store-sync'
import { scheduleEscrowRelease } from '@/server/queue'
import { slugifyProductTitle } from '@/server/studio.server'

export interface PublicStoreConnection {
  id: string
  creator_id: string
  platform: StorePlatform
  store_url: string
  webhook_secret: string
  webhookUrl: string
  status: StoreConnection['status']
  last_synced_at: string | null
  created_at: string
}

export interface ConnectStoreInput {
  platform: StorePlatform
  storeUrl: string
  consumerKey?: string
  consumerSecret?: string
  adminAccessToken?: string
}

export interface StoreSyncSummary {
  connection: PublicStoreConnection
  importedCount: number
  updatedCount: number
  products: Array<{
    id: string
    slug: string
    buyUrl: string
    title: string
    price_kes: number
    price_usd: number
    sizes_json: string[]
    stock_count: number
    external_product_id: string | null
  }>
}

function toPublicStoreConnection(row: StoreConnection): PublicStoreConnection {
  const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
  return {
    id: row.id,
    creator_id: row.creator_id,
    platform: row.platform,
    store_url: row.store_url,
    webhook_secret: row.webhook_secret,
    webhookUrl: `${baseUrl}/api/webhooks/store/${row.id}`,
    status: row.status,
    last_synced_at: row.last_synced_at ? row.last_synced_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
  }
}

function decryptConnectionCredentials(row: StoreConnection): StoreCredentials {
  return {
    platform: row.platform,
    storeUrl: row.store_url,
    apiKey: decryptStoreSecret(row.api_key_encrypted),
    apiSecret: decryptStoreSecret(row.api_secret_encrypted),
  }
}

async function generateUniqueProductSlug(
  database: LoomiDb,
  title: string,
  externalProductId: string,
): Promise<string> {
  const base = slugifyProductTitle(title) || `item-${externalProductId.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`
  let candidate = base.slice(0, 60)

  for (let attempt = 0; attempt < 12; attempt++) {
    const [existing] = await database
      .select({ id: products.id })
      .from(products)
      .where(eq(products.slug, candidate))
      .limit(1)
    if (!existing) {
      return candidate
    }
    const suffix = randomBytes(3).toString('hex')
    candidate = `${base.slice(0, 50)}-${suffix}`
  }

  return `${base.slice(0, 44)}-${Date.now().toString(36)}`
}

export async function listCreatorStoreConnections(
  database: LoomiDb,
  creatorId: string,
): Promise<PublicStoreConnection[]> {
  const rows = await database
    .select()
    .from(store_connections)
    .where(
      and(
        eq(store_connections.creator_id, creatorId),
        ne(store_connections.status, 'disconnected'),
      ),
    )
    .orderBy(desc(store_connections.created_at))

  return rows.map(toPublicStoreConnection)
}

export async function disconnectExternalStore(
  database: LoomiDb,
  creatorId: string,
  connectionId: string,
): Promise<PublicStoreConnection> {
  const cleanId = connectionId.trim()
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cleanId,
    )
  ) {
    throw new StoreSyncError(400, 'Invalid connectionId', 'INVALID_CONNECTION_ID')
  }

  const [updated] = await database
    .update(store_connections)
    .set({ status: 'disconnected' })
    .where(
      and(
        eq(store_connections.id, cleanId),
        eq(store_connections.creator_id, creatorId),
      ),
    )
    .returning()

  if (!updated) {
    throw new StoreSyncError(
      404,
      'Store connection not found',
      'STORE_CONNECTION_NOT_FOUND',
    )
  }

  return toPublicStoreConnection(updated)
}

export async function completeShopifyOAuthConnection(
  database: LoomiDb,
  creatorId: string,
  shopDomain: string,
  accessToken: string,
): Promise<{
  connection: PublicStoreConnection
  sync: StoreSyncSummary
  webhooks: { registered: string[]; failed: Array<{ topic: string; reason: string }> }
}> {
  const storeUrl = normalizeStoreUrl(`https://${shopDomain}`)
  const env = getEnv()
  const apiKey = env.SHOPIFY_CLIENT_ID ?? 'shopify-oauth-app'
  const apiKeyEncrypted = encryptStoreSecret(apiKey)
  const apiSecretEncrypted = encryptStoreSecret(accessToken)

  const [existing] = await database
    .select()
    .from(store_connections)
    .where(
      and(
        eq(store_connections.creator_id, creatorId),
        eq(store_connections.platform, 'shopify'),
        eq(store_connections.store_url, storeUrl),
      ),
    )
    .limit(1)

  let connectionRow: StoreConnection
  if (existing) {
    const [updated] = await database
      .update(store_connections)
      .set({
        api_key_encrypted: apiKeyEncrypted,
        api_secret_encrypted: apiSecretEncrypted,
        status: 'connected',
      })
      .where(eq(store_connections.id, existing.id))
      .returning()
    connectionRow = updated
  } else {
    const webhookSecret = `whsec_${randomBytes(20).toString('hex')}`
    const [created] = await database
      .insert(store_connections)
      .values({
        creator_id: creatorId,
        platform: 'shopify',
        store_url: storeUrl,
        api_key_encrypted: apiKeyEncrypted,
        api_secret_encrypted: apiSecretEncrypted,
        webhook_secret: webhookSecret,
        status: 'connected',
      })
      .returning()
    connectionRow = created
  }

  // Auto-import all active products (assigning unique /buy/:slug links)
  const sync = await syncExternalStoreCatalog(
    database,
    creatorId,
    connectionRow.id,
  )

  // Register products/update, inventory_levels/update, orders/fulfilled webhooks
  const publicConn = sync.connection
  const webhooks = await registerShopifyWebhooks(
    {
      platform: 'shopify',
      storeUrl,
      apiKey,
      apiSecret: accessToken,
    },
    publicConn.webhookUrl,
  )

  if (webhooks.failed.length > 0) {
    console.warn(
      `[loomi/shopify-oauth] Webhook registration partial warnings for ${shopDomain}:`,
      webhooks.failed,
    )
  }

  return {
    connection: publicConn,
    sync,
    webhooks,
  }
}

export async function connectExternalStore(
  database: LoomiDb,
  creatorId: string,
  input: ConnectStoreInput,
): Promise<{
  connection: PublicStoreConnection
  shopName: string
  currency: string
  mode: 'live' | 'mock'
}> {
  const storeUrl = normalizeStoreUrl(input.storeUrl)

  let apiKey: string
  let apiSecret: string

  if (input.platform === 'woocommerce') {
    apiKey = input.consumerKey?.trim() ?? ''
    apiSecret = input.consumerSecret?.trim() ?? ''
    if (!apiKey || !apiSecret) {
      throw new StoreSyncError(
        400,
        'WooCommerce consumerKey and consumerSecret are required',
        'MISSING_CREDENTIALS',
      )
    }
  } else {
    apiKey = input.consumerKey?.trim() || 'shopify-admin-app'
    apiSecret = input.adminAccessToken?.trim() ?? ''
    if (!apiSecret) {
      throw new StoreSyncError(
        400,
        'Shopify adminAccessToken is required',
        'MISSING_CREDENTIALS',
      )
    }
  }

  const validation = await validateExternalStoreConnection({
    platform: input.platform,
    storeUrl,
    apiKey,
    apiSecret,
  })

  const apiKeyEncrypted = encryptStoreSecret(apiKey)
  const apiSecretEncrypted = encryptStoreSecret(apiSecret)

  const [existing] = await database
    .select()
    .from(store_connections)
    .where(
      and(
        eq(store_connections.creator_id, creatorId),
        eq(store_connections.platform, input.platform),
        eq(store_connections.store_url, storeUrl),
      ),
    )
    .limit(1)

  if (existing) {
    const [updated] = await database
      .update(store_connections)
      .set({
        api_key_encrypted: apiKeyEncrypted,
        api_secret_encrypted: apiSecretEncrypted,
        status: 'connected',
      })
      .where(eq(store_connections.id, existing.id))
      .returning()

    return {
      connection: toPublicStoreConnection(updated),
      shopName: validation.shopName,
      currency: validation.currency,
      mode: validation.mode,
    }
  }

  const webhookSecret = `whsec_${randomBytes(20).toString('hex')}`
  const [created] = await database
    .insert(store_connections)
    .values({
      creator_id: creatorId,
      platform: input.platform,
      store_url: storeUrl,
      api_key_encrypted: apiKeyEncrypted,
      api_secret_encrypted: apiSecretEncrypted,
      webhook_secret: webhookSecret,
      status: 'connected',
    })
    .returning()

  return {
    connection: toPublicStoreConnection(created),
    shopName: validation.shopName,
    currency: validation.currency,
    mode: validation.mode,
  }
}

export async function syncExternalStoreCatalog(
  database: LoomiDb,
  creatorId: string,
  connectionId?: string,
): Promise<StoreSyncSummary> {
  const rows = await database
    .select()
    .from(store_connections)
    .where(
      connectionId
        ? and(
            eq(store_connections.id, connectionId),
            eq(store_connections.creator_id, creatorId),
          )
        : and(
            eq(store_connections.creator_id, creatorId),
            eq(store_connections.status, 'connected'),
          ),
    )
    .orderBy(desc(store_connections.created_at))
    .limit(1)

  const connection = rows[0]
  if (!connection) {
    throw new StoreSyncError(
      404,
      'No connected WooCommerce or Shopify store found for this creator',
      'STORE_CONNECTION_NOT_FOUND',
    )
  }

  const creds = decryptConnectionCredentials(connection)
  let remoteProducts
  try {
    remoteProducts = await fetchExternalStoreProducts(creds)
  } catch (err) {
    await database
      .update(store_connections)
      .set({ status: 'error' })
      .where(eq(store_connections.id, connection.id))
    throw err
  }

  let importedCount = 0
  let updatedCount = 0
  const syncedProducts: Product[] = []

  for (const item of remoteProducts) {
    const [existing] = await database
      .select()
      .from(products)
      .where(
        and(
          eq(products.store_connection_id, connection.id),
          eq(products.external_product_id, item.externalProductId),
        ),
      )
      .limit(1)

    if (existing) {
      const [updated] = await database
        .update(products)
        .set({
          brand_id: creatorId,
          title: item.title,
          price_kes: item.priceKes,
          price_usd: item.priceUsdCents,
          sizes_json: item.sizes,
          stock_count: item.stockCount,
          image_url: item.imageUrl,
          external_variant_map_json: item.variantMap,
        })
        .where(eq(products.id, existing.id))
        .returning()
      if (updated) {
        syncedProducts.push(updated)
        updatedCount += 1
      }
    } else {
      const uniqueSlug = await generateUniqueProductSlug(
        database,
        item.title,
        item.externalProductId,
      )
      const [inserted] = await database
        .insert(products)
        .values({
          brand_id: creatorId,
          slug: uniqueSlug,
          title: item.title,
          price_kes: item.priceKes,
          price_usd: item.priceUsdCents,
          sizes_json: item.sizes,
          stock_count: item.stockCount,
          allow_stylist_tagging: true,
          stylist_commission_pct: 10,
          image_url: item.imageUrl,
          store_connection_id: connection.id,
          external_product_id: item.externalProductId,
          external_variant_map_json: item.variantMap,
        })
        .returning()
      if (inserted) {
        syncedProducts.push(inserted)
        importedCount += 1
      }
    }
  }

  const [refreshedConnection] = await database
    .update(store_connections)
    .set({
      status: 'connected',
      last_synced_at: new Date(),
    })
    .where(eq(store_connections.id, connection.id))
    .returning()

  return {
    connection: toPublicStoreConnection(refreshedConnection ?? connection),
    importedCount,
    updatedCount,
    products: syncedProducts.map((p) => ({
      id: p.id,
      slug: p.slug,
      buyUrl: `/buy/${p.slug}`,
      title: p.title,
      price_kes: p.price_kes,
      price_usd: p.price_usd,
      sizes_json: p.sizes_json,
      stock_count: p.stock_count,
      external_product_id: p.external_product_id ?? null,
    })),
  }
}

// --- Outbound (Loomi -> Store): Push Paid Order to WooCommerce / Shopify ---

export async function pushPaidOrderToExternalStore(
  database: LoomiDb,
  order: Order,
  product: Product,
): Promise<{
  externalOrderId: string
  externalOrderName?: string | null
  platform: StorePlatform
} | null> {
  if (!product.store_connection_id || !product.external_product_id) {
    return null
  }
  if (order.external_order_id) {
    return null
  }

  const [connection] = await database
    .select()
    .from(store_connections)
    .where(eq(store_connections.id, product.store_connection_id))
    .limit(1)

  if (!connection || connection.status === 'disconnected') {
    return null
  }

  const creds = decryptConnectionCredentials(connection)
  const variantMap = product.external_variant_map_json ?? {}
  const externalVariantId =
    (order.selected_size ? variantMap[order.selected_size] : undefined) ??
    Object.values(variantMap)[0] ??
    null

  const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
  const trackingUrl = `${baseUrl}/t/${order.tracking_token}`

  const created = await createExternalStoreOrder(creds, {
    orderRef: order.ref_code,
    externalProductId: product.external_product_id,
    externalVariantId,
    selectedSize: order.selected_size,
    quantity: 1,
    buyerPhone: order.buyer_phone,
    buyerLocation: order.buyer_location,
    itemTotal: order.item_total,
    deliveryFee: order.delivery_fee,
    currency: getCurrencyForRail(order.rail),
    trackingUrl,
  })

  await database
    .update(orders)
    .set({ external_order_id: created.externalOrderId })
    .where(eq(orders.id, order.id))

  return {
    externalOrderId: created.externalOrderId,
    externalOrderName: created.externalOrderName ?? null,
    platform: created.platform,
  }
}

// --- Inbound (Store -> Loomi): Stock & Fulfillment Webhook Processor ---

export interface InboundStoreWebhookResult {
  status: number
  body: Record<string, unknown>
}

function classifyInboundFulfillment(
  topic: string,
  payload: Record<string, unknown>,
): 'DISPATCHED' | 'DELIVERED' | null {
  const lowerTopic = topic.toLowerCase()
  const rawStatus = String(
    payload.shipment_status ??
      payload.fulfillment_status ??
      payload.status ??
      '',
  )
    .trim()
    .toLowerCase()

  if (
    rawStatus === 'delivered' ||
    rawStatus === 'completed' ||
    lowerTopic.includes('delivered')
  ) {
    return 'DELIVERED'
  }

  if (
    rawStatus === 'fulfilled' ||
    rawStatus === 'dispatched' ||
    rawStatus === 'shipped' ||
    rawStatus === 'in_transit' ||
    lowerTopic.includes('fulfillment') ||
    lowerTopic.includes('order')
  ) {
    if (
      rawStatus === 'fulfilled' ||
      rawStatus === 'dispatched' ||
      rawStatus === 'shipped' ||
      rawStatus === 'in_transit' ||
      lowerTopic.includes('fulfillments/create') ||
      lowerTopic.includes('fulfillments/update')
    ) {
      return 'DISPATCHED'
    }
  }

  return null
}

function extractExternalOrderId(payload: Record<string, unknown>): string | null {
  const candidates = [
    payload.order_id,
    payload.external_order_id,
    payload.admin_graphql_api_id,
    payload.id,
  ]
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  }
  return null
}

export async function processInboundStoreWebhook(
  database: LoomiDb,
  connectionId: string,
  request: Request,
  rawBody: string,
): Promise<InboundStoreWebhookResult> {
  const cleanId = connectionId.trim()
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cleanId,
    )
  ) {
    return { status: 400, body: { ok: false, error: 'Invalid connectionId' } }
  }

  const [connection] = await database
    .select()
    .from(store_connections)
    .where(eq(store_connections.id, cleanId))
    .limit(1)

  if (!connection) {
    return {
      status: 404,
      body: { ok: false, error: 'Store connection not found' },
    }
  }

  const shopifyAppSecret =
    connection.platform === 'shopify' ? getEnv().SHOPIFY_CLIENT_SECRET : undefined
  const signatureValid =
    verifyStoreWebhookSignature(
      connection.platform,
      request,
      rawBody,
      connection.webhook_secret,
    ) ||
    Boolean(
      shopifyAppSecret &&
        verifyStoreWebhookSignature(
          'shopify',
          request,
          rawBody,
          shopifyAppSecret,
        ),
    )

  if (!signatureValid) {
    return {
      status: 401,
      body: {
        ok: false,
        error: `Invalid ${connection.platform} webhook HMAC signature`,
      },
    }
  }

  let payload: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Not object')
    }
    payload = parsed as Record<string, unknown>
  } catch {
    return {
      status: 400,
      body: { ok: false, error: 'Invalid JSON webhook payload' },
    }
  }

  const topic =
    request.headers.get('x-wc-webhook-topic')?.trim() ??
    request.headers.get('x-shopify-topic')?.trim() ??
    String(payload.topic ?? '').trim()

  const lowerTopic = topic.toLowerCase()
  const isProductEvent =
    lowerTopic.includes('product') ||
    lowerTopic.includes('inventory') ||
    typeof payload.stock_quantity === 'number' ||
    Array.isArray(payload.variants)

  // 1. Stock / Product Inventory Sync
  if (isProductEvent) {
    const externalProductId =
      typeof payload.admin_graphql_api_id === 'string' &&
      payload.admin_graphql_api_id.trim()
        ? payload.admin_graphql_api_id.trim()
        : payload.product_id !== undefined
          ? String(payload.product_id)
          : payload.id !== undefined
            ? String(payload.id)
            : ''

    if (!externalProductId) {
      return {
        status: 400,
        body: { ok: false, error: 'Missing external product identifier' },
      }
    }

    const [product] = await database
      .select()
      .from(products)
      .where(
        and(
          eq(products.store_connection_id, connection.id),
          eq(products.external_product_id, externalProductId),
        ),
      )
      .limit(1)

    if (!product) {
      return {
        status: 200,
        body: {
          ok: true,
          ignored: true,
          reason: 'No matching synced product',
          externalProductId,
        },
      }
    }

    let nextStock = product.stock_count
    let nextSizes = product.sizes_json
    const nextVariantMap: Record<string, string> = {
      ...(product.external_variant_map_json ?? {}),
    }

    if (Array.isArray(payload.variants)) {
      const variants = payload.variants as Array<{
        id?: string | number
        admin_graphql_api_id?: string
        title?: string
        option1?: string
        inventory_quantity?: number
        stock_quantity?: number
      }>
      let sum = 0
      const availableSizes: string[] = []
      for (const v of variants) {
        const qty =
          typeof v.inventory_quantity === 'number'
            ? v.inventory_quantity
            : typeof v.stock_quantity === 'number'
              ? v.stock_quantity
              : 0
        const safeQty = Math.max(0, Math.floor(qty))
        sum += safeQty
        const rawLabel = (v.option1 ?? v.title ?? 'One Size').trim()
        const label = rawLabel === 'Default Title' ? 'One Size' : rawLabel
        if (v.admin_graphql_api_id || v.id !== undefined) {
          nextVariantMap[label] =
            v.admin_graphql_api_id ?? String(v.id)
        }
        if (safeQty > 0 && !availableSizes.includes(label)) {
          availableSizes.push(label)
        }
      }
      nextStock = sum
      if (availableSizes.length > 0) {
        nextSizes = availableSizes
      }
    } else if (typeof payload.stock_quantity === 'number') {
      nextStock = Math.max(0, Math.floor(payload.stock_quantity))
    } else if (typeof payload.available === 'number') {
      nextStock = Math.max(0, Math.floor(payload.available))
    } else if (payload.stock_status === 'outofstock') {
      nextStock = 0
    }

    if (Array.isArray(payload.sizes) && payload.sizes.length > 0) {
      nextSizes = (payload.sizes as unknown[])
        .map((s) => String(s).trim())
        .filter(Boolean)
    }

    const [updated] = await database
      .update(products)
      .set({
        stock_count: nextStock,
        sizes_json: nextSizes,
        external_variant_map_json: nextVariantMap,
      })
      .where(eq(products.id, product.id))
      .returning()

    return {
      status: 200,
      body: {
        ok: true,
        event: 'stock_synced',
        productId: updated.id,
        slug: updated.slug,
        stock_count: updated.stock_count,
        sizes_json: updated.sizes_json,
      },
    }
  }

  // 2. Fulfillment / Delivery Sync
  const targetTransition = classifyInboundFulfillment(topic, payload)
  const externalOrderId = extractExternalOrderId(payload)
  if (!targetTransition || !externalOrderId) {
    return {
      status: 200,
      body: {
        ok: true,
        ignored: true,
        topic: topic || 'unknown',
      },
    }
  }

  const candidateOrderIds = [
    externalOrderId,
    ...(externalOrderId.startsWith('gid://shopify/Order/')
      ? [externalOrderId.replace('gid://shopify/Order/', '')]
      : [`gid://shopify/Order/${externalOrderId}`]),
  ]

  const [order] = await database
    .select()
    .from(orders)
    .where(inArray(orders.external_order_id, candidateOrderIds))
    .limit(1)

  if (!order) {
    return {
      status: 200,
      body: {
        ok: true,
        ignored: true,
        reason: 'No matching Loomi order for external_order_id',
        externalOrderId,
      },
    }
  }

  const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
  const trackingUrl = `${baseUrl}/t/${order.tracking_token}`

  if (targetTransition === 'DISPATCHED') {
    if (
      order.status === 'DISPATCHED' ||
      order.status === 'DELIVERED' ||
      order.status === 'RELEASED'
    ) {
      return {
        status: 200,
        body: {
          ok: true,
          idempotent: true,
          orderRef: order.ref_code,
          status: order.status,
        },
      }
    }

    if (
      order.status !== 'PAID_IN_ESCROW' &&
      order.status !== 'SETTLED_INSTANT'
    ) {
      return {
        status: 409,
        body: {
          ok: false,
          error: `Cannot mark DISPATCHED from status ${order.status}`,
        },
      }
    }

    const [updated] = await database
      .update(orders)
      .set({ status: 'DISPATCHED' })
      .where(
        and(
          eq(orders.id, order.id),
          inArray(orders.status, ['PAID_IN_ESCROW', 'SETTLED_INSTANT']),
        ),
      )
      .returning()

    if (updated) {
      await sendSms({
        to: updated.buyer_phone,
        message: `Loomi order ${updated.ref_code} has been dispatched by the store. Track your parcel: ${trackingUrl}`,
      }).catch((err) => {
        console.error('[loomi/store-webhook] Failed to send DISPATCHED SMS:', err)
      })
    }

    return {
      status: 200,
      body: {
        ok: true,
        event: 'fulfillment_synced',
        orderRef: order.ref_code,
        status: updated?.status ?? order.status,
      },
    }
  }

  // DELIVERED transition -> SMS + 48h escrow timer
  if (order.status === 'DELIVERED' || order.status === 'RELEASED') {
    return {
      status: 200,
      body: {
        ok: true,
        idempotent: true,
        orderRef: order.ref_code,
        status: order.status,
      },
    }
  }

  if (
    order.status !== 'PAID_IN_ESCROW' &&
    order.status !== 'SETTLED_INSTANT' &&
    order.status !== 'DISPATCHED'
  ) {
    return {
      status: 409,
      body: {
        ok: false,
        error: `Cannot mark DELIVERED from status ${order.status}`,
      },
    }
  }

  const [updated] = await database
    .update(orders)
    .set({ status: 'DELIVERED', delivered_at: new Date() })
    .where(
      and(
        eq(orders.id, order.id),
        inArray(orders.status, [
          'PAID_IN_ESCROW',
          'SETTLED_INSTANT',
          'DISPATCHED',
        ]),
      ),
    )
    .returning()

  if (!updated) {
    return {
      status: 200,
      body: {
        ok: true,
        idempotent: true,
        orderRef: order.ref_code,
        status: order.status,
      },
    }
  }

  const delayMs = getEnv().ESCROW_RELEASE_DELAY_MS
  const scheduled = await scheduleEscrowRelease(updated.id, delayMs, {
    db: database,
  })

  await sendSms({
    to: updated.buyer_phone,
    message: `Loomi order ${updated.ref_code} has been delivered. Confirm receipt or report an issue within 48h: ${trackingUrl}`,
  }).catch((err) => {
    console.error('[loomi/store-webhook] Failed to send DELIVERED SMS:', err)
  })

  return {
    status: 200,
    body: {
      ok: true,
      event: 'delivery_synced',
      orderRef: updated.ref_code,
      status: updated.status,
      escrowJobId: scheduled.jobId,
      delayMs: scheduled.delayMs,
    },
  }
}
