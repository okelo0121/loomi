import '@tanstack/react-start/server-only'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Currency } from '@/db/schema'
import { normalizeKenyanMsisdn } from '@/lib/business-rules'
import { getEnv } from '@/lib/env'

export const PAYSTACK_API_BASE = 'https://api.paystack.co'

export const PAYSTACK_STK_MESSAGE =
  'Check your M-Pesa phone to confirm payment'
export const PAYSTACK_CARD_MESSAGE =
  'Complete your card payment securely via Paystack'

export interface KenyaSettlementBankOption {
  code: string
  label: string
  type: 'mpesa' | 'bank'
  accountPlaceholder: string
}

export const KENYA_PAYSTACK_SETTLEMENT_BANKS: readonly KenyaSettlementBankOption[] =
  [
    {
      code: 'MPESA',
      label: 'M-Pesa Mobile Money (Kenya)',
      type: 'mpesa',
      accountPlaceholder: '0712345678 or 254712345678',
    },
    {
      code: 'MPPAYBILL',
      label: 'M-Pesa Paybill (Business Shortcode)',
      type: 'mpesa',
      accountPlaceholder: 'Paybill / Account number',
    },
    {
      code: 'MPTILL',
      label: 'M-Pesa Buy Goods Till',
      type: 'mpesa',
      accountPlaceholder: 'Till number (e.g. 5432100)',
    },
    {
      code: '001',
      label: 'KCB Bank Kenya',
      type: 'bank',
      accountPlaceholder: 'KCB account number',
    },
    {
      code: '068',
      label: 'Equity Bank Kenya',
      type: 'bank',
      accountPlaceholder: 'Equity account number',
    },
    {
      code: '007',
      label: 'NCBA Bank Kenya',
      type: 'bank',
      accountPlaceholder: 'NCBA account number',
    },
    {
      code: '011',
      label: 'Co-operative Bank of Kenya',
      type: 'bank',
      accountPlaceholder: 'Co-op account number',
    },
    {
      code: '003',
      label: 'Absa Bank Kenya',
      type: 'bank',
      accountPlaceholder: 'Absa account number',
    },
    {
      code: '031',
      label: 'Stanbic Bank Kenya',
      type: 'bank',
      accountPlaceholder: 'Stanbic account number',
    },
    {
      code: '063',
      label: 'Diamond Trust Bank (DTB)',
      type: 'bank',
      accountPlaceholder: 'DTB account number',
    },
  ] as const

export function formatPaystackMpesaPhone(phone: string): string {
  const msisdn = normalizeKenyanMsisdn(phone)
  return `+${msisdn}`
}

export function buildGuestReceiptEmail(
  phone: string,
  explicitEmail?: string | null,
): string {
  const trimmedEmail = explicitEmail?.trim()
  if (trimmedEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    return trimmedEmail.toLowerCase()
  }
  const digits = phone.replace(/\D/g, '')
  const localPart = digits.length > 0 ? digits : 'guest'
  return `${localPart}@guest.loomi.shop`
}

export function toPaystackKesSubunits(amountKes: number): number {
  return Math.round(amountKes * 100)
}

export function signPaystackWebhookPayload(
  rawBody: string,
  secretKey: string | undefined = getEnv().PAYSTACK_SECRET_KEY,
): string {
  if (!secretKey) {
    throw new Error('PAYSTACK_SECRET_KEY is required to sign webhook payload')
  }
  return createHmac('sha512', secretKey).update(rawBody, 'utf8').digest('hex')
}

export function verifyPaystackWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secretKey: string | undefined = getEnv().PAYSTACK_SECRET_KEY,
): boolean {
  if (!signatureHeader || !secretKey) {
    return false
  }
  const candidate = signatureHeader.trim().toLowerCase()
  if (!/^[a-f0-9]{128}$/.test(candidate)) {
    return false
  }
  const expected = createHmac('sha512', secretKey)
    .update(rawBody, 'utf8')
    .digest('hex')
  const candidateBuf = Buffer.from(candidate, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (candidateBuf.length !== expectedBuf.length) {
    return false
  }
  return timingSafeEqual(candidateBuf, expectedBuf)
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export class PaystackApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'PAYSTACK_ERROR') {
    super(message)
    this.name = 'PaystackApiError'
    this.status = status
    this.code = code
  }
}

