import '@tanstack/react-start/server-only'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Currency, PaymentRail, PayoutMethod } from '@/db/schema'
import { getEnv } from '@/lib/env'
import { initiateCreatorPayout } from '@/server/providers/payouts'

export const STK_PUSH_MESSAGE = 'Check your M-Pesa phone — Payee: LOOMI ESCROW'
export const CARD_CHECKOUT_MESSAGE =
  'Complete USD card checkout — Payee: LOOMI ESCROW'

export function buildCardCheckoutFallbackUrl(params: {
  publicBaseUrl: string
  trackingToken: string
  orderRef: string
  invoiceId?: string | null
  isLiveProvider?: boolean
  isTest?: boolean
}): string {
  const redirectUrl = `${params.publicBaseUrl.replace(/\/+$/, '')}/t/${params.trackingToken}`
  if (
    params.isLiveProvider &&
    params.invoiceId &&
    !params.invoiceId.startsWith('IS-MOCK-')
  ) {
    const host = params.isTest
      ? 'https://sandbox.intasend.com'
      : 'https://payment.intasend.com'
    return `${host}/checkout/${encodeURIComponent(params.invoiceId)}?api_ref=${encodeURIComponent(params.orderRef)}`
  }
  return redirectUrl
}

export function getIntasendBaseUrl(
  isTest: boolean = getEnv().INTASEND_IS_TEST,
): string {
  return isTest
    ? 'https://sandbox.intasend.com/api/v1'
    : 'https://api.intasend.com/api/v1'
}

export interface InitiateStkPushInput {
  amountKes: number
  phone: string
  orderRef: string
}

export interface StkPushResult {
  mode: 'intasend' | 'mock'
  invoiceId: string
  orderRef: string
  payeeName: 'LOOMI ESCROW'
  accountReference: 'LOOMI ESCROW'
  message: string
  providerResponse?: unknown
}

export async function initiateStkPush(
  input: InitiateStkPushInput,
): Promise<StkPushResult> {
  const env = getEnv()

  if (
    env.providers.intasend &&
    env.INTASEND_PUBLISHABLE_KEY &&
    env.INTASEND_SECRET_KEY
  ) {
    const baseUrl = getIntasendBaseUrl(env.INTASEND_IS_TEST)
    const response = await fetch(`${baseUrl}/payment/mpesa-stk-push/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.INTASEND_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        public_key: env.INTASEND_PUBLISHABLE_KEY,
        amount: input.amountKes,
        phone_number: input.phone,
        api_ref: input.orderRef,
        narrative: 'LOOMI ESCROW',
        host: env.PUBLIC_BASE_URL,
      }),
    })

    const rawText = await response.text()
    let parsed: unknown = rawText
    try {
      parsed = JSON.parse(rawText)
    } catch {
      // keep raw text
    }

    if (!response.ok) {
      throw new Error(
        `IntaSend STK Push failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      )
    }

    const invoiceId = extractInvoiceId(parsed) ?? `IS-STK-${randomBytes(6).toString('hex')}`

    return {
      mode: 'intasend',
      invoiceId,
      orderRef: input.orderRef,
      payeeName: 'LOOMI ESCROW',
      accountReference: 'LOOMI ESCROW',
      message: STK_PUSH_MESSAGE,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    invoiceId: `IS-MOCK-STK-${randomBytes(6).toString('hex')}`,
    orderRef: input.orderRef,
    payeeName: 'LOOMI ESCROW',
    accountReference: 'LOOMI ESCROW',
    message: STK_PUSH_MESSAGE,
  }
}

export interface InitiateCardCheckoutInput {
  amountUsdCents: number
  orderRef: string
  redirectUrl: string
  emailOrPhone?: string
}

export interface CardCheckoutResult {
  mode: 'intasend' | 'mock'
  invoiceId: string
  orderRef: string
  checkoutUrl: string
  payeeName: 'LOOMI ESCROW'
  message: string
  providerResponse?: unknown
}

export async function initiateCardCheckout(
  input: InitiateCardCheckoutInput,
): Promise<CardCheckoutResult> {
  const env = getEnv()

  if (
    env.providers.intasend &&
    env.INTASEND_PUBLISHABLE_KEY &&
    env.INTASEND_SECRET_KEY
  ) {
    const baseUrl = getIntasendBaseUrl(env.INTASEND_IS_TEST)
    const response = await fetch(`${baseUrl}/checkout/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.INTASEND_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        public_key: env.INTASEND_PUBLISHABLE_KEY,
        amount: (input.amountUsdCents / 100).toFixed(2),
        currency: 'USD',
        api_ref: input.orderRef,
        redirect_url: input.redirectUrl,
        comment: 'LOOMI ESCROW',
        ...(input.emailOrPhone ? { phone_number: input.emailOrPhone } : {}),
      }),
    })

    const rawText = await response.text()
    let parsed: unknown = rawText
    try {
      parsed = JSON.parse(rawText)
    } catch {
      // keep raw text
    }

    if (!response.ok) {
      throw new Error(
        `IntaSend Card Checkout failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      )
    }

    const invoiceId = extractInvoiceId(parsed) ?? `IS-CARD-${randomBytes(6).toString('hex')}`
    const checkoutUrl =
      extractUrl(parsed) ?? input.redirectUrl

    return {
      mode: 'intasend',
      invoiceId,
      orderRef: input.orderRef,
      checkoutUrl,
      payeeName: 'LOOMI ESCROW',
      message: CARD_CHECKOUT_MESSAGE,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    invoiceId: `IS-MOCK-CARD-${randomBytes(6).toString('hex')}`,
    orderRef: input.orderRef,
    checkoutUrl: input.redirectUrl,
    payeeName: 'LOOMI ESCROW',
    message: CARD_CHECKOUT_MESSAGE,
  }
}

