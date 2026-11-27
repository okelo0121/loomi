import type {
  Currency,
  DeliveryMethod,
  LedgerEntry,
  PaymentRail,
  PayoutMethod,
} from '@/db/schema'

export const PLATFORM_FEE_BPS = 1000 // 10.00%
export const DEFAULT_STYLIST_COMMISSION_PCT = 10
export const MIN_STYLIST_COMMISSION_PCT = 0
export const MAX_STYLIST_COMMISSION_PCT = 30
export const DEFAULT_FX_KES_PER_USD = 130
export const WITHDRAWAL_MIN_KES = 500
export const WITHDRAWAL_MIN_USD_CENTS = 1000
export const WITHDRAWAL_FEE = 0

export interface DeliveryFeeCatalogEntry {
  mpesa_kes: number
  card_usd: number
  label: string
  eta: string
}

export const DELIVERY_FEES: Record<DeliveryMethod, DeliveryFeeCatalogEntry> = {
  pickup_mtaani: {
    mpesa_kes: 200,
    card_usd: 200,
    label: 'Pickup Mtaani Locker',
    eta: '1-2 business days',
  },
  same_day_rider: {
    mpesa_kes: 450,
    card_usd: 400,
    label: 'Same-Day Rider',
    eta: 'Same-day Nairobi metro',
  },
  dhl_diaspora: {
    mpesa_kes: 4500,
    card_usd: 3500,
    label: 'DHL Diaspora',
    eta: '3-5 business days',
  },
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, received: ${value}`)
  }
}

function assertPositiveNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, received: ${value}`)
  }
}

export function assertValidRail(rail: unknown): asserts rail is PaymentRail {
  if (rail !== 'mpesa_kes' && rail !== 'card_usd') {
    throw new Error(`Unsupported payment rail: ${String(rail)}`)
  }
}

export function assertValidCurrency(currency: unknown): asserts currency is Currency {
  if (currency !== 'KES' && currency !== 'USD') {
    throw new Error(`Unsupported currency: ${String(currency)}`)
  }
}

export function assertValidPayoutMethod(
  method: unknown,
): asserts method is PayoutMethod {
  if (method !== 'mpesa' && method !== 'bank' && method !== 'usdc') {
    throw new Error(`Unsupported payout method: ${String(method)}`)
  }
}

export interface CalculateOrderSplitsInput {
  itemTotal: number
  stylistCommissionPct: number
  brandId: string
  stylistId?: string | null
  allowStylistTagging: boolean
}

export interface OrderSplitsResult {
  brandSplit: number
  stylistSplit: number
  platformFee: number
  hasEligibleStylist: boolean
}

export function calculateOrderSplits(
  params: CalculateOrderSplitsInput,
): OrderSplitsResult {
  assertNonNegativeInteger(params.itemTotal, 'itemTotal')

  if (
    !Number.isInteger(params.stylistCommissionPct) ||
    params.stylistCommissionPct < MIN_STYLIST_COMMISSION_PCT ||
    params.stylistCommissionPct > MAX_STYLIST_COMMISSION_PCT
  ) {
    throw new Error(
      `stylistCommissionPct must be an integer between ${MIN_STYLIST_COMMISSION_PCT} and ${MAX_STYLIST_COMMISSION_PCT}, received: ${params.stylistCommissionPct}`,
    )
  }

  const hasEligibleStylist = Boolean(
    params.stylistId &&
      params.stylistId !== params.brandId &&
      params.allowStylistTagging,
  )

  const platformFee = Math.floor((params.itemTotal * PLATFORM_FEE_BPS) / 10_000)
  const stylistSplit = hasEligibleStylist
    ? Math.floor((params.itemTotal * params.stylistCommissionPct) / 100)
    : 0
  const brandSplit = params.itemTotal - platformFee - stylistSplit

  return {
    brandSplit,
    stylistSplit,
    platformFee,
    hasEligibleStylist,
  }
}

export function getCurrencyForRail(rail: PaymentRail): Currency {
  assertValidRail(rail)
  return rail === 'mpesa_kes' ? 'KES' : 'USD'
}

export function getDeliveryFee(
  deliveryMethod: DeliveryMethod,
  rail: PaymentRail,
): number {
  assertValidRail(rail)
  if (!Object.prototype.hasOwnProperty.call(DELIVERY_FEES, deliveryMethod)) {
    throw new Error(`Unsupported delivery method: ${String(deliveryMethod)}`)
  }
  const entry = DELIVERY_FEES[deliveryMethod]
  return rail === 'mpesa_kes' ? entry.mpesa_kes : entry.card_usd
}