function extractPaystackMessage(parsed: unknown, fallback: string): string {
  if (typeof parsed === 'object' && parsed !== null) {
    const rec = parsed as Record<string, unknown>
    if (typeof rec.data === 'object' && rec.data !== null) {
      const dataRec = rec.data as Record<string, unknown>
      if (
        typeof dataRec.message === 'string' &&
        dataRec.message.trim().length > 0
      ) {
        return dataRec.message.trim()
      }
    }
    if (typeof rec.message === 'string' && rec.message.trim().length > 0) {
      return rec.message.trim()
    }
  }
  if (typeof parsed === 'string' && parsed.trim().length > 0) {
    return parsed.trim()
  }
  return fallback
}

function extractPaystackCode(parsed: unknown): string {
  if (typeof parsed === 'object' && parsed !== null) {
    const rec = parsed as Record<string, unknown>
    if (typeof rec.code === 'string' && rec.code.trim().length > 0) {
      return rec.code.trim()
    }
  }
  return 'PAYSTACK_ERROR'
}

export interface CreatePaystackSubaccountInput {
  businessName: string
  settlementBank: string
  accountNumber: string
  percentageCharge?: number
  primaryContactEmail?: string | null
  primaryContactPhone?: string | null
  description?: string | null
}

export interface CreatePaystackSubaccountResult {
  mode: 'paystack' | 'mock'
  subaccountCode: string
  businessName: string
  settlementBank: string
  accountNumber: string
  percentageCharge: number
  providerResponse?: unknown
}

export async function createPaystackSubaccount(
  input: CreatePaystackSubaccountInput,
): Promise<CreatePaystackSubaccountResult> {
  const env = getEnv()
  const percentageCharge =
    input.percentageCharge ?? env.LOOMI_PLATFORM_FEE_PERCENT

  if (env.providers.paystack && env.PAYSTACK_SECRET_KEY) {
    const response = await fetch(`${PAYSTACK_API_BASE}/subaccount`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        business_name: input.businessName.trim(),
        settlement_bank: input.settlementBank.trim(),
        account_number: input.accountNumber.trim(),
        percentage_charge: percentageCharge,
        ...(input.primaryContactEmail?.trim()
          ? { primary_contact_email: input.primaryContactEmail.trim() }
          : {}),
        ...(input.primaryContactPhone?.trim()
          ? { primary_contact_phone: input.primaryContactPhone.trim() }
          : {}),
        ...(input.description?.trim()
          ? { description: input.description.trim() }
          : {}),
      }),
    })

    const parsed = await parseJsonSafe(response)
    const record =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null
    const data =
      record && typeof record.data === 'object' && record.data !== null
        ? (record.data as Record<string, unknown>)
        : null

    if (!response.ok || record?.status === false) {
      throw new Error(
        `Paystack subaccount creation failed (${response.status}): ${extractPaystackMessage(parsed, 'Unable to create subaccount')}`,
      )
    }

    const subaccountCode =
      typeof data?.subaccount_code === 'string' &&
      data.subaccount_code.trim().length > 0
        ? data.subaccount_code.trim()
        : null

    if (!subaccountCode) {
      throw new Error(
        'Paystack subaccount API response did not include subaccount_code',
      )
    }

    return {
      mode: 'paystack',
      subaccountCode,
      businessName: input.businessName.trim(),
      settlementBank: input.settlementBank.trim(),
      accountNumber: input.accountNumber.trim(),
      percentageCharge,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    subaccountCode: `ACCT_mock_${randomBytes(6).toString('hex')}`,
    businessName: input.businessName.trim(),
    settlementBank: input.settlementBank.trim(),
    accountNumber: input.accountNumber.trim(),
    percentageCharge,
  }
}

export interface InitiatePaystackMpesaChargeInput {
  amountKes: number
  phone: string
  email?: string | null
  orderRef: string
  trackingToken: string
  productId: string
  subaccountCode?: string | null
}

