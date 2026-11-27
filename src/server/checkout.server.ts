import '@tanstack/react-start/server-only'
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import {
  creators,
  DELIVERY_METHODS,
  orders,
  PAYMENT_RAILS,
  products,
  video_tags,
  videos,
  type Currency,
  type DeliveryMethod,
  type OrderStatus,
  type PaymentRail,
} from '@/db/schema'
import {
  getCurrencyForRail,
  getDeliveryFee,
  normalizePhoneForRail,
} from '@/lib/business-rules'
import { getEnv, type LoomiEnv } from '@/lib/env'
import {
  buildCardCheckoutFallbackUrl,
  CARD_CHECKOUT_MESSAGE,
  initiateCardCheckout,
  initiateStkPush,
  STK_PUSH_MESSAGE,
} from '@/server/providers/intasend'
import { finalizePaidOrder } from '@/server/finalize-order.server'
import {
  initiatePaystackCardTransaction,
  initiatePaystackMpesaCharge,
  PAYSTACK_CARD_MESSAGE,
  PAYSTACK_STK_MESSAGE,
  PaystackApiError,
  toPaystackKesSubunits,
} from '@/server/providers/paystack'
import { getLockStore, type LockStore } from '@/server/redis'

export const CheckoutRequestSchema = z.object({
  productId: z.string().uuid('Valid productId is required'),
  selectedSize: z.string().trim().min(1, 'selectedSize is required').max(40),
  deliveryMethod: z.enum(DELIVERY_METHODS),
  rail: z.enum(PAYMENT_RAILS),
  paymentChannel: z.enum(['mpesa', 'card']).optional(),
  buyerPhone: z.string().trim().min(1, 'buyerPhone is required').max(40),
  buyerEmail: z.string().trim().email().max(160).optional().or(z.literal('')),
  buyerLocation: z
    .string()
    .trim()
    .min(2, 'Delivery address or locker is required')
    .max(500),
  idempotencyKey: z
    .string()
    .trim()
    .min(4, 'idempotencyKey must be at least 4 characters')
    .max(128),
  stylistId: z.string().uuid().nullable().optional(),
  videoId: z.string().uuid().nullable().optional(),
})

export type CheckoutRequestInput = z.infer<typeof CheckoutRequestSchema>

export interface CheckoutResponsePayload {
  ok: true
  idempotentReplay: boolean
  orderRef: string
  trackingToken: string
  status: OrderStatus
  rail: PaymentRail
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  currency: Currency
  payeeName: string
  checkoutUrl?: string
  accessCode?: string
  provider?: 'paystack' | 'intasend' | 'mock'
  canSimulate: boolean
  message: string
}

interface CheckoutFingerprint {
  productId: string
  selectedSize: string
  deliveryMethod: DeliveryMethod
  rail: PaymentRail
  buyerPhone: string
  buyerLocation: string
  stylistId: string | null
  videoId: string | null
}

interface CachedCheckoutRecord {
  fingerprint: CheckoutFingerprint
  response: Omit<CheckoutResponsePayload, 'idempotentReplay'>
}

export class CheckoutHttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'CHECKOUT_ERROR') {
    super(message)
    this.name = 'CheckoutHttpError'
    this.status = status
    this.code = code
  }
}

export function isPaymentSimulatorEnabled(env: LoomiEnv = getEnv()): boolean {
  return (
    env.NODE_ENV !== 'production' &&
    !env.providers.intasend &&
    !env.providers.paystack
  )
}

function fingerprintsMatch(
  a: CheckoutFingerprint,
  b: CheckoutFingerprint,
): boolean {
  return (
    a.productId === b.productId &&
    a.selectedSize === b.selectedSize &&
    a.deliveryMethod === b.deliveryMethod &&
    a.rail === b.rail &&
    a.buyerPhone === b.buyerPhone &&
    a.buyerLocation === b.buyerLocation &&
    a.stylistId === b.stylistId &&
    a.videoId === b.videoId
  )
}

