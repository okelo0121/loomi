import '@tanstack/react-start/server-only'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { StorePlatform } from '@/db/schema'
import { deriveDefaultUsdCents } from '@/lib/business-rules'
import { getEnv } from '@/lib/env'

const SHOPIFY_ADMIN_API_VERSION = '2025-01'

export interface StoreCredentials {
  platform: StorePlatform
  storeUrl: string
  /** WooCommerce Consumer Key or Shopify app client / label */
  apiKey: string
  /** WooCommerce Consumer Secret or Shopify Admin API Access Token */
  apiSecret: string
}

export interface ExternalCatalogProduct {
  externalProductId: string
  title: string
  priceKes: number
  priceUsdCents: number
  sizes: string[]
  stockCount: number
  imageUrl: string | null
  variantMap: Record<string, string>
}

export interface OutboundStoreOrderInput {
  orderRef: string
  externalProductId: string
  externalVariantId?: string | null
  selectedSize?: string | null
  quantity?: number
  buyerPhone: string
  buyerLocation: string
  itemTotal: number
  deliveryFee: number
  currency: 'KES' | 'USD'
  trackingUrl: string
}

export interface OutboundStoreOrderResult {
  externalOrderId: string
  externalOrderName?: string | null
  platform: StorePlatform
  mode: 'live' | 'mock'
}

export class StoreSyncError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'STORE_SYNC_ERROR') {
    super(message)
    this.name = 'StoreSyncError'
    this.status = status
    this.code = code
  }
}

// --- AES-256-GCM Credential Encryption (key derived from SESSION_SECRET) ---

function deriveAesKey(secretOverride?: string): Buffer {
  const secret = secretOverride ?? getEnv().SESSION_SECRET
  return createHash('sha256').update(secret, 'utf8').digest()
}