export interface CalculateReturnRefundInput {
  itemTotal: number
  deliveryFee: number
  missedPickup: boolean
}

export interface ReturnRefundResult {
  refundAmount: number
  deduction: number
  grossPaid: number
}

export function calculateReturnRefund(
  params: CalculateReturnRefundInput,
): ReturnRefundResult {
  assertNonNegativeInteger(params.itemTotal, 'itemTotal')
  assertNonNegativeInteger(params.deliveryFee, 'deliveryFee')

  const grossPaid = params.itemTotal + params.deliveryFee
  const deduction = params.missedPickup ? params.deliveryFee : 0
  const refundAmount = params.missedPickup
    ? params.itemTotal
    : params.itemTotal + params.deliveryFee

  return {
    refundAmount,
    deduction,
    grossPaid,
  }
}

export function deriveDefaultUsdCents(
  priceKes: number,
  fxKesPerUsd: number = DEFAULT_FX_KES_PER_USD,
): number {
  assertNonNegativeInteger(priceKes, 'priceKes')
  assertPositiveNumber(fxKesPerUsd, 'fxKesPerUsd')
  return Math.ceil(priceKes / fxKesPerUsd) * 100
}

export function convertUsdCentsToKes(
  usdCents: number,
  fxKesPerUsd: number = DEFAULT_FX_KES_PER_USD,
): number {
  assertNonNegativeInteger(usdCents, 'usdCents')
  assertPositiveNumber(fxKesPerUsd, 'fxKesPerUsd')
  return Math.floor((usdCents * fxKesPerUsd) / 100)
}

export function normalizeKenyanMsisdn(phone: string): string {
  const cleaned = phone.trim().replace(/[\s\-()]/g, '')
  if (!cleaned) {
    throw new Error('Phone number is required for M-Pesa')
  }

  let normalized = cleaned
  if (normalized.startsWith('+')) {
    if (!normalized.startsWith('+254')) {
      throw new Error(
        `Invalid Kenyan M-Pesa phone number "${phone}". Expected 07XXXXXXXX, 01XXXXXXXX, +2547XXXXXXXX, or 2547XXXXXXXX.`,
      )
    }
    normalized = normalized.slice(1)
  }

  if (/^0[17]\d{8}$/.test(normalized)) {
    normalized = `254${normalized.slice(1)}`
  } else if (/^[17]\d{8}$/.test(normalized)) {
    normalized = `254${normalized}`
  }

  if (!/^254[17]\d{8}$/.test(normalized)) {
    throw new Error(
      `Invalid Kenyan M-Pesa phone number "${phone}". Expected 07XXXXXXXX, 01XXXXXXXX, +2547XXXXXXXX, or 2547XXXXXXXX.`,
    )
  }

  return normalized
}

export function normalizeE164Phone(phone: string): string {
  const cleaned = phone.trim().replace(/[\s\-()]/g, '')
  if (!cleaned) {
    throw new Error('Phone number is required')
  }

  const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned
  if (!/^[1-9]\d{7,14}$/.test(digits)) {
    throw new Error(
      `Invalid E.164 phone number "${phone}". Expected 8-15 digits with country code.`,
    )
  }

  return `+${digits}`
}

export function normalizePhoneForRail(phone: string, rail: PaymentRail): string {
  assertValidRail(rail)
  return rail === 'mpesa_kes'
    ? normalizeKenyanMsisdn(phone)
    : normalizeE164Phone(phone)
}

export function validatePayoutDestination(
  method: PayoutMethod,
  destination: string,
): string {
  assertValidPayoutMethod(method)
  const trimmed = destination.trim()
  if (!trimmed) {
    throw new Error(`Payout destination is required for method "${method}"`)
  }

  if (method === 'mpesa') {
    return normalizeKenyanMsisdn(trimmed)
  }

  if (method === 'bank') {
    const match = /^([A-Za-z0-9_-]{2,20}):(\d{5,24})$/.exec(trimmed)
    if (!match) {
      throw new Error(
        `Invalid bank payout destination "${destination}". Expected "<BANK_CODE>:<ACCOUNT_NUMBER>".`,
      )
    }
    return `${match[1].toUpperCase()}:${match[2]}`
  }

  if (method === 'usdc') {
    const isEvm = /^0x[a-fA-F0-9]{40}$/.test(trimmed)
    const isSolana = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)
    if (!isEvm && !isSolana) {
      throw new Error(
        `Invalid USDC wallet destination "${destination}". Expected a valid EVM (0x...) or Solana base58 address.`,
      )
    }
    return trimmed
  }

  throw new Error(`Unsupported payout method: ${String(method)}`)
}