function generateOrderRef(): string {
  const num = randomBytes(4).readUInt32BE(0) % 900_000 + 100_000
  const suffix = randomBytes(2).toString('hex').toUpperCase()
  return `LM-${num}${suffix}`
}

function generateTrackingToken(): string {
  return `trk_${randomBytes(12).toString('hex')}`
}

async function resolveEffectiveStylistId(
  database: LoomiDb,
  product: Pick<
    typeof products.$inferSelect,
    'id' | 'brand_id' | 'allow_stylist_tagging'
  >,
  stylistId?: string | null,
  videoId?: string | null,
): Promise<string | null> {
  if (!product.allow_stylist_tagging) {
    return null
  }
  if (stylistId && stylistId !== product.brand_id) {
    const [stylistRow] = await database
      .select({ id: creators.id })
      .from(creators)
      .where(eq(creators.id, stylistId))
      .limit(1)
    if (stylistRow) {
      return stylistRow.id
    }
  } else if (videoId) {
    const [videoRow] = await database
      .select({ creatorId: videos.creator_id })
      .from(videos)
      .innerJoin(video_tags, eq(video_tags.video_id, videos.id))
      .where(
        and(eq(videos.id, videoId), eq(video_tags.product_id, product.id)),
      )
      .limit(1)
    if (videoRow && videoRow.creatorId !== product.brand_id) {
      return videoRow.creatorId
    }
  }
  return null
}

