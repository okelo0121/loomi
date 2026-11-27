import { useEffect, useState } from 'react'
import {
  UilCheckCircle,
  UilCreditCard,
  UilExternalLinkAlt,
  UilMobileAndroid,
  UilShieldCheck,
  UilSpinnerAlt,
  UilSync,
} from '@/components/Icons'
import type { Currency, OrderStatus, PaymentRail } from '@/db/schema'
import { formatMoney } from '@/lib/lookbook-helpers'

export interface StkStatusPollerProps {
  orderRef: string
  trackingToken: string
  initialStatus: OrderStatus
  rail: PaymentRail
  grandTotal: number
  currency: Currency
  payeeName?: string
  checkoutUrl?: string
  provider?: 'paystack' | 'intasend' | 'mock'
  canSimulate?: boolean
  message?: string
  onReset?: () => void
}

interface OrderStatusApiResponse {
  ok: boolean
  orderRef: string
  status: OrderStatus
  trackingToken: string
  rail: PaymentRail
  itemTotal: number
  deliveryFee: number
  grandTotal: number
  currency: Currency
  payeeName: string
  canSimulate?: boolean
  error?: string
}

const PAID_OR_LATER_STATUSES = new Set<OrderStatus>([
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
  'DISPUTED',
  'RELEASED',
  'RETURNED_TO_SELLER',
  'REFUNDED',
])

