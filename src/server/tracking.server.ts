import '@tanstack/react-start/server-only'
import { asc, desc, eq, inArray } from 'drizzle-orm'
import type { LoomiDb } from '@/db'
import {
  creators,
  orders,
  products,
  type Creator,
  type Currency,
  type DeliveryMethod,
  type OrderStatus,
  type PaymentRail,
} from '@/db/schema'
import { DELIVERY_FEES, getCurrencyForRail } from '@/lib/business-rules'
import { formatBrandName } from '@/lib/lookbook-helpers'
import { normalizeCreatorLoginPhone } from '@/server/auth'
import { resolveRenderableIssuePhotoUrl } from '@/server/providers/storage'

export { ensureSeededRuntimeDb } from './lookbook.server'

export interface OrderTrackingCreatorDto {
  id: string
  handle: string
  displayName: string
  avatarUrl: string | null
}

export interface OrderTrackingProductDto {
  id: string
  slug: string
  title: string
  imageUrl: string | null
  allowStylistTagging: boolean
  brandId: string
}

export interface OrderTrackingOrderDto {
  id: string
  refCode: string
  trackingToken: string
  status: OrderStatus
  rail: PaymentRail
  currency: Currency
  deliveryMethod: DeliveryMethod
  deliveryLabel: string
  deliveryEta: string
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  selectedSize: string | null
  buyerLocation: string
  maskedBuyerPhone: string
  disputeReason: string | null
  disputePhotoUrl: string | null
  deliveredAt: string | null
  createdAt: string
}

export interface OrderTrackingData {
  order: OrderTrackingOrderDto
  product: OrderTrackingProductDto | null
  brand: OrderTrackingCreatorDto | null
  stylist: OrderTrackingCreatorDto | null
}