export function encryptStoreSecret(
  plaintext: string,
  secretOverride?: string,
): string {
  const key = deriveAesKey(secretOverride)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ])
  const authTag = cipher.getAuthTag()
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`
}

export function decryptStoreSecret(
  encoded: string,
  secretOverride?: string,
): string {
  const parts = encoded.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new StoreSyncError(
      500,
      'Invalid encrypted store credential format',
      'INVALID_ENCRYPTED_CREDENTIAL',
    )
  }

  try {
    const key = deriveAesKey(secretOverride)
    const iv = Buffer.from(parts[1]!, 'base64url')
    const authTag = Buffer.from(parts[2]!, 'base64url')
    const ciphertext = Buffer.from(parts[3]!, 'base64url')

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ])
    return decrypted.toString('utf8')
  } catch {
    throw new StoreSyncError(
      500,
      'Failed to decrypt store credentials',
      'DECRYPTION_FAILED',
    )
  }
}

// --- Store URL & Webhook HMAC Helpers ---

export function normalizeStoreUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new StoreSyncError(400, 'Store URL is required', 'INVALID_STORE_URL')
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new StoreSyncError(400, 'Enter a valid store URL', 'INVALID_STORE_URL')
  }

  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') {
    throw new StoreSyncError(
      400,
      'Store URL must use https://',
      'INVALID_STORE_URL',
    )
  }

  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
}

export function shouldUseMockStoreAdapter(storeUrl: string): boolean {
  try {
    const parsed = new URL(storeUrl)
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host.endsWith('.mock') ||
      host.endsWith('.local') ||
      host.endsWith('.test') ||
      host.includes('demo-store')
    )
  } catch {
    return false
  }
}

export function signStoreWebhookPayload(
  rawBody: string,
  webhookSecret: string,
): string {
  return createHmac('sha256', webhookSecret)
    .update(rawBody, 'utf8')
    .digest('base64')
}

export function verifyStoreWebhookSignature(
  platform: StorePlatform,
  request: Request,
  rawBody: string,
  webhookSecret: string,
): boolean {
  if (!webhookSecret) return false

  const headerName =
    platform === 'woocommerce'
      ? 'x-wc-webhook-signature'
      : 'x-shopify-hmac-sha256'
  const provided = request.headers.get(headerName)?.trim()
  if (!provided) return false

  const expected = signStoreWebhookPayload(rawBody, webhookSecret)
  const providedBuf = Buffer.from(provided, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (providedBuf.length !== expectedBuf.length) {
    return false
  }
  return timingSafeEqual(providedBuf, expectedBuf)
}

// --- Currency Conversion Helper ---

function convertExternalPrice(
  rawAmount: number,
  storeCurrency: string,
  fxRate: number,
): { priceKes: number; priceUsdCents: number } {
  const safeAmount = Number.isFinite(rawAmount) && rawAmount >= 0 ? rawAmount : 0
  const upper = storeCurrency.trim().toUpperCase()
  if (upper === 'KES') {
    const priceKes = Math.round(safeAmount)
    const priceUsdCents = deriveDefaultUsdCents(priceKes, fxRate)
    return { priceKes, priceUsdCents }
  }
  // USD (or non-KES store currency): store USD cents and convert to whole integer KES
  const priceUsdCents = Math.round(safeAmount * 100)
  const priceKes = Math.max(0, Math.round(safeAmount * fxRate))
  return { priceKes, priceUsdCents }
}

// --- Deterministic Mock Catalogs (Demo / Test Store Adapters) ---

function getMockStoreCatalog(platform: StorePlatform): ExternalCatalogProduct[] {
  if (platform === 'woocommerce') {
    return [
      {
        externalProductId: 'wc-101',
        title: 'Kikoy Tailored Resort Blazer',
        priceKes: 6800,
        priceUsdCents: deriveDefaultUsdCents(6800, getEnv().LOOMI_FX_KES_PER_USD),
        sizes: ['S', 'M', 'L'],
        stockCount: 9,
        imageUrl: '/images/maasai-denim.jpg',
        variantMap: { S: 'wc-var-101-s', M: 'wc-var-101-m', L: 'wc-var-101-l' },
      },
      {
        externalProductId: 'wc-102',
        title: 'Lamu Handwoven Silk Wrap Dress',
        priceKes: 5400,
        priceUsdCents: deriveDefaultUsdCents(5400, getEnv().LOOMI_FX_KES_PER_USD),
        sizes: ['XS', 'S', 'M', 'L'],
        stockCount: 6,
        imageUrl: '/images/zuri-slip.jpg',
        variantMap: {
          XS: 'wc-var-102-xs',
          S: 'wc-var-102-s',
          M: 'wc-var-102-m',
          L: 'wc-var-102-l',
        },
      },
    ]
  }

  return [
    {
      externalProductId: 'gid://shopify/Product/9001',
      title: 'Westlands Cropped Utility Jacket',
      priceKes: 5900,
      priceUsdCents: deriveDefaultUsdCents(5900, getEnv().LOOMI_FX_KES_PER_USD),
      sizes: ['S', 'M', 'L', 'XL'],
      stockCount: 12,
      imageUrl: '/images/kawangware-street.jpg',
      variantMap: {
        S: 'gid://shopify/ProductVariant/90011',
        M: 'gid://shopify/ProductVariant/90012',
        L: 'gid://shopify/ProductVariant/90013',
        XL: 'gid://shopify/ProductVariant/90014',
      },
    },
    {
      externalProductId: 'gid://shopify/Product/9002',
      title: 'Karura Pleated Satin Slip',
      priceKes: 4900,
      priceUsdCents: deriveDefaultUsdCents(4900, getEnv().LOOMI_FX_KES_PER_USD),
      sizes: ['XS', 'S', 'M'],
      stockCount: 7,
      imageUrl: '/images/zuri-slip.jpg',
      variantMap: {
        XS: 'gid://shopify/ProductVariant/90021',
        S: 'gid://shopify/ProductVariant/90022',
        M: 'gid://shopify/ProductVariant/90023',
      },
    },
  ]
}

// --- WooCommerce REST API v3 Helpers ---

function buildWooAuthHeader(apiKey: string, apiSecret: string): string {
  return `Basic ${Buffer.from(`${apiKey}:${apiSecret}`, 'utf8').toString('base64')}`
}

async function validateWooCommerce(
  creds: StoreCredentials,
): Promise<{ shopName: string; currency: string; mode: 'live' | 'mock' }> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return { shopName: 'WooCommerce Demo Store', currency: 'KES', mode: 'mock' }
  }

  const res = await fetch(`${creds.storeUrl}/wp-json/wc/v3/products?per_page=1`, {
    method: 'GET',
    headers: {
      Authorization: buildWooAuthHeader(creds.apiKey, creds.apiSecret),
      Accept: 'application/json',
    },
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new StoreSyncError(
      res.status === 401 || res.status === 403 ? 401 : 502,
      `WooCommerce connection failed (${res.status}): ${errText.slice(0, 180)}`,
      'WOOCOMMERCE_AUTH_FAILED',
    )
  }

  return {
    shopName: new URL(creds.storeUrl).hostname,
    currency: 'KES',
    mode: 'live',
  }
}

interface WooRawVariation {
  id: number | string
  price?: string
  stock_quantity?: number | null
  stock_status?: string
  attributes?: Array<{ name?: string; option?: string }>
}

interface WooRawProduct {
  id: number | string
  name?: string
  type?: string
  price?: string
  regular_price?: string
  stock_quantity?: number | null
  stock_status?: string
  images?: Array<{ src?: string }>
  attributes?: Array<{ name?: string; options?: string[] }>
  variations?: Array<number | string>
}

async function fetchWooCommerceProducts(
  creds: StoreCredentials,
): Promise<ExternalCatalogProduct[]> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return getMockStoreCatalog('woocommerce')
  }

  const authHeader = buildWooAuthHeader(creds.apiKey, creds.apiSecret)
  const res = await fetch(
    `${creds.storeUrl}/wp-json/wc/v3/products?status=publish&per_page=50`,
    {
      method: 'GET',
      headers: { Authorization: authHeader, Accept: 'application/json' },
    },
  )

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new StoreSyncError(
      502,
      `WooCommerce product sync failed (${res.status}): ${errText.slice(0, 180)}`,
      'WOOCOMMERCE_SYNC_FAILED',
    )
  }

  const rawProducts = (await res.json()) as WooRawProduct[]
  const fxRate = getEnv().LOOMI_FX_KES_PER_USD
  const items: ExternalCatalogProduct[] = []

  for (const prod of rawProducts) {
    const externalProductId = String(prod.id)
    const title = (prod.name ?? '').trim()
    if (!title) continue

    const basePrice = Number(prod.price || prod.regular_price || 0)
    const { priceKes, priceUsdCents } = convertExternalPrice(
      basePrice,
      'KES',
      fxRate,
    )

    const variantMap: Record<string, string> = {}
    let sizes: string[] = []
    let stockCount =
      typeof prod.stock_quantity === 'number' && prod.stock_quantity >= 0
        ? prod.stock_quantity
        : prod.stock_status === 'outofstock'
          ? 0
          : 5

    if (
      prod.type === 'variable' &&
      Array.isArray(prod.variations) &&
      prod.variations.length > 0
    ) {
      const varRes = await fetch(
        `${creds.storeUrl}/wp-json/wc/v3/products/${encodeURIComponent(externalProductId)}/variations?per_page=50`,
        {
          method: 'GET',
          headers: { Authorization: authHeader, Accept: 'application/json' },
        },
      )
      if (varRes.ok) {
        const variations = (await varRes.json()) as WooRawVariation[]
        let totalStock = 0
        for (const v of variations) {
          const sizeAttr =
            v.attributes?.find((a) =>
              (a.name ?? '').toLowerCase().includes('size'),
            ) ?? v.attributes?.[0]
          const label = sizeAttr?.option?.trim() || `Var-${v.id}`
          if (!sizes.includes(label)) {
            sizes.push(label)
          }
          variantMap[label] = String(v.id)
          if (typeof v.stock_quantity === 'number' && v.stock_quantity > 0) {
            totalStock += v.stock_quantity
          } else if (v.stock_status === 'instock') {
            totalStock += 1
          }
        }
        if (variations.length > 0) {
          stockCount = totalStock
        }
      }
    }

    if (sizes.length === 0) {
      const sizeAttr = prod.attributes?.find((a) =>
        (a.name ?? '').toLowerCase().includes('size'),
      )
      sizes =
        sizeAttr?.options?.map((s) => s.trim()).filter(Boolean) ?? ['One Size']
    }

    items.push({
      externalProductId,
      title,
      priceKes,
      priceUsdCents,
      sizes,
      stockCount,
      imageUrl: prod.images?.[0]?.src?.trim() || null,
      variantMap,
    })
  }

  return items
}

async function createWooCommerceOrder(
  creds: StoreCredentials,
  input: OutboundStoreOrderInput,
): Promise<OutboundStoreOrderResult> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return {
      externalOrderId: `wc-order-${input.orderRef}`,
      platform: 'woocommerce',
      mode: 'mock',
    }
  }

  const numericProductId = Number.parseInt(input.externalProductId, 10)
  const numericVariationId = input.externalVariantId
    ? Number.parseInt(input.externalVariantId, 10)
    : Number.NaN

  const lineItem: Record<string, unknown> = {
    product_id: Number.isFinite(numericProductId)
      ? numericProductId
      : input.externalProductId,
    quantity: input.quantity ?? 1,
  }
  if (input.externalVariantId) {
    lineItem.variation_id = Number.isFinite(numericVariationId)
      ? numericVariationId
      : input.externalVariantId
  }

  const res = await fetch(`${creds.storeUrl}/wp-json/wc/v3/orders`, {
    method: 'POST',
    headers: {
      Authorization: buildWooAuthHeader(creds.apiKey, creds.apiSecret),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      status: 'processing',
      set_paid: true,
      payment_method: 'loomi_escrow',
      payment_method_title: 'Loomi Escrow (M-Pesa / Card)',
      billing: {
        phone: input.buyerPhone,
        address_1: input.buyerLocation,
      },
      shipping: {
        address_1: input.buyerLocation,
      },
      line_items: [lineItem],
      meta_data: [
        { key: '_loomi_order_ref', value: input.orderRef },
        { key: '_loomi_tracking_url', value: input.trackingUrl },
        ...(input.selectedSize
          ? [{ key: '_loomi_selected_size', value: input.selectedSize }]
          : []),
      ],
    }),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new StoreSyncError(
      502,
      `WooCommerce order creation failed (${res.status}): ${errText.slice(0, 180)}`,
      'WOOCOMMERCE_ORDER_FAILED',
    )
  }

  const data = (await res.json()) as { id?: number | string }
  if (data.id === undefined || data.id === null) {
    throw new StoreSyncError(
      502,
      'WooCommerce order response missing id',
      'WOOCOMMERCE_ORDER_FAILED',
    )
  }

  return {
    externalOrderId: String(data.id),
    platform: 'woocommerce',
    mode: 'live',
  }
}

// --- Shopify Admin GraphQL API Helpers ---

async function shopifyGraphql<T>(
  creds: StoreCredentials,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const endpoint = `${creds.storeUrl}/admin/api/${SHOPIFY_ADMIN_API_VERSION}/graphql.json`
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Shopify-Access-Token': creds.apiSecret,
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new StoreSyncError(
      res.status === 401 || res.status === 403 ? 401 : 502,
      `Shopify Admin GraphQL failed (${res.status}): ${errText.slice(0, 180)}`,
      'SHOPIFY_API_FAILED',
    )
  }

  const payload = (await res.json()) as {
    data?: T
    errors?: Array<{ message?: string }>
  }
  if (payload.errors && payload.errors.length > 0) {
    throw new StoreSyncError(
      502,
      `Shopify GraphQL error: ${payload.errors.map((e) => e.message).join('; ')}`,
      'SHOPIFY_GRAPHQL_ERROR',
    )
  }
  if (!payload.data) {
    throw new StoreSyncError(
      502,
      'Shopify GraphQL returned empty data',
      'SHOPIFY_GRAPHQL_ERROR',
    )
  }
  return payload.data
}

async function validateShopify(
  creds: StoreCredentials,
): Promise<{ shopName: string; currency: string; mode: 'live' | 'mock' }> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return { shopName: 'Shopify Demo Store', currency: 'KES', mode: 'mock' }
  }

  const data = await shopifyGraphql<{
    shop?: { name?: string; currencyCode?: string }
  }>(creds, `query { shop { name currencyCode } }`)

  return {
    shopName: data.shop?.name ?? new URL(creds.storeUrl).hostname,
    currency: data.shop?.currencyCode ?? 'USD',
    mode: 'live',
  }
}

async function fetchShopifyProducts(
  creds: StoreCredentials,
): Promise<ExternalCatalogProduct[]> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return getMockStoreCatalog('shopify')
  }

  const data = await shopifyGraphql<{
    shop?: { currencyCode?: string }
    products?: {
      nodes?: Array<{
        id: string
        title: string
        featuredImage?: { url?: string } | null
        variants?: {
          nodes?: Array<{
            id: string
            title?: string
            price?: string
            inventoryQuantity?: number | null
            inventoryPolicy?: string | null
            inventoryItem?: { tracked?: boolean | null } | null
            selectedOptions?: Array<{ name?: string; value?: string }>
          }>
        }
      }>
    }
  }>(
    creds,
    `query FetchActiveProducts {
      shop { currencyCode }
      products(first: 50, query: "status:active") {
        nodes {
          id
          title
          featuredImage { url }
          variants(first: 25) {
            nodes {
              id
              title
              price
              inventoryQuantity
              inventoryPolicy
              inventoryItem { tracked }
              selectedOptions { name value }
            }
          }
        }
      }
    }`,
  )

  const currency = data.shop?.currencyCode ?? 'USD'
  const fxRate = getEnv().LOOMI_FX_KES_PER_USD
  const nodes = data.products?.nodes ?? []
  const items: ExternalCatalogProduct[] = []

  for (const node of nodes) {
    const title = node.title?.trim()
    if (!title) continue

    const variants = node.variants?.nodes ?? []
    const firstPrice = Number(variants[0]?.price ?? 0)
    const { priceKes, priceUsdCents } = convertExternalPrice(
      firstPrice,
      currency,
      fxRate,
    )

    const sizes: string[] = []
    const variantMap: Record<string, string> = {}
    let totalStock = 0
    let hasUntrackedOrContinueVariant = false

    for (const v of variants) {
      const sizeOpt =
        v.selectedOptions?.find((o) =>
          (o.name ?? '').toLowerCase().includes('size'),
        ) ?? v.selectedOptions?.[0]
      const rawLabel = sizeOpt?.value?.trim() || v.title?.trim() || 'One Size'
      const label = rawLabel === 'Default Title' ? 'One Size' : rawLabel
      if (!sizes.includes(label)) {
        sizes.push(label)
      }
      variantMap[label] = v.id
      if (typeof v.inventoryQuantity === 'number' && v.inventoryQuantity > 0) {
        totalStock += v.inventoryQuantity
      } else if (
        v.inventoryItem?.tracked === false ||
        v.inventoryPolicy === 'CONTINUE'
      ) {
        hasUntrackedOrContinueVariant = true
      }
    }

    // Shopify products with untracked inventory (e.g. Gift Cards / made-to-order)
    // report inventoryQuantity = 0; treat them as sellable so checkout works cleanly.
    const resolvedStock =
      totalStock > 0 ? totalStock : hasUntrackedOrContinueVariant ? 99 : 0

    items.push({
      externalProductId: node.id,
      title,
      priceKes:
        priceKes > 0 || priceUsdCents === 0
          ? priceKes
          : Math.round((priceUsdCents / 100) * fxRate),
      priceUsdCents,
      sizes: sizes.length > 0 ? sizes : ['One Size'],
      stockCount: resolvedStock,
      imageUrl: node.featuredImage?.url?.trim() || null,
      variantMap,
    })
  }

  return items
}

function formatShopifyVariantGid(rawVariantId: string): string {
  const trimmed = rawVariantId.trim()
  if (trimmed.startsWith('gid://shopify/ProductVariant/')) {
    return trimmed
  }
  const numeric = trimmed.replace(/^.*\/(\d+)$/, '$1')
  return `gid://shopify/ProductVariant/${numeric}`
}

