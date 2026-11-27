import '@tanstack/react-start/server-only'
import { randomBytes } from 'node:crypto'
import type { Currency, PayoutMethod } from '@/db/schema'
import { convertUsdCentsToKes } from '@/lib/business-rules'
import { getEnv } from '@/lib/env'

export interface InitiateCreatorPayoutInput {
  amount: number
  currency: Currency
  payoutMethod: PayoutMethod
  destination: string
  reference: string
}

export interface CreatorPayoutResult {
  payoutId: string
  status: 'SENT'
  dispatchedAmount: number
  dispatchedCurrency: Currency
  mode: 'intasend' | 'mock'
  providerResponse?: unknown
}

const INTASEND_SEND_MONEY_INITIATE_URL =
  'https://api.intasend.com/api/v1/send-money/initiate/'

export async function initiateCreatorPayout(
  input: InitiateCreatorPayoutInput,
): Promise<CreatorPayoutResult> {
  const env = getEnv()

  if (input.payoutMethod === 'usdc' && input.currency !== 'USD') {
    throw new Error('USDC payout method only supports USD withdrawals')
  }

  const shouldConvertUsdToKes =
    input.currency === 'USD' &&
    (input.payoutMethod === 'mpesa' || input.payoutMethod === 'bank')

  const dispatchedAmount = shouldConvertUsdToKes
    ? convertUsdCentsToKes(input.amount, env.LOOMI_FX_KES_PER_USD)
    : input.amount

  const dispatchedCurrency: Currency = shouldConvertUsdToKes
    ? 'KES'
    : input.currency

  if (
    env.providers.intasend &&
    env.INTASEND_SECRET_KEY &&
    input.payoutMethod !== 'usdc'
  ) {
    const transaction: Record<string, unknown> = {
      account: input.destination,
      amount: dispatchedAmount,
      narrative: input.reference,
    }

    if (input.payoutMethod === 'bank') {
      const [bankCode, accountNumber] = input.destination.split(':')
      transaction.bank_code = bankCode
      transaction.account = accountNumber ?? input.destination
    }

    const response = await fetch(INTASEND_SEND_MONEY_INITIATE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.INTASEND_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        currency: dispatchedCurrency,
        provider: input.payoutMethod === 'mpesa' ? 'MPESA-B2C' : 'PESALINK',
        transactions: [transaction],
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
        `IntaSend payout initiation failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      )
    }

    const trackingId =
      typeof parsed === 'object' &&
      parsed !== null &&
      'tracking_id' in parsed &&
      typeof (parsed as { tracking_id?: unknown }).tracking_id === 'string'
        ? (parsed as { tracking_id: string }).tracking_id
        : `is_${randomBytes(6).toString('hex')}`

    return {
      payoutId: trackingId,
      status: 'SENT',
      dispatchedAmount,
      dispatchedCurrency,
      mode: 'intasend',
      providerResponse: parsed,
    }
  }

  return {
    payoutId: `po_mock_${randomBytes(6).toString('hex')}`,
    status: 'SENT',
    dispatchedAmount,
    dispatchedCurrency,
    mode: 'mock',
  }
}