export async function executeCheckout(
  rawInput: unknown,
  opts?: {
    db?: LoomiDb
    lockStore?: LockStore
    nowMs?: number
  },
): Promise<{ status: number; payload: CheckoutResponsePayload }> {
  const parsed = CheckoutRequestSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new CheckoutHttpError(
      400,
      parsed.error.issues[0]?.message ?? 'Invalid checkout request',
      'VALIDATION_ERROR',
    )
  }

  const input = parsed.data
  let normalizedPhone: string
  try {
    normalizedPhone = normalizePhoneForRail(input.buyerPhone, input.rail)
  } catch (err) {
    throw new CheckoutHttpError(
      400,
      err instanceof Error ? err.message : 'Invalid buyer phone number',
      'INVALID_PHONE',
    )
  }

  const fingerprint: CheckoutFingerprint = {
    productId: input.productId,
    selectedSize: input.selectedSize,
    deliveryMethod: input.deliveryMethod,
    rail: input.rail,
    buyerPhone: normalizedPhone,
    buyerLocation: input.buyerLocation.trim(),
    stylistId: input.stylistId ?? null,
    videoId: input.videoId ?? null,
  }

  const database = opts?.db ?? db
  const lockStore = opts?.lockStore ?? getLockStore()
  const env = getEnv()
  const nowMs = opts?.nowMs

  const cached = await lockStore.getIdempotency<CachedCheckoutRecord>(
    'checkout',
    input.idempotencyKey,
    nowMs,
  )
  if (cached) {
    if (!fingerprintsMatch(cached.fingerprint, fingerprint)) {
      throw new CheckoutHttpError(
        409,
        'Idempotency key has already been used with different checkout parameters',
        'IDEMPOTENCY_CONFLICT',
      )
    }
    return {
      status: 200,
      payload: {
        ...cached.response,
        idempotentReplay: true,
        canSimulate: isPaymentSimulatorEnabled(env),
      },
    }
  }

  const inFlightToken = randomUUID()
  const acquiredInFlight = await lockStore.acquireIdempotencyInFlight(
    'checkout',
    input.idempotencyKey,
    inFlightToken,
    30,
    nowMs,
  )
  if (!acquiredInFlight) {
    throw new CheckoutHttpError(
      409,
      'A checkout request with this idempotency key is already in progress',
      'CHECKOUT_IN_FLIGHT',
    )
  }

  try {
    const cachedAfterLock =
      await lockStore.getIdempotency<CachedCheckoutRecord>(
        'checkout',
        input.idempotencyKey,
        nowMs,
      )
    if (cachedAfterLock) {
      if (!fingerprintsMatch(cachedAfterLock.fingerprint, fingerprint)) {
        throw new CheckoutHttpError(
          409,
          'Idempotency key has already been used with different checkout parameters',
          'IDEMPOTENCY_CONFLICT',
        )
      }
      return {
        status: 200,
        payload: {
          ...cachedAfterLock.response,
          idempotentReplay: true,
          canSimulate: isPaymentSimulatorEnabled(env),
        },
      }
    }

    const [existingOrder] = await database
      .select()
      .from(orders)
      .where(eq(orders.idempotency_key, input.idempotencyKey))
      .limit(1)

    if (existingOrder) {
      let effectiveStylistIdForExisting: string | null = null
      if (existingOrder.product_id === fingerprint.productId) {
        const [existingProduct] = await database
          .select()
          .from(products)
          .where(eq(products.id, input.productId))
          .limit(1)
        if (existingProduct) {
          effectiveStylistIdForExisting = await resolveEffectiveStylistId(
            database,
            existingProduct,
            input.stylistId,
            input.videoId,
          )
        }
      }

      const dbFingerprintMatches =
        existingOrder.product_id === fingerprint.productId &&
        existingOrder.selected_size === fingerprint.selectedSize &&
        existingOrder.delivery_method === fingerprint.deliveryMethod &&
        existingOrder.rail === fingerprint.rail &&
        existingOrder.buyer_phone === fingerprint.buyerPhone &&
        existingOrder.buyer_location === fingerprint.buyerLocation &&
        (existingOrder.stylist_id ?? null) === effectiveStylistIdForExisting

      if (!dbFingerprintMatches) {
        throw new CheckoutHttpError(
          409,
          'Idempotency key has already been used with different checkout parameters',
          'IDEMPOTENCY_CONFLICT',
        )
      }

      const isCardRail = existingOrder.rail === 'card_usd'
      const replayCheckoutUrl = isCardRail
        ? buildCardCheckoutFallbackUrl({
            publicBaseUrl: env.PUBLIC_BASE_URL,
            trackingToken: existingOrder.tracking_token,
            orderRef: existingOrder.ref_code,
            invoiceId: existingOrder.intasend_invoice_id,
            isLiveProvider: env.providers.intasend,
            isTest: env.INTASEND_IS_TEST,
          })
        : undefined

      const replayResponse: Omit<CheckoutResponsePayload, 'idempotentReplay'> = {
        ok: true,
        orderRef: existingOrder.ref_code,
        trackingToken: existingOrder.tracking_token,
        status: existingOrder.status,
        rail: existingOrder.rail,
        itemTotal: existingOrder.item_total,
        deliveryFee: existingOrder.delivery_fee,
        grandTotal: existingOrder.item_total + existingOrder.delivery_fee,
        currency: getCurrencyForRail(existingOrder.rail),
        payeeName: 'LOOMI ESCROW',
        ...(replayCheckoutUrl ? { checkoutUrl: replayCheckoutUrl } : {}),
        canSimulate: isPaymentSimulatorEnabled(env),
        message: isCardRail ? CARD_CHECKOUT_MESSAGE : STK_PUSH_MESSAGE,
      }

      await lockStore.setIdempotency(
        'checkout',
        input.idempotencyKey,
        { fingerprint, response: replayResponse },
        env.CHECKOUT_IDEMPOTENCY_TTL_SEC,
        nowMs,
      )

      return {
        status: 200,
        payload: {
          ...replayResponse,
          idempotentReplay: true,
        },
      }
    }

    const [product] = await database
      .select()
      .from(products)
      .where(eq(products.id, input.productId))
      .limit(1)

    if (!product) {
      throw new CheckoutHttpError(404, 'Product not found', 'PRODUCT_NOT_FOUND')
    }

    const availableSizes = Array.isArray(product.sizes_json)
      ? product.sizes_json
      : []
    if (
      availableSizes.length > 0 &&
      !availableSizes.includes(input.selectedSize)
    ) {
      throw new CheckoutHttpError(
        400,
        `Size "${input.selectedSize}" is not available for ${product.title}`,
        'INVALID_SIZE',
      )
    }

    const effectiveStylistId = await resolveEffectiveStylistId(
      database,
      product,
      input.stylistId,
      input.videoId,
    )

    const orderRef = generateOrderRef()
    const trackingToken = generateTrackingToken()

    const reservation = await lockStore.tryReserveStockUnit({
      productId: product.id,
      reservationId: orderRef,
      availablePgStock: product.stock_count,
      ttlSec: env.STOCK_RESERVATION_TTL_SEC,
      nowMs,
    })

    if (!reservation.acquired) {
      throw new CheckoutHttpError(
        409,
        'This piece is currently sold out or reserved by another shopper.',
        'OUT_OF_STOCK',
      )
    }

    const currency = getCurrencyForRail(input.rail)
    const itemTotal =
      input.rail === 'mpesa_kes' ? product.price_kes : product.price_usd
    const deliveryFee = getDeliveryFee(input.deliveryMethod, input.rail)
    const grandTotal = itemTotal + deliveryFee

    let createdOrderId: string | null = null

    try {
      const [inserted] = await database
        .insert(orders)
        .values({
          ref_code: orderRef,
          tracking_token: trackingToken,
          buyer_phone: normalizedPhone,
          buyer_location: fingerprint.buyerLocation,
          rail: input.rail,
          delivery_method: input.deliveryMethod,
          delivery_fee: deliveryFee,
          item_total: itemTotal,
          status: 'PENDING_PAY',
          product_id: product.id,
          stylist_id: effectiveStylistId,
          selected_size: input.selectedSize,
          idempotency_key: input.idempotencyKey,
        })
        .returning()

      createdOrderId = inserted.id

      let invoiceId: string
      let checkoutUrl: string | undefined
      let accessCode: string | undefined
      let message: string
      let payeeName = 'LOOMI ESCROW'
      let provider: 'paystack' | 'intasend' | 'mock' = env.providers.intasend
        ? 'intasend'
        : 'mock'

      if (env.providers.paystack) {
        const [brand] = await database
          .select({
            handle: creators.handle,
            paystackSubaccountCode: creators.paystack_subaccount_code,
            paystackBusinessName: creators.paystack_business_name,
          })
          .from(creators)
          .where(eq(creators.id, product.brand_id))
          .limit(1)

        const subaccountCode = brand?.paystackSubaccountCode ?? null
        payeeName =
          brand?.paystackBusinessName?.trim() ||
          (brand?.handle ? `@${brand.handle} via Paystack` : 'LOOMI PAYSTACK')
        provider = 'paystack'

        const usePaystackCard =
          input.rail === 'card_usd' || input.paymentChannel === 'card'

        if (!usePaystackCard) {
          const stk = await initiatePaystackMpesaCharge({
            amountKes: grandTotal,
            phone: normalizedPhone,
            email: input.buyerEmail || null,
            orderRef,
            trackingToken,
            productId: product.id,
            subaccountCode,
          })
          invoiceId = stk.reference
          message = stk.message || PAYSTACK_STK_MESSAGE
          if (stk.status.toLowerCase() === 'success') {
            await database
              .update(orders)
              .set({ intasend_invoice_id: invoiceId })
              .where(eq(orders.id, inserted.id))
            const finalized = await finalizePaidOrder(inserted.id, {
              database,
              lockStore,
              invoiceId,
              targetStatus: 'SETTLED_INSTANT',
            })
            const settledResponse: Omit<
              CheckoutResponsePayload,
              'idempotentReplay'
            > = {
              ok: true,
              orderRef,
              trackingToken,
              status: finalized.order.status,
              rail: input.rail,
              itemTotal,
              deliveryFee,
              grandTotal,
              currency,
              payeeName,
              provider,
              canSimulate: isPaymentSimulatorEnabled(env),
              message: 'Payment confirmed & settled directly via Paystack',
            }
            await lockStore.setIdempotency<CachedCheckoutRecord>(
              'checkout',
              input.idempotencyKey,
              { fingerprint, response: settledResponse },
              env.CHECKOUT_IDEMPOTENCY_TTL_SEC,
              nowMs,
            )
            return {
              status: 201,
              payload: {
                ...settledResponse,
                idempotentReplay: false,
              },
            }
          }
        } else {
          const callbackUrl = `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/t/${trackingToken}?reference=${encodeURIComponent(orderRef)}`
          const amountSubunits =
            currency === 'KES'
              ? toPaystackKesSubunits(grandTotal)
              : grandTotal
          const fallbackAmountKesSubunits = toPaystackKesSubunits(
            product.price_kes +
              getDeliveryFee(input.deliveryMethod, 'mpesa_kes'),
          )
          const card = await initiatePaystackCardTransaction({
            amountSubunits,
            currency,
            fallbackAmountKesSubunits,
            phone: normalizedPhone,
            email: input.buyerEmail || null,
            orderRef,
            trackingToken,
            productId: product.id,
            callbackUrl,
            subaccountCode,
          })
          invoiceId = card.reference
          checkoutUrl = card.authorizationUrl
          accessCode = card.accessCode
          message = card.message || PAYSTACK_CARD_MESSAGE
        }
      } else if (input.rail === 'mpesa_kes') {
        const stk = await initiateStkPush({
          amountKes: grandTotal,
          phone: normalizedPhone,
          orderRef,
        })
        invoiceId = stk.invoiceId
        message = stk.message
      } else {
        const redirectUrl = `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/t/${trackingToken}`
        const card = await initiateCardCheckout({
          amountUsdCents: grandTotal,
          orderRef,
          redirectUrl,
          emailOrPhone: normalizedPhone,
        })
        invoiceId = card.invoiceId
        checkoutUrl = card.checkoutUrl
        message = card.message
      }

      await database
        .update(orders)
        .set({ intasend_invoice_id: invoiceId })
        .where(eq(orders.id, inserted.id))

      const responseBase: Omit<CheckoutResponsePayload, 'idempotentReplay'> = {
        ok: true,
        orderRef,
        trackingToken,
        status: 'PENDING_PAY',
        rail: input.rail,
        itemTotal,
        deliveryFee,
        grandTotal,
        currency,
        payeeName,
        ...(checkoutUrl ? { checkoutUrl } : {}),
        ...(accessCode ? { accessCode } : {}),
        provider,
        canSimulate: isPaymentSimulatorEnabled(env),
        message,
      }

      await lockStore.setIdempotency<CachedCheckoutRecord>(
        'checkout',
        input.idempotencyKey,
        {
          fingerprint,
          response: responseBase,
        },
        env.CHECKOUT_IDEMPOTENCY_TTL_SEC,
        nowMs,
      )

      return {
        status: 201,
        payload: {
          ...responseBase,
          idempotentReplay: false,
        },
      }
    } catch (err) {
      await lockStore.releaseStockLock(product.id, orderRef).catch(() => {})
      if (createdOrderId) {
        await database
          .delete(orders)
          .where(
            and(
              eq(orders.id, createdOrderId),
              eq(orders.status, 'PENDING_PAY'),
            ),
          )
          .catch(() => {})
      }
      if (err instanceof PaystackApiError && err.status >= 400 && err.status < 500) {
        throw new CheckoutHttpError(400, err.message, err.code)
      }
      throw err
    }
  } finally {
    await lockStore
      .releaseIdempotencyInFlight('checkout', input.idempotencyKey, inFlightToken)
      .catch(() => {})
  }
}