function formatE164PhoneForShopify(rawPhone: string): string | undefined {
  const trimmed = rawPhone.trim().replace(/[\s()-]+/g, '')
  if (!trimmed) return undefined
  const withPlus = trimmed.startsWith('+')
    ? trimmed
    : trimmed.startsWith('0') && trimmed.length === 10
      ? `+254${trimmed.slice(1)}`
      : `+${trimmed.replace(/^\+/, '')}`
  return /^\+[1-9]\d{6,14}$/.test(withPlus) ? withPlus : undefined
}

async function createShopifyOrder(
  creds: StoreCredentials,
  input: OutboundStoreOrderInput,
): Promise<OutboundStoreOrderResult> {
  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return {
      externalOrderId: `gid://shopify/Order/${input.orderRef}`,
      externalOrderName: `#${input.orderRef}`,
      platform: 'shopify',
      mode: 'mock',
    }
  }

  const formattedVariantId = input.externalVariantId
    ? formatShopifyVariantGid(input.externalVariantId)
    : null

  const lineItem = formattedVariantId
    ? { variantId: formattedVariantId, quantity: input.quantity ?? 1 }
    : {
        title: `Loomi Order ${input.orderRef}`,
        quantity: input.quantity ?? 1,
        priceSet: {
          shopMoney: {
            amount:
              input.currency === 'USD'
                ? (input.itemTotal / 100).toFixed(2)
                : String(input.itemTotal),
            currencyCode: input.currency,
          },
        },
      }

  const e164Phone = formatE164PhoneForShopify(input.buyerPhone)

  const orderInput: Record<string, unknown> = {
    financialStatus: 'PAID',
    ...(formattedVariantId ? {} : { currency: input.currency }),
    ...(e164Phone ? { phone: e164Phone } : {}),
    note: `Loomi Escrow Order ${input.orderRef} | Buyer: ${input.buyerPhone} | Delivery: ${input.buyerLocation} | Track: ${input.trackingUrl}`,
    tags: ['loomi', input.orderRef],
    lineItems: [lineItem],
  }

  const data = await shopifyGraphql<{
    orderCreate?: {
      order?: { id?: string; name?: string } | null
      userErrors?: Array<{ field?: string[]; message?: string }>
    }
  }>(
    creds,
    `mutation CreateLoomiOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
      orderCreate(order: $order, options: $options) {
        order { id name }
        userErrors { field message }
      }
    }`,
    {
      order: orderInput,
      options: {
        inventoryBehaviour: 'DECREMENT_IGNORING_POLICY',
      },
    },
  )

  const userErrors = data.orderCreate?.userErrors ?? []
  if (userErrors.length > 0) {
    const details = userErrors
      .map((e) =>
        e.field?.length ? `${e.field.join('.')}: ${e.message}` : e.message,
      )
      .join('; ')
    console.error(
      `[loomi/shopify-orderCreate] userErrors for ${input.orderRef}:`,
      JSON.stringify(userErrors),
    )
    throw new StoreSyncError(
      502,
      `Shopify orderCreate failed: ${details}`,
      'SHOPIFY_ORDER_FAILED',
    )
  }

  const orderId = data.orderCreate?.order?.id
  const orderName = data.orderCreate?.order?.name ?? null
  if (!orderId) {
    throw new StoreSyncError(
      502,
      'Shopify orderCreate response missing order.id',
      'SHOPIFY_ORDER_FAILED',
    )
  }

  console.info(
    `[loomi/shopify-orderCreate] Created Shopify order ${orderName ?? orderId} (${orderId}) for Loomi ${input.orderRef}`,
  )

  return {
    externalOrderId: orderId,
    externalOrderName: orderName,
    platform: 'shopify',
    mode: 'live',
  }
}

