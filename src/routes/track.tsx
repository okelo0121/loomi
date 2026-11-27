import { createFileRoute, Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { PublicNavbar } from '@/components/PublicNavbar'
import {
  UilArrowRight,
  UilBox,
  UilKeySkeleton,
  UilMapMarker,
  UilMobileAndroid,
  UilSearch,
  UilShieldCheck,
  UilShoppingBag,
  UilSpinnerAlt,
} from '@/components/Icons'
import type { OrderStatus } from '@/db/schema'
import { formatMoney } from '@/lib/lookbook-helpers'
import type { BuyerTrackedOrderSummary } from '@/server/tracking'

type TrackStep = 'phone' | 'otp' | 'results'

function getStatusPillClass(status: OrderStatus): string {
  switch (status) {
    case 'RELEASED':
    case 'PAID_IN_ESCROW':
    case 'SETTLED_INSTANT':
      return 'border-[#C9E7D9] bg-[#E8F5EF] text-[#059669]'
    case 'DELIVERED':
      return 'border-[#1C1528] bg-[#1C1528] text-white'
    case 'DISPUTED':
    case 'RETURNED_TO_SELLER':
      return 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
    case 'REFUNDED':
    default:
      return 'border-[#DFD8F7] bg-[#EEEBFA] text-[#6D4AFF]'
  }
}

export const Route = createFileRoute('/track')({
  head: () => ({
    meta: [{ title: 'Track Your Order — Loomi' }],
  }),
  component: TrackOrderPage,
})

function TrackOrderPage() {
  const [step, setStep] = useState<TrackStep>('phone')
  const [phoneInput, setPhoneInput] = useState('')
  const [normalizedPhone, setNormalizedPhone] = useState('')
  const [devOtp, setDevOtp] = useState<string | null>(null)
  const [otpCode, setOtpCode] = useState('')
  const [orders, setOrders] = useState<BuyerTrackedOrderSummary[]>([])
  const [sendingOtp, setSendingOtp] = useState(false)
  const [verifyingOtp, setVerifyingOtp] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sendOtp = async () => {
    const trimmedPhone = phoneInput.trim()
    if (!trimmedPhone) {
      setError('Please enter your phone number.')
      return
    }

    setSendingOtp(true)
    setError(null)
    try {
      const response = await fetch('/api/track/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send',
          phone: trimmedPhone,
        }),
      })

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean
        phone?: string
        devOtp?: string
        error?: string
      } | null

      if (!response.ok || !json?.ok) {
        setError(
          json?.error ?? 'Could not send verification code. Check your number.',
        )
        return
      }

      setNormalizedPhone(json.phone ?? trimmedPhone)
      setDevOtp(typeof json.devOtp === 'string' ? json.devOtp : null)
      setOtpCode('')
      setStep('otp')
    } catch {
      setError('Network error while sending verification code.')
    } finally {
      setSendingOtp(false)
    }
  }

  const handleSendOtpSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await sendOtp()
  }

  const handleVerifyOtpSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmedCode = otpCode.trim()
    if (trimmedCode.length < 4) {
      setError('Please enter the 6-digit verification code.')
      return
    }

    setVerifyingOtp(true)
    setError(null)
    try {
      const response = await fetch('/api/track/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'verify',
          phone: normalizedPhone || phoneInput.trim(),
          code: trimmedCode,
        }),
      })

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean
        phone?: string
        orders?: BuyerTrackedOrderSummary[]
        error?: string
      } | null

      if (!response.ok || !json?.ok) {
        setError(json?.error ?? 'Invalid or expired OTP code.')
        return
      }

      setNormalizedPhone(json.phone ?? normalizedPhone)
      setOrders(Array.isArray(json.orders) ? json.orders : [])
      setStep('results')
    } catch {
      setError('Network error while verifying code.')
    } finally {
      setVerifyingOtp(false)
    }
  }

  const handleReset = () => {
    setStep('phone')
    setOtpCode('')
    setDevOtp(null)
    setOrders([])
    setError(null)
  }

  return (
    <div className="min-h-screen bg-[#F7F6FA] bg-[radial-gradient(ellipse_at_top,_rgba(109,74,255,0.08),_transparent_60%)] text-[#1C1528]">
      {/* Shared Public Floating White Pill Navbar */}
      <PublicNavbar positioning="sticky" activePath="/track" />

      <main className="mx-auto max-w-xl px-6 py-12 sm:py-16">
        <div className="mb-8 text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF]">
            <UilSearch className="h-3.5 w-3.5" />
            <span>Guest Order Recovery</span>
          </span>
          <h1 className="mt-4 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl">
            Track Your Loomi Order
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[#645E72]">
            Lost your SMS tracking link? Verify your phone number with a 6-digit
            code to recover your order receipts and live parcel tracking.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] px-4 py-3 text-sm font-medium text-[#9F1239]"
          >
            {error}
          </div>
        )}

        {step === 'phone' && (
          <section className="rounded-[32px] border border-[#EAE7F2] bg-white p-7 shadow-sm sm:p-9">
            <div className="mb-6 flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                <UilMobileAndroid className="h-5 w-5" />
              </span>
              <div>
                <h2 className="font-display text-lg font-extrabold tracking-[-0.02em] text-[#1C1528]">
                  Verify your phone number
                </h2>
                <p className="text-xs text-[#645E72]">
                  We&apos;ll send a one-time 6-digit SMS code
                </p>
              </div>
            </div>

            <form onSubmit={handleSendOtpSubmit} className="space-y-5">
              <div>
                <label
                  htmlFor="track-phone-input"
                  className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                >
                  Buyer Phone Number
                </label>
                <input
                  id="track-phone-input"
                  data-testid="track-phone-input"
                  type="tel"
                  required
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="0711 000 111 or +44 7700 900123"
                  className="mt-2 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-3.5 font-mono text-sm text-[#1C1528] placeholder:font-sans placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                />
                <p className="mt-2 text-xs text-[#645E72]">
                  Supports Kenyan M-Pesa numbers (07..., 254...) and
                  international numbers (+44..., +1...).
                </p>
              </div>

              <button
                type="submit"
                data-testid="track-send-otp-btn"
                disabled={sendingOtp}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-3.5 text-sm font-semibold text-white shadow-[0_10px_26px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
              >
                {sendingOtp ? (
                  <>
                    <UilSpinnerAlt className="h-4 w-4 animate-spin" />
                    <span>Sending Code...</span>
                  </>
                ) : (
                  <>
                    <UilSearch className="h-4 w-4" />
                    <span>Send Verification Code</span>
                  </>
                )}
              </button>
            </form>
          </section>
        )}

        {step === 'otp' && (
          <section className="space-y-5 rounded-[32px] border border-[#EAE7F2] bg-white p-7 shadow-sm sm:p-9">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#645E72]">
              <span>
                Code sent to{' '}
                <strong className="font-mono text-[#1C1528]">
                  {normalizedPhone}
                </strong>
              </span>
              <button
                type="button"
                onClick={handleReset}
                className="font-semibold text-[#6D4AFF] underline decoration-[#DFD8F7] underline-offset-4 hover:decoration-[#6D4AFF]"
              >
                Change Phone
              </button>
            </div>

            {devOtp && (
              <div
                data-testid="track-dev-otp-banner"
                className="rounded-2xl border border-[#DFD8F7] bg-[#EEEBFA] px-4 py-3 text-xs text-[#4C3F78]"
              >
                Local SMS Simulator OTP:{' '}
                <strong className="font-mono text-sm tracking-[0.2em] text-[#1C1528]">
                  {devOtp}
                </strong>
              </div>
            )}

            <form onSubmit={handleVerifyOtpSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="track-otp-input"
                  className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                >
                  <UilKeySkeleton className="h-3.5 w-3.5 text-[#6D4AFF]" />
                  <span>6-Digit Verification Code</span>
                </label>
                <input
                  id="track-otp-input"
                  data-testid="track-otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="mt-2 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-3.5 text-center font-mono text-lg tracking-[0.3em] text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  data-testid="track-verify-otp-btn"
                  disabled={verifyingOtp}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-3.5 text-sm font-semibold text-white shadow-[0_10px_26px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
                >
                  {verifyingOtp ? (
                    <>
                      <UilSpinnerAlt className="h-4 w-4 animate-spin" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <span>Verify &amp; Find Orders</span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={sendingOtp || verifyingOtp}
                  onClick={() => void sendOtp()}
                  className="rounded-full border border-[#E6E2F0] bg-white px-4 py-3.5 text-xs font-semibold text-[#1C1528] transition hover:bg-[#F7F6FA] disabled:opacity-45"
                >
                  {sendingOtp ? 'Resending...' : 'Resend Code'}
                </button>
              </div>
            </form>
          </section>
        )}

        {step === 'results' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] px-5 py-3.5 text-xs text-[#065F46]">
              <span className="inline-flex items-center gap-2">
                <UilShieldCheck className="h-4 w-4 text-[#059669]" />
                <span>
                  Verified:{' '}
                  <strong className="font-mono text-[#1C1528]">
                    {normalizedPhone}
                  </strong>{' '}
                  · {orders.length} {orders.length === 1 ? 'order' : 'orders'}{' '}
                  found
                </span>
              </span>
              <button
                type="button"
                onClick={handleReset}
                className="font-semibold text-[#1C1528] underline underline-offset-2 hover:text-[#6D4AFF]"
              >
                Search Another Number
              </button>
            </div>

            {orders.length === 0 ? (
              <div
                data-testid="track-orders-list"
                className="rounded-[32px] border border-[#EAE7F2] bg-white p-10 text-center shadow-xs"
              >
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                  <UilShoppingBag className="h-6 w-6" />
                </span>
                <h2 className="mt-4 font-display text-2xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
                  No orders found for this number
                </h2>
                <p className="mt-2 text-sm text-[#645E72]">
                  We couldn&apos;t find any Loomi orders placed with{' '}
                  <span className="font-mono font-medium text-[#1C1528]">
                    {normalizedPhone}
                  </span>
                  .
                </p>
                <div className="mt-6 flex justify-center gap-3">
                  <button
                    type="button"
                    onClick={handleReset}
                    className="rounded-full border border-[#E6E2F0] bg-white px-5 py-2.5 text-xs font-semibold text-[#1C1528] hover:bg-[#F7F6FA]"
                  >
                    Try Another Number
                  </button>
                  <Link
                    to="/$handle"
                    params={{ handle: '@amara' }}
                    className="rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#5B38EE]"
                  >
                    Browse @amara
                  </Link>
                </div>
              </div>
            ) : (
              <div data-testid="track-orders-list" className="space-y-3.5">
                {orders.map((order) => (
                  <article
                    key={order.id}
                    className="flex flex-col justify-between gap-4 rounded-[28px] border border-[#EAE7F2] bg-white p-5 shadow-xs transition hover:border-[#D4CEE5] sm:flex-row sm:items-center"
                  >
                    <div className="flex items-start gap-4">
                      {order.productImageUrl ? (
                        <img
                          src={order.productImageUrl}
                          alt={order.productTitle}
                          className="h-16 w-16 shrink-0 rounded-2xl border border-[#EAE7F2] object-cover"
                        />
                      ) : (
                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border border-[#EAE7F2] bg-[#EEEBFA] text-[#6D4AFF]">
                          <UilBox className="h-6 w-6" />
                        </div>
                      )}

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-[#1C1528]">
                            {order.refCode}
                          </span>
                          <span
                            className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold ${getStatusPillClass(order.status)}`}
                          >
                            {order.status}
                          </span>
                        </div>

                        <p className="text-sm font-semibold text-[#1C1528]">
                          {order.productTitle}
                          {order.selectedSize
                            ? ` · Size ${order.selectedSize}`
                            : ''}
                        </p>

                        <p className="flex flex-wrap items-center gap-2 text-xs text-[#645E72]">
                          <span>{order.deliveryLabel}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <UilMapMarker className="h-3 w-3 text-[#6D4AFF]" />
                            {order.buyerLocation}
                          </span>
                        </p>

                        <p className="font-mono text-xs font-semibold text-[#1C1528]">
                          {formatMoney(order.grandTotal, order.currency)}
                          <span className="ml-2 font-sans font-normal text-[#645E72]">
                            ·{' '}
                            {new Date(order.createdAt).toLocaleString('en-KE', {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                              timeZone: 'Africa/Nairobi',
                            })}{' '}
                            EAT
                          </span>
                        </p>
                      </div>
                    </div>

                    <Link
                      to="/t/$token"
                      params={{ token: order.trackingToken }}
                      data-testid={`track-order-link-${order.refCode}`}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#6D4AFF] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#5B38EE]"
                    >
                      <span>Track Parcel</span>
                      <UilArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  )
}
