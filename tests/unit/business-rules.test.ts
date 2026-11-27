import { describe, expect, it } from 'vitest'
import type {
  Currency,
  DeliveryMethod,
  PaymentRail,
  PayoutMethod,
} from '@/db/schema'
import {
  DEFAULT_FX_KES_PER_USD,
  DELIVERY_FEES,
  PLATFORM_FEE_BPS,
  WITHDRAWAL_FEE,
  WITHDRAWAL_MIN_KES,
  WITHDRAWAL_MIN_USD_CENTS,
  assertValidCurrency,
  assertValidPayoutMethod,
  assertValidRail,
  calculateOrderSplits,
  calculateReturnRefund,
  computeWalletBalances,
  convertUsdCentsToKes,
  deriveDefaultUsdCents,
  getCurrencyForRail,
  getDeliveryFee,
  getWithdrawalMinimum,
  normalizeE164Phone,
  normalizeKenyanMsisdn,
  normalizePhoneForRail,
  validatePayoutDestination,
  validateWithdrawalRequest,
} from '@/lib/business-rules'
import { getEnv } from '@/lib/env'

describe('business-rules: calculateOrderSplits', () => {
  it('computes exact 10% platform fee and stylist split on even totals', () => {
    const res = calculateOrderSplits({
      itemTotal: 3500,
      stylistCommissionPct: 10,
      brandId: 'brand-1',
      stylistId: 'stylist-1',
      allowStylistTagging: true,
    })

    expect(PLATFORM_FEE_BPS).toBe(1000)
    expect(res).toEqual({
      platformFee: 350,
      stylistSplit: 350,
      brandSplit: 2800,
      hasEligibleStylist: true,
    })
    expect(res.brandSplit + res.stylistSplit + res.platformFee).toBe(3500)
  })

  it('guarantees zero rounding drift across odd numbers and all valid percentages 0..30', () => {
    const oddTotals = [0, 1, 7, 99, 101, 1999, 3497, 99999]
    for (const itemTotal of oddTotals) {
      for (let pct = 0; pct <= 30; pct++) {
        const res = calculateOrderSplits({
          itemTotal,
          stylistCommissionPct: pct,
          brandId: 'brand-a',
          stylistId: 'stylist-b',
          allowStylistTagging: true,
        })
        expect(res.brandSplit + res.stylistSplit + res.platformFee).toBe(itemTotal)
        expect(res.brandSplit).toBeGreaterThanOrEqual(0)
        expect(res.stylistSplit).toBeGreaterThanOrEqual(0)
        expect(res.platformFee).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('zeroes stylistSplit when stylistId equals brandId (self-tagged brand)', () => {
    const res = calculateOrderSplits({
      itemTotal: 4500,
      stylistCommissionPct: 15,
      brandId: 'creator-1',
      stylistId: 'creator-1',
      allowStylistTagging: true,
    })

    expect(res).toEqual({
      platformFee: 450,
      stylistSplit: 0,
      brandSplit: 4050,
      hasEligibleStylist: false,
    })
  })

  it('zeroes stylistSplit when allowStylistTagging is false or stylistId is omitted', () => {
    const disabled = calculateOrderSplits({
      itemTotal: 5000,
      stylistCommissionPct: 20,
      brandId: 'brand-1',
      stylistId: 'stylist-2',
      allowStylistTagging: false,
    })
    expect(disabled.stylistSplit).toBe(0)
    expect(disabled.brandSplit).toBe(4500)
    expect(disabled.hasEligibleStylist).toBe(false)

    const direct = calculateOrderSplits({
      itemTotal: 5000,
      stylistCommissionPct: 20,
      brandId: 'brand-1',
      stylistId: null,
      allowStylistTagging: true,
    })
    expect(direct.stylistSplit).toBe(0)
    expect(direct.brandSplit).toBe(4500)
    expect(direct.hasEligibleStylist).toBe(false)
  })

  it('rejects negative, floating-point, or out-of-bounds commission inputs', () => {
    expect(() =>
      calculateOrderSplits({
        itemTotal: -100,
        stylistCommissionPct: 10,
        brandId: 'b',
        stylistId: 's',
        allowStylistTagging: true,
      }),
    ).toThrow()

    expect(() =>
      calculateOrderSplits({
        itemTotal: 100.5,
        stylistCommissionPct: 10,
        brandId: 'b',
        stylistId: 's',
        allowStylistTagging: true,
      }),
    ).toThrow()

    expect(() =>
      calculateOrderSplits({
        itemTotal: 1000,
        stylistCommissionPct: -1,
        brandId: 'b',
        stylistId: 's',
        allowStylistTagging: true,
      }),
    ).toThrow()

    expect(() =>
      calculateOrderSplits({
        itemTotal: 1000,
        stylistCommissionPct: 31,
        brandId: 'b',
        stylistId: 's',
        allowStylistTagging: true,
      }),
    ).toThrow()

    expect(() =>
      calculateOrderSplits({
        itemTotal: 1000,
        stylistCommissionPct: 12.5,
        brandId: 'b',
        stylistId: 's',
        allowStylistTagging: true,
      }),
    ).toThrow()
  })
})

describe('business-rules: delivery fees & return refunds', () => {
  it('returns exact delivery fees for both KES and USD rails', () => {
    expect(DELIVERY_FEES.pickup_mtaani.mpesa_kes).toBe(200)
    expect(DELIVERY_FEES.pickup_mtaani.card_usd).toBe(200)
    expect(DELIVERY_FEES.same_day_rider.mpesa_kes).toBe(450)
    expect(DELIVERY_FEES.same_day_rider.card_usd).toBe(400)
    expect(DELIVERY_FEES.dhl_diaspora.mpesa_kes).toBe(4500)
    expect(DELIVERY_FEES.dhl_diaspora.card_usd).toBe(3500)

    expect(getDeliveryFee('pickup_mtaani', 'mpesa_kes')).toBe(200)
    expect(getDeliveryFee('same_day_rider', 'card_usd')).toBe(400)
    expect(getDeliveryFee('dhl_diaspora', 'mpesa_kes')).toBe(4500)
    expect(getCurrencyForRail('mpesa_kes')).toBe('KES')
    expect(getCurrencyForRail('card_usd')).toBe('USD')
  })

  it('fails closed on invalid payment rail or delivery method instead of falling back to USD/card', () => {
    expect(() => assertValidRail('crypto_btc')).toThrow(/unsupported payment rail/i)
    expect(() => assertValidRail('KES')).toThrow(/unsupported payment rail/i)
    expect(() => getCurrencyForRail('crypto_btc' as PaymentRail)).toThrow(
      /unsupported payment rail/i,
    )
    expect(() =>
      getDeliveryFee('same_day_rider', 'crypto_btc' as PaymentRail),
    ).toThrow(/unsupported payment rail/i)
    expect(() =>
      getDeliveryFee('same_day_rider', 'KES' as PaymentRail),
    ).toThrow(/unsupported payment rail/i)
    expect(() =>
      getDeliveryFee('drone_drop' as DeliveryMethod, 'mpesa_kes'),
    ).toThrow(/unsupported delivery method/i)
    expect(() =>
      getDeliveryFee('toString' as DeliveryMethod, 'mpesa_kes'),
    ).toThrow(/unsupported delivery method/i)
  })

  it('calculates return refund deducting delivery_fee on missedPickup=true and full refund on missedPickup=false', () => {
    expect(
      calculateReturnRefund({
        itemTotal: 4500,
        deliveryFee: 200,
        missedPickup: true,
      }),
    ).toEqual({
      refundAmount: 4500,
      deduction: 200,
      grossPaid: 4700,
    })

    expect(
      calculateReturnRefund({
        itemTotal: 4500,
        deliveryFee: 200,
        missedPickup: false,
      }),
    ).toEqual({
      refundAmount: 4700,
      deduction: 0,
      grossPaid: 4700,
    })

    expect(() =>
      calculateReturnRefund({
        itemTotal: -1,
        deliveryFee: 200,
        missedPickup: false,
      }),
    ).toThrow()
  })
})

describe('business-rules: FX conversion & env validation', () => {
  it('converts KES <-> USD cents deterministically at default 130 and custom FX rates', () => {
    expect(DEFAULT_FX_KES_PER_USD).toBe(130)
    expect(deriveDefaultUsdCents(2600)).toBe(2000)
    expect(deriveDefaultUsdCents(3000)).toBe(2400)
    expect(deriveDefaultUsdCents(2600, 100)).toBe(2600)

    expect(convertUsdCentsToKes(2000)).toBe(2600)
    expect(convertUsdCentsToKes(1550)).toBe(2015)
    expect(convertUsdCentsToKes(250, 130)).toBe(325)

    expect(() => deriveDefaultUsdCents(-100)).toThrow()
    expect(() => convertUsdCentsToKes(100, 0)).toThrow()
  })

  it('rejects invalid non-positive or NaN numeric env vars', () => {
    expect(getEnv({}).LOOMI_FX_KES_PER_USD).toBe(130)
    expect(() => getEnv({ LOOMI_FX_KES_PER_USD: '0' })).toThrow()
    expect(() => getEnv({ LOOMI_FX_KES_PER_USD: '-130' })).toThrow()
    expect(() => getEnv({ LOOMI_FX_KES_PER_USD: 'abc' })).toThrow()
    expect(() => getEnv({ ESCROW_RELEASE_DELAY_MS: '0' })).toThrow()
    expect(() => getEnv({ STOCK_RESERVATION_TTL_SEC: '12.5' })).toThrow()
  })
})

describe('business-rules: phone normalization', () => {
  it('normalizes Kenyan MSISDNs for mpesa_kes and rejects non-Kenyan numbers', () => {
    expect(normalizeKenyanMsisdn('0712 345 678')).toBe('254712345678')
    expect(normalizeKenyanMsisdn('0110-222-333')).toBe('254110222333')
    expect(normalizeKenyanMsisdn('+254722111999')).toBe('254722111999')
    expect(normalizeKenyanMsisdn('+254 712-345-678')).toBe('254712345678')
    expect(normalizeKenyanMsisdn('254799888777')).toBe('254799888777')
    expect(normalizePhoneForRail('0712345678', 'mpesa_kes')).toBe('254712345678')

    expect(() => normalizeKenyanMsisdn('+0712345678')).toThrow(/invalid kenyan/i)
    expect(() => normalizeKenyanMsisdn('+712345678')).toThrow(/invalid kenyan/i)
    expect(() => normalizeKenyanMsisdn('+447700900123')).toThrow()
    expect(() => normalizeKenyanMsisdn('0812345678')).toThrow()
    expect(() => normalizeKenyanMsisdn('')).toThrow()
  })

  it('validates and normalizes international E.164 numbers for card_usd and rejects invalid rails', () => {
    expect(normalizeE164Phone('+44 7700 900123')).toBe('+447700900123')
    expect(normalizeE164Phone('14155552671')).toBe('+14155552671')
    expect(normalizePhoneForRail('+1 (415) 555-2671', 'card_usd')).toBe('+14155552671')

    expect(() => normalizeE164Phone('1234')).toThrow()
    expect(() => normalizeE164Phone('+0123456789')).toThrow()
    expect(() =>
      normalizePhoneForRail('+14155552671', 'invalid_rail' as PaymentRail),
    ).toThrow(/unsupported payment rail/i)
  })
})

describe('business-rules: withdrawals & separated wallet balances', () => {
  it('computes KES and USD wallet buckets separately without mixing currencies', () => {
    const balances = computeWalletBalances(
      [
        {
          recipient_id: 'creator-1',
          entry_type: 'BRAND_SPLIT',
          amount: 2800,
          currency: 'KES',
          status: 'PENDING',
        },
        {
          recipient_id: 'creator-1',
          entry_type: 'STYLIST_SPLIT',
          amount: 1500,
          currency: 'KES',
          status: 'AVAILABLE',
        },
        {
          recipient_id: 'creator-1',
          entry_type: 'WITHDRAWAL',
          amount: 500,
          currency: 'KES',
          status: 'PAID_OUT',
        },
        {
          recipient_id: 'creator-1',
          entry_type: 'BRAND_SPLIT',
          amount: 2500,
          currency: 'USD',
          status: 'AVAILABLE',
        },
        {
          recipient_id: 'creator-1',
          entry_type: 'STYLIST_SPLIT',
          amount: 800,
          currency: 'USD',
          status: 'PENDING',
        },
        {
          recipient_id: 'other-creator',
          entry_type: 'BRAND_SPLIT',
          amount: 9999,
          currency: 'KES',
          status: 'AVAILABLE',
        },
      ],
      'creator-1',
    )

    expect(balances.KES).toEqual({
      currency: 'KES',
      pendingEscrow: 2800,
      availableGross: 1500,
      totalWithdrawn: 500,
      availableBalance: 1000,
    })
    expect(balances.USD).toEqual({
      currency: 'USD',
      pendingEscrow: 800,
      availableGross: 2500,
      totalWithdrawn: 0,
      availableBalance: 2500,
    })
  })

  it('enforces withdrawal minimums, available balance, destination formats, and USDC USD-only restriction', () => {
    expect(WITHDRAWAL_MIN_KES).toBe(500)
    expect(WITHDRAWAL_MIN_USD_CENTS).toBe(1000)
    expect(WITHDRAWAL_FEE).toBe(0)

    expect(
      validateWithdrawalRequest({
        amount: 500,
        currency: 'KES',
        availableBalance: 1200,
        payoutMethod: 'mpesa',
        payoutDestination: '0712345678',
      }),
    ).toEqual({
      amount: 500,
      fee: 0,
      netAmount: 500,
      currency: 'KES',
      payoutMethod: 'mpesa',
      normalizedDestination: '254712345678',
    })

    expect(
      validateWithdrawalRequest({
        amount: 1000,
        currency: 'USD',
        availableBalance: 2500,
        payoutMethod: 'usdc',
        payoutDestination: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      }).normalizedDestination,
    ).toBe('0x71C7656EC7ab88b098defB751B7401B5f6d8976F')

    expect(validatePayoutDestination('bank', 'kcb:1104892301')).toBe('KCB:1104892301')
    expect(
      validatePayoutDestination('usdc', '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T'),
    ).toBe('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')

    // Below min
    expect(() =>
      validateWithdrawalRequest({
        amount: 499,
        currency: 'KES',
        availableBalance: 5000,
        payoutMethod: 'mpesa',
        payoutDestination: '254712345678',
      }),
    ).toThrow(/minimum/i)

    expect(() =>
      validateWithdrawalRequest({
        amount: 999,
        currency: 'USD',
        availableBalance: 5000,
        payoutMethod: 'usdc',
        payoutDestination: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      }),
    ).toThrow(/minimum/i)

    // Exceeds available
    expect(() =>
      validateWithdrawalRequest({
        amount: 1500,
        currency: 'KES',
        availableBalance: 1000,
        payoutMethod: 'mpesa',
        payoutDestination: '254712345678',
      }),
    ).toThrow(/insufficient/i)

    // USDC rejected on KES
    expect(() =>
      validateWithdrawalRequest({
        amount: 1000,
        currency: 'KES',
        availableBalance: 2000,
        payoutMethod: 'usdc',
        payoutDestination: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      }),
    ).toThrow(/USD/i)

    // Invalid destinations
    expect(() => validatePayoutDestination('bank', 'INVALID')).toThrow()
    expect(() => validatePayoutDestination('usdc', 'not-a-wallet')).toThrow()

    // Invalid currency & payoutMethod fail closed
    expect(() => assertValidCurrency('EUR')).toThrow(/unsupported currency/i)
    expect(() => assertValidPayoutMethod('paypal')).toThrow(
      /unsupported payout method/i,
    )
    expect(() => getWithdrawalMinimum('EUR' as Currency)).toThrow(
      /unsupported currency/i,
    )
    expect(() =>
      validatePayoutDestination('paypal' as PayoutMethod, ''),
    ).toThrow(/unsupported payout method/i)
    expect(() =>
      validateWithdrawalRequest({
        amount: 1000,
        currency: 'EUR' as Currency,
        availableBalance: 5000,
        payoutMethod: 'bank',
        payoutDestination: 'KCB:12345678',
      }),
    ).toThrow(/unsupported currency/i)
    expect(() =>
      validateWithdrawalRequest({
        amount: 1000,
        currency: 'USD',
        availableBalance: 5000,
        payoutMethod: 'paypal' as PayoutMethod,
        payoutDestination: 'creator@example.com',
      }),
    ).toThrow(/unsupported payout method/i)
    expect(() =>
      computeWalletBalances(
        [
          {
            recipient_id: 'creator-1',
            entry_type: 'BRAND_SPLIT',
            amount: 1000,
            currency: 'EUR' as Currency,
            status: 'AVAILABLE',
          },
        ],
        'creator-1',
      ),
    ).toThrow(/unsupported currency/i)
  })
})