// --- Unified Platform Dispatchers ---

export async function validateExternalStoreConnection(
  creds: StoreCredentials,
): Promise<{ shopName: string; currency: string; mode: 'live' | 'mock' }> {
  if (creds.platform === 'woocommerce') {
    return validateWooCommerce(creds)
  }
  return validateShopify(creds)
}

export async function fetchExternalStoreProducts(
  creds: StoreCredentials,
): Promise<ExternalCatalogProduct[]> {
  if (creds.platform === 'woocommerce') {
    return fetchWooCommerceProducts(creds)
  }
  return fetchShopifyProducts(creds)
}

export async function createExternalStoreOrder(
  creds: StoreCredentials,
  input: OutboundStoreOrderInput,
): Promise<OutboundStoreOrderResult> {
  if (creds.platform === 'woocommerce') {
    return createWooCommerceOrder(creds, input)
  }
  return createShopifyOrder(creds, input)
}

// --- Shopify 1-Click OAuth & Webhook Registration Helpers ---

export const SHOPIFY_OAUTH_STATE_COOKIE_NAME = 'loomi_shopify_oauth_state'
export const SHOPIFY_OAUTH_SCOPES = 'read_products,write_orders,read_inventory'
const SHOPIFY_OAUTH_STATE_MAX_AGE_SEC = 600 // 10 minutes