export interface BuyerTrackedOrderSummary {
  id: string
  refCode: string
  trackingToken: string
  trackingUrl: string
  status: OrderStatus
  rail: PaymentRail
  currency: Currency
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  deliveryMethod: DeliveryMethod
  deliveryLabel: string
  selectedSize: string | null
  buyerLocation: string
  productTitle: string
  productSlug: string | null
  productImageUrl: string | null
  createdAt: string
  deliveredAt: string | null
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function toTrackingCreatorDto(row: Creator): OrderTrackingCreatorDto {
  return {
    id: row.id,
    handle: row.handle,
    displayName: formatBrandName(row.handle),
    avatarUrl: row.avatar_url ?? null,
  }
}

export function maskBuyerPhone(rawPhone: string): string {
  const trimmed = rawPhone.trim()
  if (trimmed.length <= 6) {
    return '••••'
  }
  return `${trimmed.slice(0, 4)}•••••${trimmed.slice(-3)}`
}

export function buildBuyerPhoneCandidates(rawPhone: string): {
  normalizedPhone: string
  candidates: string[]
} {
  const normalizedPhone = normalizeCreatorLoginPhone(rawPhone)
  if (/^254[17]\d{8}$/.test(normalizedPhone)) {
    return {
      normalizedPhone,
      candidates: [normalizedPhone, `+${normalizedPhone}`],
    }
  }
  if (normalizedPhone.startsWith('+')) {
    return {
      normalizedPhone,
      candidates: [normalizedPhone, normalizedPhone.slice(1)],
    }
  }
  return {
    normalizedPhone,
    candidates: [normalizedPhone],
  }
}

export async function queryOrderTrackingByToken(
  database: LoomiDb,
  rawToken: string,
): Promise<OrderTrackingData | null> {
  const token = rawToken.trim()
  if (!token) {
    return null
  }

  const [row] = await database
    .select({
      order: orders,
      product: products,
    })
    .from(orders)
    .leftJoin(products, eq(orders.product_id, products.id))
    .where(eq(orders.tracking_token, token))
    .limit(1)

  if (!row) {
    return null
  }

  const creatorIds = Array.from(
    new Set(
      [row.product?.brand_id, row.order.stylist_id].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  )

  const creatorMap = new Map<string, OrderTrackingCreatorDto>()
  if (creatorIds.length > 0) {
    const creatorRows = await database
      .select()
      .from(creators)
      .where(inArray(creators.id, creatorIds))

    for (const c of creatorRows) {
      creatorMap.set(c.id, toTrackingCreatorDto(c))
    }
  }

  const deliveryMeta = DELIVERY_FEES[row.order.delivery_method]
  const currency = getCurrencyForRail(row.order.rail)

  const orderDto: OrderTrackingOrderDto = {
    id: row.order.id,
    refCode: row.order.ref_code,
    trackingToken: row.order.tracking_token,
    status: row.order.status,
    rail: row.order.rail,
    currency,
    deliveryMethod: row.order.delivery_method,
    deliveryLabel: deliveryMeta.label,
    deliveryEta: deliveryMeta.eta,
    itemTotal: row.order.item_total,
    deliveryFee: row.order.delivery_fee,
    grandTotal: row.order.item_total + row.order.delivery_fee,
    selectedSize: row.order.selected_size ?? null,
    buyerLocation: row.order.buyer_location,
    maskedBuyerPhone: maskBuyerPhone(row.order.buyer_phone),
    disputeReason: row.order.dispute_reason ?? null,
    disputePhotoUrl: resolveRenderableIssuePhotoUrl(row.order.dispute_photo_url),
    deliveredAt: toIsoString(row.order.delivered_at),
    createdAt: toIsoString(row.order.created_at)!,
  }

  const productDto: OrderTrackingProductDto | null = row.product
    ? {
        id: row.product.id,
        slug: row.product.slug,
        title: row.product.title,
        imageUrl: row.product.image_url ?? null,
        allowStylistTagging: row.product.allow_stylist_tagging,
        brandId: row.product.brand_id,
      }
    : null

  const brand = row.product
    ? (creatorMap.get(row.product.brand_id) ?? null)
    : null
  const stylist = row.order.stylist_id
    ? (creatorMap.get(row.order.stylist_id) ?? null)
    : null

  return {
    order: orderDto,
    product: productDto,
    brand,
    stylist,
  }
}

export async function listOrdersByBuyerPhone(
  database: LoomiDb,
  rawPhone: string,
): Promise<{
  normalizedPhone: string
  orders: BuyerTrackedOrderSummary[]
}> {
  const { normalizedPhone, candidates } = buildBuyerPhoneCandidates(rawPhone)

  const rows = await database
    .select({
      order: orders,
      product: products,
    })
    .from(orders)
    .leftJoin(products, eq(orders.product_id, products.id))
    .where(inArray(orders.buyer_phone, candidates))
    .orderBy(desc(orders.created_at), asc(orders.ref_code))

  const mapped: BuyerTrackedOrderSummary[] = rows.map((row) => ({
    id: row.order.id,
    refCode: row.order.ref_code,
    trackingToken: row.order.tracking_token,
    trackingUrl: `/t/${row.order.tracking_token}`,
    status: row.order.status,
    rail: row.order.rail,
    currency: getCurrencyForRail(row.order.rail),
    itemTotal: row.order.item_total,
    deliveryFee: row.order.delivery_fee,
    grandTotal: row.order.item_total + row.order.delivery_fee,
    deliveryMethod: row.order.delivery_method,
    deliveryLabel: DELIVERY_FEES[row.order.delivery_method].label,
    selectedSize: row.order.selected_size ?? null,
    buyerLocation: row.order.buyer_location,
    productTitle: row.product?.title ?? 'Loomi Order',
    productSlug: row.product?.slug ?? null,
    productImageUrl: row.product?.image_url ?? null,
    createdAt: toIsoString(row.order.created_at)!,
    deliveredAt: toIsoString(row.order.delivered_at),
  }))

  return {
    normalizedPhone,
    orders: mapped,
  }
}