export interface InitiateB2CRefundOrPayoutInput {
  amount: number
  currency: Currency
  destination: string
  reference: string
  method?: PayoutMethod
  rail?: PaymentRail
  invoiceId?: string | null
  reason?: string
}

export interface B2CRefundOrPayoutResult {
  mode: 'intasend' | 'mock'
  refundId: string
  status: 'COMPLETED' | 'SENT'
  amount: number
  currency: Currency
  providerResponse?: unknown
}

export async function initiateB2CRefundOrPayout(
  input: InitiateB2CRefundOrPayoutInput,
): Promise<B2CRefundOrPayoutResult> {
  if (input.method) {
    const payout = await initiateCreatorPayout({
      amount: input.amount,
      currency: input.currency,
      payoutMethod: input.method,
      destination: input.destination,
      reference: input.reference,
    })
    return {
      mode: payout.mode,
      refundId: payout.payoutId,
      status: payout.status,
      amount: payout.dispatchedAmount,
      currency: payout.dispatchedCurrency,
      providerResponse: payout.providerResponse,
    }
  }

  const env = getEnv()
  const isCardRefund =
    input.rail === 'card_usd' || input.currency === 'USD'

  if (
    env.providers.intasend &&
    env.INTASEND_PUBLISHABLE_KEY &&
    env.INTASEND_SECRET_KEY
  ) {
    const baseUrl = getIntasendBaseUrl(env.INTASEND_IS_TEST)

    if (isCardRefund) {
      const response = await fetch(`${baseUrl}/chargebacks/`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.INTASEND_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          invoice: input.invoiceId ?? input.reference,
          amount: (input.amount / 100).toFixed(2),
          reason: input.reason ?? 'Order returned to seller',
          reason_code: 'MERCHANT_REFUND',
          api_ref: input.reference,
        }),
      })

      const rawText = await response.text()
      let parsed: unknown = rawText
      try {
        parsed = JSON.parse(rawText)
      } catch {
        // keep text
      }

      if (!response.ok) {
        throw new Error(
          `IntaSend card refund failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
        )
      }

      return {
        mode: 'intasend',
        refundId:
          extractInvoiceId(parsed) ?? `is_card_rf_${randomBytes(6).toString('hex')}`,
        status: 'COMPLETED',
        amount: input.amount,
        currency: input.currency,
        providerResponse: parsed,
      }
    }

    const response = await fetch(`${baseUrl}/send-money/initiate/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.INTASEND_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        currency: 'KES',
        provider: 'MPESA-B2C',
        transactions: [
          {
            account: input.destination,
            amount: input.amount,
            narrative: `LOOMI REFUND ${input.reference}`,
          },
        ],
      }),
    })

    const rawText = await response.text()
    let parsed: unknown = rawText
    try {
      parsed = JSON.parse(rawText)
    } catch {
      // keep text
    }

    if (!response.ok) {
      throw new Error(
        `IntaSend B2C refund failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      )
    }

    return {
      mode: 'intasend',
      refundId:
        extractInvoiceId(parsed) ?? `is_b2c_rf_${randomBytes(6).toString('hex')}`,
      status: 'COMPLETED',
      amount: input.amount,
      currency: input.currency,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    refundId: `rf_mock_${randomBytes(6).toString('hex')}`,
    status: 'COMPLETED',
    amount: input.amount,
    currency: input.currency,
  }
}

export function verifyWebhookChallenge(payload: unknown): boolean {
  let candidate: unknown = payload
  if (typeof payload === 'object' && payload !== null && 'challenge' in payload) {
    candidate = (payload as { challenge?: unknown }).challenge
  }

  if (typeof candidate !== 'string' || candidate.length === 0) {
    return false
  }

  const expected = getEnv().INTASEND_WEBHOOK_CHALLENGE
  if (!expected || expected.length === 0) {
    return false
  }

  const candidateBuf = Buffer.from(candidate, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (candidateBuf.length !== expectedBuf.length) {
    return false
  }

  return timingSafeEqual(candidateBuf, expectedBuf)
}

function extractInvoiceId(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.invoice === 'object' && record.invoice !== null) {
    const inv = record.invoice as Record<string, unknown>
    if (typeof inv.invoice_id === 'string' && inv.invoice_id.length > 0) {
      return inv.invoice_id
    }
  }
  for (const key of ['invoice_id', 'tracking_id', 'id']) {
    const val = record[key]
    if (typeof val === 'string' && val.length > 0) {
      return val
    }
  }
  return null
}

function extractUrl(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.url === 'string' && record.url.length > 0) {
    return record.url
  }
  return null
}