export interface ShopifyOAuthStatePayload {
  nonce: string
  creatorId: string
  shop: string
  exp: number
}

const SHOPIFY_DOMAIN_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/

export function normalizeShopifyShopDomain(rawShop: string): string {
  const cleaned = rawShop.trim().toLowerCase()
  if (!cleaned) {
    throw new StoreSyncError(
      400,
      'Enter your Shopify store domain (e.g. yourstore.myshopify.com)',
      'INVALID_SHOPIFY_DOMAIN',
    )
  }

  let host = cleaned
    .replace(/^https?:\/\//i, '')
    .split('/')[0]!
    .split('?')[0]!
    .split('#')[0]!
    .trim()

  if (!host) {
    throw new StoreSyncError(
      400,
      'Enter a valid Shopify store domain',
      'INVALID_SHOPIFY_DOMAIN',
    )
  }

  if (!host.includes('.')) {
    host = `${host}.myshopify.com`
  }

  if (!SHOPIFY_DOMAIN_REGEX.test(host)) {
    throw new StoreSyncError(
      400,
      'Shopify domain must be a valid *.myshopify.com hostname',
      'INVALID_SHOPIFY_DOMAIN',
    )
  }

  return host
}

function signShopifyStateDigest(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('base64url')
}

function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {}
  const out: Record<string, string> = {}
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) {
      out[key] = decodeURIComponent(val)
    }
  }
  return out
}