export interface PaystackMpesaChargeResult {
  mode: 'paystack' | 'mock'
  reference: string
  status: string
  displayText?: string
  message: string
  subaccountCode?: string | null
  providerResponse?: unknown
}

export async function initiatePaystackMpesaCharge(
  input: InitiatePaystackMpesaChargeInput,
): Promise<PaystackMpesaChargeResult> {
  const env = getEnv()
  const formattedPhone = formatPaystackMpesaPhone(input.phone)
  const receiptEmail = buildGuestReceiptEmail(input.phone, input.email)
  const amountSubunits = toPaystackKesSubunits(input.amountKes)
  const subaccount = input.subaccountCode?.trim() || null

  if (env.providers.paystack && env.PAYSTACK_SECRET_KEY) {
    const response = await fetch(`${PAYSTACK_API_BASE}/charge`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: receiptEmail,
        amount: amountSubunits,
        currency: 'KES',
        reference: input.orderRef,
        mobile_money: {
          phone: formattedPhone,
          provider: 'mpesa',
        },
        ...(subaccount
          ? {
              subaccount,
              bearer: 'subaccount',
            }
          : {}),
        metadata: {
          orderRef: input.orderRef,
          trackingToken: input.trackingToken,
          productId: input.productId,
        },
      }),
    })

    const parsed = await parseJsonSafe(response)
    const record =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null
    const data =
      record && typeof record.data === 'object' && record.data !== null
        ? (record.data as Record<string, unknown>)
        : null

    if (!response.ok || record?.status === false) {
      throw new PaystackApiError(
        response.status,
        extractPaystackMessage(parsed, 'Unable to initiate M-Pesa charge'),
        extractPaystackCode(parsed),
      )
    }

    const displayText =
      typeof data?.display_text === 'string' && data.display_text.trim()
        ? data.display_text.trim()
        : undefined
    const status =
      typeof data?.status === 'string' && data.status.trim()
        ? data.status.trim()
        : 'pay_offline'
    const reference =
      typeof data?.reference === 'string' && data.reference.trim()
        ? data.reference.trim()
        : input.orderRef

    return {
      mode: 'paystack',
      reference,
      status,
      displayText,
      message: displayText ?? PAYSTACK_STK_MESSAGE,
      subaccountCode: subaccount,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    reference: input.orderRef,
    status: 'pay_offline',
    displayText: PAYSTACK_STK_MESSAGE,
    message: PAYSTACK_STK_MESSAGE,
    subaccountCode: subaccount,
  }
}

export interface InitiatePaystackCardTransactionInput {
  amountSubunits: number
  currency: Currency
  fallbackAmountKesSubunits?: number
  phone: string
  email?: string | null
  orderRef: string
  trackingToken: string
  productId: string
  callbackUrl: string
  subaccountCode?: string | null
}

export interface PaystackCardTransactionResult {
  mode: 'paystack' | 'mock'
  reference: string
  authorizationUrl: string
  accessCode: string
  message: string
  subaccountCode?: string | null
  providerResponse?: unknown
}

