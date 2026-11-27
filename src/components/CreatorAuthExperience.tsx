import { Link } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import {
  UilArrowRight,
  UilExternalLinkAlt,
  UilMobileAndroid,
  UilShieldCheck,
  UilSpinnerAlt,
} from '@/components/Icons'
import { LoomiWordmark } from '@/components/LoomiWordmark'

export interface CreatorAuthExperienceProps {
  handle?: string
  redirect?: string
  initialError?: string | null
  googleOAuthEnabled?: boolean
  onAuthenticated: (result?: { isHandleClaimed?: boolean }) => Promise<void> | void
}

function GoogleMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  )
}

function formatSubmitPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s()-]+/g, '')
  if (!cleaned) return ''
  if (
    cleaned.startsWith('+') ||
    cleaned.startsWith('0') ||
    cleaned.startsWith('254')
  ) {
    return cleaned
  }
  return `+254${cleaned}`
}

export function CreatorAuthExperience({
  handle,
  redirect,
  initialError = null,
  googleOAuthEnabled = false,
  onAuthenticated,
}: CreatorAuthExperienceProps) {
  const [phoneInput, setPhoneInput] = useState('')
  const [submittedPhone, setSubmittedPhone] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null)
  const [resendCooldown, setResendCooldown] = useState(0)

  const [showLocalGoogleForm, setShowLocalGoogleForm] = useState(false)
  const [googleEmail, setGoogleEmail] = useState('')

  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | null>(initialError)

  useEffect(() => {
    if (initialError) {
      setAuthError(initialError)
    }
  }, [initialError])

  const googleStartParams = new URLSearchParams({ start: '1' })
  if (handle) googleStartParams.set('handle', handle)
  if (redirect) googleStartParams.set('redirect', redirect)
  const googleStartHref = `/api/auth/google?${googleStartParams.toString()}`

  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendCooldown])

  const sendOtpRequest = async (rawPhone: string) => {
    const formatted = formatSubmitPhone(rawPhone)
    if (!formatted) {
      setAuthError('Enter your phone number to receive a 6-digit code.')
      return
    }

    setAuthError(null)
    setDevOtpHint(null)
    setAuthBusy(true)

    try {
      const res = await fetch('/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', phone: formatted }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        phone?: string
        error?: string
        devOtp?: string
      } | null

      if (!res.ok || !data?.ok) {
        setAuthError(data?.error ?? 'Failed to send verification code.')
        return
      }

      setSubmittedPhone(data.phone ?? formatted)
      setOtpSent(true)
      setResendCooldown(30)
      if (data.devOtp) {
        setDevOtpHint(data.devOtp)
      }
    } catch {
      setAuthError('Network error while sending OTP. Please retry.')
    } finally {
      setAuthBusy(false)
    }
  }

  const handleSendOtp = async (e: FormEvent) => {
    e.preventDefault()
    await sendOtpRequest(phoneInput)
  }

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault()
    setAuthError(null)
    setAuthBusy(true)

    try {
      const res = await fetch('/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'verify',
          phone: submittedPhone || formatSubmitPhone(phoneInput),
          code: otpCode.trim(),
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        isHandleClaimed?: boolean
        error?: string
      } | null

      if (!res.ok || !data?.ok) {
        setAuthError(data?.error ?? 'Invalid or expired 6-digit code.')
        return
      }

      setOtpSent(false)
      setOtpCode('')
      setDevOtpHint(null)
      await onAuthenticated({ isHandleClaimed: data.isHandleClaimed })
    } catch {
      setAuthError('Network error while verifying code. Please retry.')
    } finally {
      setAuthBusy(false)
    }
  }

  const handleLocalGoogleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setAuthError(null)
    setAuthBusy(true)

    try {
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: googleEmail.trim() }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        isHandleClaimed?: boolean
        error?: string
      } | null

      if (!res.ok || !data?.ok) {
        setAuthError(data?.error ?? 'Google sign-in failed.')
        return
      }

      await onAuthenticated({ isHandleClaimed: data.isHandleClaimed })
    } catch {
      setAuthError('Network error during Google sign-in.')
    } finally {
      setAuthBusy(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F6FA] bg-[radial-gradient(ellipse_at_top,_rgba(109,74,255,0.08),_transparent_60%)] text-[#1C1528]">
      <div className="mx-auto flex min-h-screen max-w-7xl flex-col px-6 lg:px-10">
        {/* Floating White Pill Header */}
        <div className="pt-5">
          <header className="flex items-center justify-between gap-4 rounded-full border border-[#EAE7F2] bg-white/95 px-5 py-2.5 shadow-[0_8px_28px_rgba(28,21,40,0.05)] backdrop-blur-md sm:px-6">
            <Link
              to="/"
              aria-label="Loomi Home"
              data-testid="auth-logo-link"
              className="inline-flex items-center pl-1 transition hover:opacity-80"
            >
              <LoomiWordmark className="h-7 w-auto object-contain" />
            </Link>
          </header>
        </div>

        {/* Split Card Grid */}
        <main className="my-auto grid grid-cols-1 items-center gap-8 py-8 lg:grid-cols-12 lg:py-12">
          {/* Left Lavender Showcase Card (Desktop only) */}
          <aside className="hidden lg:col-span-6 lg:block">
            <div className="relative overflow-hidden rounded-[32px] border border-[#E2DCF4] bg-[#EEEBFA] p-10 shadow-[0_18px_50px_rgba(109,74,255,0.07)]">
              <div className="max-w-md">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF] shadow-xs">
                  <UilShieldCheck className="h-3.5 w-3.5 text-[#059669]" />
                  <span>Creator &amp; Brand Studio</span>
                </span>
                <h2 className="mt-5 font-display text-4xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
                  Your Reels, turning into M-Pesa payouts.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-[#575068]">
                  Launch a zero-DM lookbook in 60 seconds, tag your own drops or
                  partner labels, and track every cleared split in one wallet.
                </p>
              </div>

              {/* Tilted Editorial Lookbook Card */}
              <div className="relative mx-auto mt-10 max-w-[300px] pb-4">
                <div className="relative -rotate-2 overflow-hidden rounded-[28px] border-4 border-white bg-[#1C1528] shadow-[0_26px_60px_rgba(28,21,40,0.18)] transition duration-300 hover:rotate-0">
                  <div className="aspect-[4/5] w-full overflow-hidden">
                    <img
                      src="/images/zuri-slip.jpg"
                      alt="Loomi Editorial Lookbook"
                      className="h-full w-full object-cover object-center"
                    />
                  </div>
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#1C1528]/65 via-transparent to-transparent" />
                  <div className="absolute inset-x-4 bottom-4 flex items-center justify-between gap-2 text-white">
                    <div>
                      <p className="text-[11px] font-medium text-white/80">
                        @amara · Zuri Atelier
                      </p>
                      <p className="text-xs font-bold">Zuri Kiondo Silk Slip</p>
                    </div>
                    <span className="rounded-full bg-white/95 px-2.5 py-1 font-mono text-[11px] font-semibold text-[#1C1528]">
                      KES 6,500
                    </span>
                  </div>
                </div>

                {/* Floating Escrow Pill */}
                <div className="absolute -right-5 -bottom-1 inline-flex items-center gap-2 rounded-full border border-[#D4EDE1] bg-[#E8F5EF] px-4 py-2 text-xs font-semibold text-[#1C1528] shadow-[0_12px_30px_rgba(28,21,40,0.12)]">
                  <UilShieldCheck className="h-4 w-4 text-[#059669]" />
                  <span>48h Escrow · Auto-Splits</span>
                </div>
              </div>
            </div>
          </aside>

          {/* Right Crisp White Auth Card */}
          <div className="mx-auto w-full max-w-lg lg:col-span-6">
            <div
              data-testid="creator-auth-card"
              className="w-full rounded-[32px] border border-[#EAE7F2] bg-white p-8 shadow-sm sm:p-10"
            >
              {handle && (
                <div
                  data-testid="auth-claiming-handle-badge"
                  className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-1.5 text-xs text-[#4C3F78]"
                >
                  <span className="h-2 w-2 rounded-full bg-[#6D4AFF]" />
                  <span>
                    Claiming{' '}
                    <strong className="font-mono font-semibold text-[#1C1528]">
                      loomi.shop/@{handle}
                    </strong>
                  </span>
                </div>
              )}

              <div>
                <h1 className="font-display text-[1.85rem] font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
                  Sign in or Create Storefront
                </h1>
                <p className="mt-2 text-[14px] leading-relaxed text-[#645E72]">
                  New creator storefronts are created automatically—no password
                  required.
                </p>
              </div>

              {/* 1. Continue with Google */}
              <div className="mt-6">
                {googleOAuthEnabled ? (
                  <a
                    href={googleStartHref}
                    data-testid="google-signin-btn"
                    className="flex w-full items-center justify-center gap-2.5 rounded-full border border-[#E6E2F0] bg-white px-5 py-3.5 text-[13.5px] font-semibold text-[#1C1528] transition hover:border-[#C9C1E0] hover:bg-[#F7F6FA]"
                  >
                    <GoogleMark />
                    <span>Continue with Google</span>
                  </a>
                ) : !showLocalGoogleForm ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null)
                      setShowLocalGoogleForm(true)
                    }}
                    data-testid="google-signin-trigger"
                    className="flex w-full items-center justify-center gap-2.5 rounded-full border border-[#E6E2F0] bg-white px-5 py-3.5 text-[13.5px] font-semibold text-[#1C1528] transition hover:border-[#C9C1E0] hover:bg-[#F7F6FA]"
                  >
                    <GoogleMark />
                    <span>Continue with Google</span>
                  </button>
                ) : (
                  <form
                    onSubmit={handleLocalGoogleSubmit}
                    className="space-y-3 rounded-[24px] border border-[#EAE7F2] bg-[#F7F6FA] p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#1C1528]">
                        <GoogleMark />
                        <span>Google Sign-In (Local Simulator)</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowLocalGoogleForm(false)}
                        className="text-[11px] font-medium text-[#645E72] hover:text-[#1C1528]"
                      >
                        Cancel
                      </button>
                    </div>
                    <input
                      id="google-email"
                      name="email"
                      type="email"
                      required
                      value={googleEmail}
                      onChange={(e) => setGoogleEmail(e.target.value)}
                      placeholder="creator@loomi.shop"
                      className="w-full rounded-full border border-[#E6E2F0] bg-white px-4 py-2.5 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={authBusy}
                      data-testid="google-signin-btn"
                      className="w-full rounded-full bg-[#6D4AFF] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#5B38EE] disabled:opacity-45"
                    >
                      {authBusy ? 'Signing in...' : 'Continue with Google'}
                    </button>
                  </form>
                )}
              </div>

              {/* 2. Subtle 1px Divider */}
              <div className="my-6 flex items-center gap-3">
                <div className="h-px flex-1 bg-[#EAE7F2]" />
                <span className="text-[11px] font-medium text-[#645E72]">
                  or continue with phone
                </span>
                <div className="h-px flex-1 bg-[#EAE7F2]" />
              </div>

              {/* 3. Phone OTP Flow */}
              {!otpSent ? (
                <form onSubmit={handleSendOtp} className="space-y-4">
                  <div>
                    <label
                      htmlFor="otp-phone"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Phone Number
                    </label>
                    <div className="mt-1.5 flex items-center rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-1 transition focus-within:border-[#6D4AFF] focus-within:bg-white">
                      <span className="select-none border-r border-[#E6E2F0] pr-3 font-mono text-xs font-semibold text-[#645E72]">
                        +254
                      </span>
                      <input
                        id="otp-phone"
                        name="phone"
                        type="tel"
                        required
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        placeholder="07XX XXX XXX"
                        className="min-w-0 flex-1 bg-transparent py-2.5 pl-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={authBusy}
                    data-testid="send-otp-btn"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-3.5 text-[14px] font-semibold text-white shadow-[0_10px_26px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {authBusy ? (
                      <>
                        <UilSpinnerAlt className="h-4 w-4 animate-spin" />
                        <span>Sending Code...</span>
                      </>
                    ) : (
                      <>
                        <UilMobileAndroid className="h-4 w-4" />
                        <span>Send 6-Digit Code</span>
                      </>
                    )}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="space-y-4">
                  <div className="flex items-center justify-between gap-2 text-xs text-[#645E72]">
                    <span>
                      Code sent to{' '}
                      <strong className="font-mono text-[#1C1528]">
                        {submittedPhone}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpSent(false)
                        setOtpCode('')
                        setDevOtpHint(null)
                        setAuthError(null)
                      }}
                      className="font-semibold text-[#6D4AFF] underline decoration-[#DFD8F7] underline-offset-4 hover:decoration-[#6D4AFF]"
                    >
                      Change number
                    </button>
                  </div>

                  {devOtpHint && (
                    <div
                      data-testid="dev-otp-banner"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#DFD8F7] bg-[#EEEBFA] px-4 py-3 text-xs text-[#4C3F78]"
                    >
                      <span>
                        Dev SMS OTP:{' '}
                        <strong className="font-mono text-sm tracking-[0.18em] text-[#1C1528]">
                          {devOtpHint}
                        </strong>
                      </span>
                      <a
                        href="/api/dev/sms-outbox"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[#1C1528] underline decoration-[#C9C1E0] underline-offset-4 hover:decoration-[#1C1528]"
                      >
                        <span>SMS outbox</span>
                        <UilExternalLinkAlt className="h-3 w-3" />
                      </a>
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="otp-code"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      6-Digit Verification Code
                    </label>
                    <input
                      id="otp-code"
                      name="code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-3 text-center font-mono text-lg tracking-[0.35em] text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={authBusy}
                    data-testid="verify-otp-btn"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-3.5 text-[14px] font-semibold text-white shadow-[0_10px_26px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {authBusy ? (
                      <>
                        <UilSpinnerAlt className="h-4 w-4 animate-spin" />
                        <span>Verifying...</span>
                      </>
                    ) : (
                      <>
                        <span>Verify &amp; Continue</span>
                        <UilArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <div className="flex items-center justify-between pt-0.5 text-xs text-[#645E72]">
                    {resendCooldown > 0 ? (
                      <span className="font-mono text-[11.5px]">
                        Resend code in {resendCooldown}s
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={() =>
                          void sendOtpRequest(submittedPhone || phoneInput)
                        }
                        className="font-semibold text-[#6D4AFF] underline decoration-[#DFD8F7] underline-offset-4 hover:decoration-[#6D4AFF] disabled:opacity-45"
                      >
                        Resend 6-digit code
                      </button>
                    )}

                    <a
                      href="/api/dev/sms-outbox"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-[#645E72] hover:text-[#1C1528]"
                    >
                      Outbox
                    </a>
                  </div>
                </form>
              )}

              {authError && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] px-4 py-3 text-xs font-medium text-[#9F1239]"
                >
                  {authError}
                </div>
              )}

              {/* Buyer Escape Hatch Footer */}
              <p className="mt-7 border-t border-[#EAE7F2] pt-5 text-center text-xs text-[#645E72]">
                Ordered from a creator?{' '}
                <Link
                  to="/track"
                  data-testid="auth-buyer-track-link"
                  className="font-semibold text-[#1C1528] underline decoration-[#D4CEE5] underline-offset-4 transition hover:text-[#6D4AFF] hover:decoration-[#6D4AFF]"
                >
                  Track your parcel →
                </Link>
              </p>
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