export function createShopifyOAuthState(
  input: { creatorId: string; shop: string },
  nowMs: number = Date.now(),
): { state: string; cookie: string } {
  const env = getEnv()
  const payload: ShopifyOAuthStatePayload = {
    nonce: randomBytes(16).toString('base64url'),
    creatorId: input.creatorId,
    shop: input.shop,
    exp: nowMs + SHOPIFY_OAUTH_STATE_MAX_AGE_SEC * 1000,
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  )
  const sig = signShopifyStateDigest(encoded, env.SESSION_SECRET)
  const state = `${encoded}.${sig}`

  const parts = [
    `${SHOPIFY_OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(state)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SHOPIFY_OAUTH_STATE_MAX_AGE_SEC}`,
  ]
  if (env.NODE_ENV === 'production') {
    parts.push('Secure')
  }

  return { state, cookie: parts.join('; ') }
}

export function verifyShopifyOAuthState(
  stateParam: string | null,
  request: Request,
  nowMs: number = Date.now(),
): ShopifyOAuthStatePayload | null {
  if (!stateParam) return null
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const cookieState = cookies[SHOPIFY_OAUTH_STATE_COOKIE_NAME]
  if (!cookieState) return null

  const stateBuf = Buffer.from(stateParam, 'utf8')
  const cookieBuf = Buffer.from(cookieState, 'utf8')
  if (
    stateBuf.length !== cookieBuf.length ||
    !timingSafeEqual(stateBuf, cookieBuf)
  ) {
    return null
  }

  const parts = stateParam.split('.')
  if (parts.length !== 2) return null
  const [encoded, providedSig] = parts
  if (!encoded || !providedSig) return null

  const env = getEnv()
  const expectedSig = signShopifyStateDigest(encoded, env.SESSION_SECRET)
  const providedBuf = Buffer.from(providedSig, 'utf8')
  const expectedBuf = Buffer.from(expectedSig, 'utf8')
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<ShopifyOAuthStatePayload>
    if (
      typeof parsed.nonce !== 'string' ||
      typeof parsed.creatorId !== 'string' ||
      typeof parsed.shop !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (nowMs >= parsed.exp) {
      return null
    }
    return {
      nonce: parsed.nonce,
      creatorId: parsed.creatorId,
      shop: parsed.shop,
      exp: parsed.exp,
    }
  } catch {
    return null
  }
}