export interface ValidateWithdrawalRequestInput {
  amount: number
  currency: Currency
  availableBalance: number
  payoutMethod: PayoutMethod
  payoutDestination: string
}

export interface ValidatedWithdrawalResult {
  amount: number
  fee: number
  netAmount: number
  currency: Currency
  payoutMethod: PayoutMethod
  normalizedDestination: string
}

export function getWithdrawalMinimum(currency: Currency): number {
  assertValidCurrency(currency)
  return currency === 'KES' ? WITHDRAWAL_MIN_KES : WITHDRAWAL_MIN_USD_CENTS
}

export function validateWithdrawalRequest(
  input: ValidateWithdrawalRequestInput,
): ValidatedWithdrawalResult {
  assertValidCurrency(input.currency)
  assertValidPayoutMethod(input.payoutMethod)
  assertNonNegativeInteger(input.availableBalance, 'availableBalance')

  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error(`Withdrawal amount must be a positive integer, received: ${input.amount}`)
  }

  if (input.payoutMethod === 'usdc' && input.currency !== 'USD') {
    throw new Error('USDC payout method is restricted to the USD balance bucket')
  }

  const minimum = getWithdrawalMinimum(input.currency)
  if (input.amount < minimum) {
    const unitLabel = input.currency === 'KES' ? `KES ${minimum}` : `$${(minimum / 100).toFixed(2)}`
    throw new Error(
      `Withdrawal amount below minimum threshold (${unitLabel}) for ${input.currency}`,
    )
  }

  if (input.amount > input.availableBalance) {
    throw new Error(
      `Insufficient ${input.currency} available balance: requested ${input.amount}, available ${input.availableBalance}`,
    )
  }

  const normalizedDestination = validatePayoutDestination(
    input.payoutMethod,
    input.payoutDestination,
  )

  return {
    amount: input.amount,
    fee: WITHDRAWAL_FEE,
    netAmount: input.amount - WITHDRAWAL_FEE,
    currency: input.currency,
    payoutMethod: input.payoutMethod,
    normalizedDestination,
  }
}

export interface CurrencyWalletBalance {
  currency: Currency
  pendingEscrow: number
  availableGross: number
  totalWithdrawn: number
  availableBalance: number
}

export interface CreatorWalletBalances {
  KES: CurrencyWalletBalance
  USD: CurrencyWalletBalance
}

export function computeWalletBalances(
  entries: Pick<
    LedgerEntry,
    'recipient_id' | 'entry_type' | 'amount' | 'currency' | 'status'
  >[],
  creatorId: string,
): CreatorWalletBalances {
  const buckets: CreatorWalletBalances = {
    KES: {
      currency: 'KES',
      pendingEscrow: 0,
      availableGross: 0,
      totalWithdrawn: 0,
      availableBalance: 0,
    },
    USD: {
      currency: 'USD',
      pendingEscrow: 0,
      availableGross: 0,
      totalWithdrawn: 0,
      availableBalance: 0,
    },
  }

  for (const entry of entries) {
    if (entry.recipient_id !== creatorId) continue
    assertValidCurrency(entry.currency)
    const bucket = buckets[entry.currency]

    if (
      entry.entry_type === 'BRAND_SPLIT' ||
      entry.entry_type === 'STYLIST_SPLIT'
    ) {
      if (entry.status === 'PENDING') {
        bucket.pendingEscrow += entry.amount
      } else if (entry.status === 'AVAILABLE') {
        bucket.availableGross += entry.amount
      }
    } else if (entry.entry_type === 'WITHDRAWAL') {
      bucket.totalWithdrawn += entry.amount
    }
  }

  buckets.KES.availableBalance =
    buckets.KES.availableGross - buckets.KES.totalWithdrawn
  buckets.USD.availableBalance =
    buckets.USD.availableGross - buckets.USD.totalWithdrawn

  return buckets
}