export async function initiatePaystackCardTransaction(
  input: InitiatePaystackCardTransactionInput,
): Promise<PaystackCardTransactionResult> {
  const env = getEnv()
  const receiptEmail = buildGuestReceiptEmail(input.phone, input.email)
  const subaccount = input.subaccountCode?.trim() || null

  if (env.providers.paystack && env.PAYSTACK_SECRET_KEY) {
    const callInitialize = async (
      currencyToCharge: Currency,
      subunitsToCharge: number,
    ) => {
      const response = await fetch(
        `${PAYSTACK_API_BASE}/transaction/initialize`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: receiptEmail,
            amount: Math.round(subunitsToCharge),
            currency: currencyToCharge,
            reference: input.orderRef,
            callback_url: input.callbackUrl,
            channels:
              currencyToCharge === 'KES' ? ['card', 'mobile_money'] : ['card'],
            ...(subaccount
              ? {
                  subaccount,
                  bearer: 'subaccount',
                }
              : {}),
            metadata: {
              orderRef: input.orderRef,
              trackingToken: input.trackingToken,
              productId: input.productId,
            },
          }),
        },
      )
      const parsed = await parseJsonSafe(response)
      return { response, parsed }
    }

    let { response, parsed } = await callInitialize(
      input.currency,
      input.amountSubunits,
    )

    // If merchant's Paystack account only supports KES (USD not enabled), retry card checkout in KES
    if (
      (!response.ok ||
        (typeof parsed === 'object' &&
          parsed !== null &&
          (parsed as Record<string, unknown>).status === false)) &&
      input.currency === 'USD' &&
      input.fallbackAmountKesSubunits &&
      extractPaystackCode(parsed) === 'unsupported_currency'
    ) {
      const retry = await callInitialize('KES', input.fallbackAmountKesSubunits)
      response = retry.response
      parsed = retry.parsed
    }

    const record =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null
    const data =
      record && typeof record.data === 'object' && record.data !== null
        ? (record.data as Record<string, unknown>)
        : null

    if (!response.ok || record?.status === false) {
      throw new PaystackApiError(
        response.status,
        extractPaystackMessage(parsed, 'Unable to initialize Paystack checkout'),
        extractPaystackCode(parsed),
      )
    }

    const authorizationUrl =
      typeof data?.authorization_url === 'string' &&
      data.authorization_url.trim().length > 0
        ? data.authorization_url.trim()
        : input.callbackUrl
    const accessCode =
      typeof data?.access_code === 'string' && data.access_code.trim().length > 0
        ? data.access_code.trim()
        : `ac_${randomBytes(6).toString('hex')}`
    const reference =
      typeof data?.reference === 'string' && data.reference.trim().length > 0
        ? data.reference.trim()
        : input.orderRef

    return {
      mode: 'paystack',
      reference,
      authorizationUrl,
      accessCode,
      message: PAYSTACK_CARD_MESSAGE,
      subaccountCode: subaccount,
      providerResponse: parsed,
    }
  }

  return {
    mode: 'mock',
    reference: input.orderRef,
    authorizationUrl: input.callbackUrl,
    accessCode: `ac_mock_${randomBytes(6).toString('hex')}`,
    message: PAYSTACK_CARD_MESSAGE,
    subaccountCode: subaccount,
  }
}

export interface VerifyPaystackTransactionResult {
  status: string
  reference: string
  transactionId: string | null
  amount: number | null
  currency: string | null
  channel: string | null
  paidAt: string | null
  gatewayResponse: string | null
  raw: unknown
}

export async function verifyPaystackTransaction(
  reference: string,
): Promise<VerifyPaystackTransactionResult> {
  const env = getEnv()
  if (!env.providers.paystack || !env.PAYSTACK_SECRET_KEY) {
    throw new Error('PAYSTACK_SECRET_KEY is not configured')
  }

  const response = await fetch(
    `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
        Accept: 'application/json',
      },
    },
  )

  const parsed = await parseJsonSafe(response)
  const record =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null
  const data =
    record && typeof record.data === 'object' && record.data !== null
      ? (record.data as Record<string, unknown>)
      : null

  if (!response.ok || record?.status === false || !data) {
    throw new Error(
      `Paystack verify failed (${response.status}): ${extractPaystackMessage(parsed, 'Unable to verify transaction')}`,
    )
  }

  return {
    status:
      typeof data.status === 'string'
        ? data.status.trim().toLowerCase()
        : 'unknown',
    reference:
      typeof data.reference === 'string' && data.reference.trim()
        ? data.reference.trim()
        : reference,
    transactionId:
      data.id !== undefined && data.id !== null ? String(data.id) : null,
    amount: typeof data.amount === 'number' ? data.amount : null,
    currency: typeof data.currency === 'string' ? data.currency : null,
    channel: typeof data.channel === 'string' ? data.channel : null,
    paidAt: typeof data.paid_at === 'string' ? data.paid_at : null,
    gatewayResponse:
      typeof data.gateway_response === 'string' ? data.gateway_response : null,
    raw: parsed,
  }
}