export function buildClearShopifyOAuthStateCookie(): string {
  const env = getEnv()
  const parts = [
    `${SHOPIFY_OAUTH_STATE_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ]
  if (env.NODE_ENV === 'production') {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildShopifyAuthorizeUrl(input: {
  shop: string
  state: string
}): string {
  const env = getEnv()
  if (!env.SHOPIFY_CLIENT_ID) {
    throw new StoreSyncError(
      400,
      'Shopify OAuth is not configured (missing SHOPIFY_CLIENT_ID)',
      'SHOPIFY_OAUTH_NOT_CONFIGURED',
    )
  }

  const params = new URLSearchParams({
    client_id: env.SHOPIFY_CLIENT_ID,
    scope: SHOPIFY_OAUTH_SCOPES,
    redirect_uri: env.SHOPIFY_REDIRECT_URI,
    state: input.state,
  })
  return `https://${input.shop}/admin/oauth/authorize?${params.toString()}`
}

function buildCanonicalShopifyOAuthMessage(searchParams: URLSearchParams): string {
  const entries: Array<[string, string]> = []
  searchParams.forEach((value, key) => {
    if (key === 'hmac' || key === 'signature') return
    entries.push([key, value])
  })
  entries.sort(([a], [b]) => a.localeCompare(b))
  return entries.map(([k, v]) => `${k}=${v}`).join('&')
}

export function signShopifyOAuthParams(
  params: Record<string, string>,
  clientSecret: string,
): string {
  const sp = new URLSearchParams(params)
  const message = buildCanonicalShopifyOAuthMessage(sp)
  return createHmac('sha256', clientSecret).update(message, 'utf8').digest('hex')
}

export function verifyShopifyOAuthHmac(
  url: URL,
  clientSecret: string,
): boolean {
  const providedHmac = url.searchParams.get('hmac')?.trim().toLowerCase()
  if (!providedHmac || !clientSecret) return false

  const message = buildCanonicalShopifyOAuthMessage(url.searchParams)
  const expectedHmac = createHmac('sha256', clientSecret)
    .update(message, 'utf8')
    .digest('hex')

  const providedBuf = Buffer.from(providedHmac, 'utf8')
  const expectedBuf = Buffer.from(expectedHmac, 'utf8')
  if (providedBuf.length !== expectedBuf.length) {
    return false
  }
  return timingSafeEqual(providedBuf, expectedBuf)
}

export async function exchangeShopifyOAuthCode(
  shop: string,
  code: string,
): Promise<{ accessToken: string; scope: string }> {
  const env = getEnv()
  if (!env.SHOPIFY_CLIENT_ID || !env.SHOPIFY_CLIENT_SECRET) {
    throw new StoreSyncError(
      400,
      'Shopify OAuth credentials are not configured',
      'SHOPIFY_OAUTH_NOT_CONFIGURED',
    )
  }

  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: env.SHOPIFY_CLIENT_ID,
      client_secret: env.SHOPIFY_CLIENT_SECRET,
      code,
    }),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new StoreSyncError(
      502,
      `Shopify OAuth token exchange failed (${res.status}): ${errText.slice(0, 180)}`,
      'SHOPIFY_TOKEN_EXCHANGE_FAILED',
    )
  }

  const data = (await res.json()) as {
    access_token?: string
    scope?: string
  }
  if (!data.access_token) {
    throw new StoreSyncError(
      502,
      'Shopify OAuth response missing access_token',
      'SHOPIFY_TOKEN_EXCHANGE_FAILED',
    )
  }

  return {
    accessToken: data.access_token,
    scope: data.scope ?? SHOPIFY_OAUTH_SCOPES,
  }
}