export function StkStatusPoller({
  orderRef,
  trackingToken: initialTrackingToken,
  initialStatus,
  rail,
  grandTotal,
  currency,
  payeeName = 'LOOMI ESCROW',
  checkoutUrl,
  provider,
  canSimulate: initialCanSimulate = false,
  message,
  onReset,
}: StkStatusPollerProps) {
  const [status, setStatus] = useState<OrderStatus>(initialStatus)
  const [trackingToken, setTrackingToken] =
    useState<string>(initialTrackingToken)
  const [canSimulate, setCanSimulate] = useState<boolean>(initialCanSimulate)
  const [pollError, setPollError] = useState<string | null>(null)
  const [isSimulating, setIsSimulating] = useState<boolean>(false)
  const [isVerifying, setIsVerifying] = useState<boolean>(false)

  useEffect(() => {
    setStatus(initialStatus)
    setTrackingToken(initialTrackingToken)
    setCanSimulate(initialCanSimulate)
    setPollError(null)
  }, [orderRef, initialStatus, initialTrackingToken, initialCanSimulate])

  useEffect(() => {
    if (status !== 'PENDING_PAY') {
      return
    }

    let cancelled = false

    const pollOnce = async () => {
      try {
        const res = await fetch(
          `/api/orders/status?ref=${encodeURIComponent(orderRef)}`,
          { cache: 'no-store' },
        )
        if (!res.ok) {
          return
        }
        const data = (await res.json()) as OrderStatusApiResponse
        if (cancelled || !data.ok) return

        setStatus(data.status)
        if (data.trackingToken) {
          setTrackingToken(data.trackingToken)
        }
        if (typeof data.canSimulate === 'boolean') {
          setCanSimulate(data.canSimulate)
        }
        setPollError(null)
      } catch {
        if (!cancelled) {
          setPollError('Checking payment status…')
        }
      }
    }

    const timer = window.setInterval(() => {
      void pollOnce()
    }, 2000)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [orderRef, status])

  const handleSimulateSuccess = async () => {
    setPollError(null)
    setIsSimulating(true)
    try {
      const res = await fetch('/api/dev/simulate-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderRef, state: 'COMPLETE' }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        status?: OrderStatus
        trackingToken?: string
        error?: string
      }

      if (!res.ok || !data.ok) {
        setPollError(data.error ?? 'Unable to simulate payment.')
        return
      }

      if (data.status) {
        setStatus(data.status)
      } else {
        setStatus('PAID_IN_ESCROW')
      }
      if (data.trackingToken) {
        setTrackingToken(data.trackingToken)
      }
    } catch {
      setPollError('Network error while simulating payment.')
    } finally {
      setIsSimulating(false)
    }
  }

  const handleVerifyPaystack = async () => {
    setPollError(null)
    setIsVerifying(true)
    try {
      const res = await fetch('/api/payments/paystack/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: orderRef }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        verified?: boolean
        status?: OrderStatus
        trackingToken?: string
        error?: string
      }
      if (!res.ok || !data.ok) {
        setPollError(data.error ?? 'Could not verify payment yet.')
        return
      }
      if (data.verified && data.status) {
        setStatus(data.status)
        if (data.trackingToken) {
          setTrackingToken(data.trackingToken)
        }
      } else {
        setPollError('Payment still pending — approve the prompt on your phone and retry.')
      }
    } catch {
      setPollError('Network error while checking payment status.')
    } finally {
      setIsVerifying(false)
    }
  }

  const isPaid = PAID_OR_LATER_STATUSES.has(status)

  return (
    <div
      data-testid="stk-status-poller"
      className="flex min-h-full flex-col justify-between gap-4 pt-3 text-[#1C1528]"
    >
      <div className="space-y-4">
        <div className="rounded-[24px] border border-[#EAE7F2] bg-[#F7F6FA] p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#645E72]">
                Order {orderRef}
              </p>
              <h3 className="mt-1 font-display text-lg font-extrabold leading-[1.2] tracking-[-0.02em] text-[#1C1528]">
                {status === 'SETTLED_INSTANT'
                  ? 'Payment Confirmed & Settled Directly'
                  : isPaid
                    ? 'Payment Confirmed in Loomi Escrow'
                    : rail === 'mpesa_kes'
                      ? `Check your M-Pesa phone — Payee: ${payeeName}`
                      : `Complete Card Payment — Payee: ${payeeName}`}
              </h3>
            </div>
            <span
              data-testid="stk-order-status"
              className={`shrink-0 rounded-full border px-2.5 py-1 font-mono text-[10.5px] font-semibold ${
                isPaid
                  ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#059669]'
                  : 'border-[#DFD8F7] bg-[#EEEBFA] text-[#6D4AFF]'
              }`}
            >
              {status}
            </span>
          </div>

          <div className="mt-3.5 flex items-center justify-between border-t border-[#EAE7F2] pt-3 text-xs text-[#645E72]">
            <span>Order Amount</span>
            <span className="font-mono text-sm font-semibold text-[#1C1528]">
              {formatMoney(grandTotal, currency)}
            </span>
          </div>

          {!isPaid && (
            <div className="mt-3 flex items-center gap-2.5 rounded-2xl border border-[#EAE7F2] bg-white px-3.5 py-3 text-xs text-[#1C1528]">
              {rail === 'mpesa_kes' ? (
                <UilMobileAndroid className="h-4 w-4 shrink-0 text-[#6D4AFF]" />
              ) : (
                <UilCreditCard className="h-4 w-4 shrink-0 text-[#6D4AFF]" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-[#1C1528]">
                  {message ||
                    (rail === 'mpesa_kes'
                      ? `Check your M-Pesa phone — Payee: ${payeeName}`
                      : `Payee: ${payeeName}`)}
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#645E72]">
                  <UilSpinnerAlt className="h-3.5 w-3.5 animate-spin text-[#6D4AFF]" />
                  <span>
                    Waiting for payment confirmation (polling every 2s)…
                  </span>
                </p>
              </div>
            </div>
          )}

          {!isPaid && checkoutUrl && (
            <a
              href={checkoutUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-[#DFD8F7] bg-white px-4 py-2.5 text-xs font-semibold text-[#1C1528] transition hover:bg-[#EEEBFA]"
            >
              <span>
                {provider === 'paystack'
                  ? 'Open Paystack Card Checkout'
                  : 'Open Card Checkout'}
              </span>
              <UilExternalLinkAlt className="h-3.5 w-3.5 text-[#6D4AFF]" />
            </a>
          )}

          {!isPaid && provider === 'paystack' && (
            <button
              type="button"
              onClick={handleVerifyPaystack}
              disabled={isVerifying}
              data-testid="verify-paystack-btn"
              className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-4 py-2.5 text-xs font-semibold text-[#059669] transition hover:bg-[#D7F0E4] disabled:opacity-50"
            >
              {isVerifying ? (
                <UilSpinnerAlt className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UilCheckCircle className="h-3.5 w-3.5" />
              )}
              <span>
                {isVerifying
                  ? 'Checking Paystack...'
                  : "I've Paid — Check Status"}
              </span>
            </button>
          )}

          {isPaid && (
            <div
              data-testid="stk-payment-confirmed"
              className="mt-3 space-y-1.5 rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] px-3.5 py-3 text-xs text-[#065F46]"
            >
              <div className="flex items-center gap-2 font-semibold text-[#059669]">
                <UilCheckCircle className="h-4 w-4 shrink-0" />
                <span>Direct settlement confirmed ({payeeName})</span>
              </div>
              <p className="text-[#065F46]/90">
                We&apos;ve sent your tracking link via SMS. Your order has been
                confirmed and synced directly with the merchant for dispatch.
              </p>
            </div>
          )}
        </div>

        {pollError && (
          <p className="text-center text-xs text-[#645E72]">{pollError}</p>
        )}

        {!isPaid && canSimulate && (
          <div className="rounded-2xl border border-dashed border-[#C7BCEE] bg-[#EEEBFA]/55 p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#575068]">
              <UilShieldCheck className="h-3.5 w-3.5 text-[#059669]" />
              <span>Local Simulator Active</span>
            </p>
            <button
              type="button"
              onClick={handleSimulateSuccess}
              disabled={isSimulating}
              data-testid="simulate-payment-btn"
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#059669] px-4 py-2.5 text-xs font-semibold text-white shadow-[0_6px_18px_rgba(5,150,105,0.28)] transition hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSimulating ? (
                <UilSpinnerAlt className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UilShieldCheck className="h-3.5 w-3.5" />
              )}
              <span>
                {isSimulating
                  ? 'Confirming Simulated Payment...'
                  : 'Simulate Payment Success'}
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-[#EAE7F2] pt-3.5">
        {isPaid && (
          <a
            href={`/t/${trackingToken}`}
            data-testid="track-order-link"
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-3.5 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE]"
          >
            <span>Track Order</span>
            <UilExternalLinkAlt className="h-4 w-4" />
          </a>
        )}

        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="flex w-full items-center justify-center gap-1.5 rounded-full border border-[#E6E2F0] bg-white px-4 py-2.5 text-xs font-semibold text-[#645E72] transition hover:bg-[#F7F6FA] hover:text-[#1C1528]"
          >
            <UilSync className="h-3.5 w-3.5" />
            <span>
              {isPaid ? 'Buy Another Piece' : 'Change Payment Details'}
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
