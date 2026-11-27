import { expect, type APIRequestContext, type Page } from '@playwright/test'

export const VALID_1X1_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

export interface OtpSendResponse {
  ok: boolean
  phone: string
  mode: string
  expiresInSec: number
  devOtp?: string
  error?: string
}

export interface OtpVerifyResponse {
  ok: boolean
  creator: {
    id: string
    handle: string
    phone: string | null
    role: string
  }
  isHandleClaimed: boolean
  error?: string
}

export interface SmsOutboxResponse {
  ok: boolean
  entries: Array<{
    to: string
    message: string
    sentAt: string
  }>
}

export interface WalletBucket {
  pendingEscrow: number
  availableGross: number
  totalWithdrawn: number
  availableBalance: number
}

export interface StudioWalletResponse {
  ok: boolean
  creator: {
    id: string
    handle: string
  }
  balances: {
    KES: WalletBucket
    USD: WalletBucket
  }
}

export interface CreateProductResponse {
  ok: boolean
  product: {
    id: string
    slug: string
    title: string
    price_kes: number
    price_usd: number
    stylist_commission_pct: number
    stock_count: number
  }
}

export interface CheckoutApiResponse {
  ok: boolean
  orderRef: string
  trackingToken: string
  status: string
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  currency: 'KES' | 'USD'
}

export interface DeliveredOrderResult {
  orderRef: string
  trackingToken: string
  itemTotal: number
  deliveryFee: number
  grandTotal: number
}

export function generateUniqueKenyanPhone(): string {
  const randomSevenDigits = Math.floor(1_000_000 + Math.random() * 8_999_999)
  return `078${randomSevenDigits}`
}

export function formatKes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString('en-US')}`
}

export async function gotoAndWaitForHydration(
  page: Page,
  url: string,
): Promise<void> {
  await page.goto(url)
  await expect(page.locator('body')).toHaveAttribute('data-hydrated', 'true', {
    timeout: 20_000,
  })
  await page.waitForFunction(
    () => {
      const target =
        document.querySelector('main button, main input, main form, button') ??
        document.body
      if (!target) return false
      return Object.keys(target).some(
        (k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$'),
      )
    },
    undefined,
    { timeout: 10_000 },
  )
}

export async function readOtpFromOutbox(
  request: APIRequestContext,
  phone: string,
): Promise<string> {
  const res = await request.get(
    `/api/dev/sms-outbox?to=${encodeURIComponent(phone)}`,
  )
  expect(res.ok()).toBeTruthy()
  const data = (await res.json()) as SmsOutboxResponse
  const reversed = [...data.entries].reverse()
  const latest =
    reversed.find((entry) => /verification code/i.test(entry.message)) ??
    reversed.find((entry) => /\b\d{6}\b/.test(entry.message)) ??
    data.entries[data.entries.length - 1]
  if (!latest) {
    throw new Error(`No SMS outbox entry found for phone ${phone}`)
  }
  const match = latest.message.match(/\b(\d{6})\b/)
  if (!match?.[1]) {
    throw new Error(
      `Could not extract 6-digit OTP from SMS message: ${latest.message}`,
    )
  }
  return match[1]
}

export async function signInCreatorViaApi(
  request: APIRequestContext,
  phone: string,
): Promise<OtpVerifyResponse['creator']> {
  const sendRes = await request.post('/api/auth/otp', {
    data: { action: 'send', phone },
  })
  expect(sendRes.ok()).toBeTruthy()
  const sendData = (await sendRes.json()) as OtpSendResponse
  expect(sendData.ok).toBe(true)

  const code =
    sendData.devOtp ?? (await readOtpFromOutbox(request, sendData.phone))

  const verifyRes = await request.post('/api/auth/otp', {
    data: { action: 'verify', phone, code },
  })
  expect(verifyRes.ok()).toBeTruthy()
  const verifyData = (await verifyRes.json()) as OtpVerifyResponse
  expect(verifyData.ok).toBe(true)
  return verifyData.creator
}

export async function getCreatorWalletViaApi(
  request: APIRequestContext,
): Promise<StudioWalletResponse> {
  const res = await request.get('/api/studio/wallet')
  expect(res.ok()).toBeTruthy()
  const data = (await res.json()) as StudioWalletResponse
  expect(data.ok).toBe(true)
  return data
}

export async function createDeliveredOrderViaApi(
  request: APIRequestContext,
  params: {
    productId: string
    stylistId: string
    buyerPhone: string
    idempotencyKey: string
  },
): Promise<DeliveredOrderResult> {
  const checkoutRes = await request.post('/api/checkout', {
    data: {
      productId: params.productId,
      selectedSize: 'M',
      deliveryMethod: 'pickup_mtaani',
      rail: 'mpesa_kes',
      buyerPhone: params.buyerPhone,
      buyerLocation: 'Pickup Mtaani - Westlands Sarit',
      idempotencyKey: params.idempotencyKey,
      stylistId: params.stylistId,
    },
  })
  expect(checkoutRes.status()).toBe(201)
  const checkoutData = (await checkoutRes.json()) as CheckoutApiResponse
  expect(checkoutData.ok).toBe(true)
  expect(checkoutData.status).toBe('PENDING_PAY')

  const payRes = await request.post('/api/dev/simulate-payment', {
    data: {
      orderRef: checkoutData.orderRef,
      state: 'COMPLETE',
    },
  })
  expect(payRes.ok()).toBeTruthy()
  const payData = (await payRes.json()) as { ok: boolean; status: string }
  expect(payData.ok).toBe(true)
  expect(payData.status).toBe('PAID_IN_ESCROW')

  const courierSecret =
    process.env.COURIER_WEBHOOK_SECRET ?? 'dev-courier-secret'
  const deliverRes = await request.post('/api/webhooks/courier', {
    headers: {
      'x-courier-secret': courierSecret,
    },
    data: {
      event: 'DELIVERED',
      orderRef: checkoutData.orderRef,
    },
  })
  expect(deliverRes.ok()).toBeTruthy()
  const deliverData = (await deliverRes.json()) as {
    ok: boolean
    status: string
  }
  expect(deliverData.ok).toBe(true)
  expect(deliverData.status).toBe('DELIVERED')

  return {
    orderRef: checkoutData.orderRef,
    trackingToken: checkoutData.trackingToken,
    itemTotal: checkoutData.itemTotal,
    deliveryFee: checkoutData.deliveryFee,
    grandTotal: checkoutData.grandTotal,
  }
}