export const SHOPIFY_WEBHOOK_TOPICS = [
  'PRODUCTS_UPDATE',
  'INVENTORY_LEVELS_UPDATE',
  'ORDERS_FULFILLED',
] as const

export async function registerShopifyWebhooks(
  creds: StoreCredentials,
  callbackUrl: string,
): Promise<{ registered: string[]; failed: Array<{ topic: string; reason: string }> }> {
  const registered: string[] = []
  const failed: Array<{ topic: string; reason: string }> = []

  if (shouldUseMockStoreAdapter(creds.storeUrl)) {
    return {
      registered: [...SHOPIFY_WEBHOOK_TOPICS],
      failed,
    }
  }

  for (const topic of SHOPIFY_WEBHOOK_TOPICS) {
    try {
      const data = await shopifyGraphql<{
        webhookSubscriptionCreate?: {
          webhookSubscription?: { id?: string; topic?: string } | null
          userErrors?: Array<{ field?: string[]; message?: string }>
        }
      }>(
        creds,
        `mutation RegisterLoomiWebhook($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
            webhookSubscription { id topic }
            userErrors { field message }
          }
        }`,
        {
          topic,
          webhookSubscription: {
            callbackUrl,
            format: 'JSON',
          },
        },
      )

      const userErrors = data.webhookSubscriptionCreate?.userErrors ?? []
      if (userErrors.length > 0) {
        const msg = userErrors.map((e) => e.message).join('; ')
        // Shopify returns "Address for this topic has already been taken" if already registered
        if (msg.toLowerCase().includes('already been taken')) {
          registered.push(topic)
        } else {
          failed.push({ topic, reason: msg })
        }
      } else {
        registered.push(topic)
      }
    } catch (err) {
      failed.push({
        topic,
        reason: err instanceof Error ? err.message : 'Unknown error',
      })
    }
  }

  return { registered, failed }
}
