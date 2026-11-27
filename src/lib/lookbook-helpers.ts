import type {
  CreatorRole,
  Currency,
  DeliveryMethod,
  PaymentRail,
} from '@/db/schema'
import { getCurrencyForRail, getDeliveryFee } from '@/lib/business-rules'

export interface LookbookCreator {
  id: string
  handle: string
  displayName: string
  role: CreatorRole
  pickup_locker_id: string | null
  fit_note: string | null
  avatar_url: string | null
}

export interface LookbookTaggedProduct {
  id: string
  slug: string
  title: string
  price_kes: number
  price_usd: number
  sizes_json: string[]
  stock_count: number
  allow_stylist_tagging: boolean
  stylist_commission_pct: number
  image_url: string | null
  brand_id: string
  brandHandle: string
  brandName: string
  timestamp_sec: number
}

export interface LookbookVideoItem {
  id: string
  creator_id: string
  stream_uid: string
  hls_url: string
  caption: string
  created_at: string
  tags: LookbookTaggedProduct[]
}

export interface LookbookPageData {
  creator: LookbookCreator
  videos: LookbookVideoItem[]
}

export interface BuyPageData {
  product: LookbookTaggedProduct
  brand: LookbookCreator
  stylist: LookbookCreator | null
  videoId: string | null
}

export interface CheckoutSheetItem {
  id: string
  slug: string
  title: string
  price_kes: number
  price_usd: number
  sizes_json: string[]
  stock_count: number
  allow_stylist_tagging: boolean
  stylist_commission_pct: number
  image_url: string | null
  brand_id: string
  brandHandle: string
  brandName: string
  stylistId?: string | null
  stylistHandle?: string | null
  videoId?: string | null
  timestamp_sec?: number
}

export interface GuestCheckoutDraft {
  productId: string
  productSlug: string
  productTitle: string
  brandId: string
  stylistId: string | null
  selectedSize: string
  deliveryMethod: DeliveryMethod
  rail: PaymentRail
  currency: Currency
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  buyerLocation: string
  buyerPhone: string
  normalizedPhone: string
}

export interface CheckoutSummary {
  currency: Currency
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  formattedItemTotal: string
  formattedDeliveryFee: string
  formattedGrandTotal: string
}

export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase()
}

export function formatBrandName(handle: string): string {
  const clean = normalizeHandle(handle)
  if (!clean) return ''
  return clean
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

export function getCreatorInitials(handle: string): string {
  const clean = normalizeHandle(handle)
  if (!clean) return 'LM'
  const parts = clean.split(/[_\-\s]+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase()
  }
  return clean.slice(0, 2).toUpperCase()
}

export interface AttributionLabelResult {
  isStylistAttributed: boolean
  label: string
  brandName: string
  stylistHandle: string | null
}

export function formatAttributionLabel(params: {
  brandHandle: string
  brandName?: string | null
  brandId: string
  stylistHandle?: string | null
  stylistId?: string | null
  allowStylistTagging?: boolean
}): AttributionLabelResult {
  const resolvedBrandName =
    params.brandName && params.brandName.trim().length > 0
      ? params.brandName.trim()
      : formatBrandName(params.brandHandle)

  const cleanStylistHandle = params.stylistHandle
    ? normalizeHandle(params.stylistHandle)
    : ''

  const isStylistAttributed = Boolean(
    cleanStylistHandle &&
      params.stylistId &&
      params.stylistId !== params.brandId &&
      params.allowStylistTagging !== false,
  )

  const label = isStylistAttributed
    ? `Fulfilled by ${resolvedBrandName} · Styled by @${cleanStylistHandle}`
    : `Fulfilled by ${resolvedBrandName}`

  return {
    isStylistAttributed,
    label,
    brandName: resolvedBrandName,
    stylistHandle: isStylistAttributed ? cleanStylistHandle : null,
  }
}

export function formatMoney(amount: number, currency: Currency): string {
  if (currency === 'KES') {
    return `KES ${Math.round(amount).toLocaleString('en-US')}`
  }
  return `$${(amount / 100).toFixed(2)}`
}

export function calculateCheckoutSummary(params: {
  priceKes: number
  priceUsdCents: number
  rail: PaymentRail
  deliveryMethod: DeliveryMethod
}): CheckoutSummary {
  const currency = getCurrencyForRail(params.rail)
  const itemTotal =
    params.rail === 'mpesa_kes' ? params.priceKes : params.priceUsdCents
  const deliveryFee = getDeliveryFee(params.deliveryMethod, params.rail)
  const grandTotal = itemTotal + deliveryFee

  return {
    currency,
    itemTotal,
    deliveryFee,
    grandTotal,
    formattedItemTotal: formatMoney(itemTotal, currency),
    formattedDeliveryFee: formatMoney(deliveryFee, currency),
    formattedGrandTotal: formatMoney(grandTotal, currency),
  }
}
