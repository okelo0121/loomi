import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  CreatorCatalogSection,
  type CreatorCatalogProductItem,
} from '@/components/CreatorCatalogSection'
import {
  UilArrowRight,
  UilCheckCircle,
  UilClock,
  UilImport,
  UilShieldCheck,
  UilSync,
  UilWallet,
} from '@/components/Icons'
import {
  StudioShell,
  type StudioSessionState,
} from '@/components/StudioShell'
import type { Creator, Currency, LedgerEntry, StorePlatform } from '@/db/schema'
import {
  convertUsdCentsToKes,
  DEFAULT_FX_KES_PER_USD,
  WITHDRAWAL_MIN_KES,
  WITHDRAWAL_MIN_USD_CENTS,
  type CreatorWalletBalances,
} from '@/lib/business-rules'
import { formatMoney } from '@/lib/lookbook-helpers'

interface WalletLedgerRow extends LedgerEntry {
  orderRefCode: string | null
  orderStatus: string | null
  externalOrderId: string | null
  externalStorePlatform: StorePlatform | null
}

function formatExternalOrderBadge(
  externalOrderId: string,
  platform: StorePlatform | null,
): string {
  const isShopify =
    platform === 'shopify' || externalOrderId.startsWith('gid://shopify/')
  const shortNum = externalOrderId
    .replace(/^gid:\/\/shopify\/Order\//, '')
    .replace(/^#/, '')
  return isShopify
    ? `Synced to Shopify #${shortNum}`
    : `Synced to WooCommerce #${shortNum}`
}

interface WalletPayload {
  ok?: boolean
  creator: Creator
  balances: CreatorWalletBalances
  entries: WalletLedgerRow[]
}

export const Route = createFileRoute('/studio/')({
  head: () => ({
    meta: [{ title: 'Loomi Studio — Direct Settlements & Wallet' }],
  }),
  component: StudioWalletPage,
})

function StudioWalletPage() {
  const navigate = useNavigate()
  const [session, setSession] = useState<StudioSessionState | null>(null)
  const [wallet, setWallet] = useState<WalletPayload | null>(null)
  const [ownProducts, setOwnProducts] = useState<CreatorCatalogProductItem[]>([])
  const [connectedStoreIds, setConnectedStoreIds] = useState<string[]>([])
  const [syncingStore, setSyncingStore] = useState(false)
  const [syncFeedback, setSyncFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)
  const [loading, setLoading] = useState(true)

  // Withdrawal form
  const [withdrawCurrency, setWithdrawCurrency] = useState<Currency>('KES')
  const [withdrawAmountInput, setWithdrawAmountInput] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [withdrawStatus, setWithdrawStatus] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  const loadWalletData = useCallback(async () => {
    setLoading(true)
    try {
      const sessionRes = await fetch('/api/auth/session')
      const sessionData = (await sessionRes.json()) as StudioSessionState
      setSession(sessionData)

      if (!sessionData.authenticated) {
        setWallet(null)
        void navigate({
          to: '/auth',
          search: { redirect: '/studio' },
          replace: true,
        })
        return
      }

      const [walletRes, productsRes, storesRes] = await Promise.all([
        fetch('/api/studio/wallet'),
        fetch('/api/studio/products?scope=own'),
        fetch('/api/studio/store/connect'),
      ])
      if (walletRes.ok) {
        const walletData = (await walletRes.json()) as WalletPayload
        setWallet(walletData)
      }
      if (productsRes.ok) {
        const productsData = (await productsRes.json()) as {
          ok?: boolean
          products?: CreatorCatalogProductItem[]
        }
        if (Array.isArray(productsData.products)) {
          setOwnProducts(productsData.products)
        }
      }
      if (storesRes.ok) {
        const storesData = (await storesRes.json()) as {
          ok?: boolean
          connections?: Array<{ id: string }>
        }
        if (Array.isArray(storesData.connections)) {
          setConnectedStoreIds(storesData.connections.map((c) => c.id))
        }
      }
    } finally {
      setLoading(false)
    }
  }, [navigate])

  const handleSyncStore = async () => {
    setSyncFeedback(null)
    setSyncingStore(true)
    try {
      const res = await fetch('/api/studio/store/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: connectedStoreIds[0] }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        importedCount?: number
        updatedCount?: number
      }
      if (!res.ok || !data.ok) {
        setSyncFeedback({
          type: 'error',
          message: data.error ?? 'Could not sync store products',
        })
        return
      }
      setSyncFeedback({
        type: 'success',
        message: `Synced ${data.importedCount ?? 0} new & ${data.updatedCount ?? 0} updated products.`,
      })
      const productsRes = await fetch('/api/studio/products?scope=own')
      if (productsRes.ok) {
        const productsData = (await productsRes.json()) as {
          products?: CreatorCatalogProductItem[]
        }
        if (Array.isArray(productsData.products)) {
          setOwnProducts(productsData.products)
        }
      }
    } catch {
      setSyncFeedback({
        type: 'error',
        message: 'Network error while syncing store products',
      })
    } finally {
      setSyncingStore(false)
    }
  }

  useEffect(() => {
    void loadWalletData()
  }, [loadWalletData])

  const handleWithdraw = async (e: FormEvent) => {
    e.preventDefault()
    setWithdrawStatus(null)
    setWithdrawing(true)

    try {
      let amountInt: number
      if (withdrawCurrency === 'KES') {
        amountInt = Number.parseInt(withdrawAmountInput, 10)
      } else {
        const usdFloat = Number(withdrawAmountInput)
        amountInt = Number.isFinite(usdFloat) ? Math.round(usdFloat * 100) : 0
      }

      if (!Number.isInteger(amountInt) || amountInt <= 0) {
        setWithdrawStatus({
          type: 'error',
          message: 'Enter a valid positive withdrawal amount.',
        })
        return
      }

      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `wd-${Date.now()}-${Math.random().toString(16).slice(2)}`

      const res = await fetch('/api/studio/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: amountInt,
          currency: withdrawCurrency,
          idempotencyKey,
        }),
      })

      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        payout?: {
          payoutId: string
          dispatchedAmount: number
          dispatchedCurrency: Currency
          mode: string
        }
      }

      if (!res.ok || !data.ok || !data.payout) {
        setWithdrawStatus({
          type: 'error',
          message: data.error ?? 'Withdrawal failed',
        })
        return
      }

      setWithdrawAmountInput('')
      setWithdrawStatus({
        type: 'success',
        message: `Payout ${data.payout.payoutId} sent: ${formatMoney(data.payout.dispatchedAmount, data.payout.dispatchedCurrency)} (${data.payout.mode})`,
      })
      await loadWalletData()
    } catch {
      setWithdrawStatus({
        type: 'error',
        message: 'Network error while requesting withdrawal',
      })
    } finally {
      setWithdrawing(false)
    }
  }

  const scrollToWithdrawForm = () => {
    const el = document.getElementById('withdraw-section')
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    const input = document.getElementById('withdraw-amount')
    if (input instanceof HTMLInputElement) {
      input.focus()
    }
  }

  const creator = wallet?.creator ?? session?.creator ?? null
  const balances = wallet?.balances ?? null

  const previewUsdCents =
    withdrawCurrency === 'USD' && Number.isFinite(Number(withdrawAmountInput))
      ? Math.max(0, Math.round(Number(withdrawAmountInput) * 100))
      : 0

  return (
    <StudioShell
      activeTab="wallet"
      session={session}
      onSignedOut={() => {
        setSession({
          authenticated: false,
          creator: null,
          isHandleClaimed: false,
        })
        setWallet(null)
        void navigate({ to: '/', replace: true })
      }}
    >
      <div className="space-y-7">
        {/* Page Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF]">
              <UilWallet className="h-3.5 w-3.5" />
              <span>Direct Settlement &amp; Studio Wallet</span>
            </span>
            <h1 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl">
              Direct Settlements &amp; Balance
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#645E72]">
              Paystack subaccount sales settle straight to your M-Pesa or bank
              account. KES and USD studio balances are tracked separately with
              zero withdrawal fees.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="rounded-[28px] border border-[#EAE7F2] bg-white p-10 text-center text-sm text-[#645E72]">
            Loading wallet balances...
          </div>
        ) : !session?.authenticated || !wallet || !balances || !creator ? (
          <div className="rounded-[28px] border border-[#EAE7F2] bg-white p-10 text-center shadow-xs">
            <h2 className="font-display text-2xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
              Sign in to view your Loomi Wallet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[#645E72]">
              Sign in with Phone OTP (e.g. 0733345603 for @amara) or Google to
              inspect escrow splits and withdraw cleared payouts.
            </p>
            <Link
              to="/auth"
              search={{ redirect: '/studio' }}
              className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#6D4AFF] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#5B38EE]"
            >
              <span>Sign In / Onboard</span>
              <UilArrowRight className="h-4 w-4" />
            </Link>
          </div>
        ) : (
          <>
            {/* Top 2-Column Phantom Balance Cards */}
            <div className="grid gap-6 md:grid-cols-2">
              {/* Left: Dark Plum-Black Available Balance Card */}
              <section className="flex flex-col justify-between rounded-[28px] bg-[#1C1528] p-7 text-white shadow-[0_20px_50px_rgba(28,21,40,0.16)] sm:p-8">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-white/80">
                      <UilShieldCheck className="h-4 w-4 text-[#34D399]" />
                      <span>Available Balance</span>
                    </span>
                    <span className="rounded-full bg-white/10 px-3 py-1 text-[11px] font-semibold text-[#6EE7B7]">
                      0% Withdrawal Fee
                    </span>
                  </div>

                  <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2">
                    <div>
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/60">
                        Kenya Shillings
                      </p>
                      <p
                        data-testid="wallet-kes-available"
                        className="mt-1.5 font-mono text-3xl font-semibold tracking-tight text-white sm:text-[2rem]"
                      >
                        {formatMoney(balances.KES.availableBalance, 'KES')}
                      </p>
                    </div>
                    <div className="sm:border-l sm:border-white/15 sm:pl-5">
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/60">
                        Diaspora USD
                      </p>
                      <p
                        data-testid="wallet-usd-available"
                        className="mt-1.5 font-mono text-3xl font-semibold tracking-tight text-white/95 sm:text-[2rem]"
                      >
                        {formatMoney(balances.USD.availableBalance, 'USD')}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
                  <p className="text-xs text-white/70">
                    Cleared for instant{' '}
                    <span className="font-semibold uppercase text-white">
                      {creator.payout_method}
                    </span>{' '}
                    payout
                  </p>
                  <button
                    type="button"
                    onClick={scrollToWithdrawForm}
                    className="inline-flex items-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_22px_rgba(109,74,255,0.4)] transition hover:bg-[#5B38EE]"
                  >
                    <span>Withdraw to M-Pesa</span>
                    <UilArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </section>

              {/* Right: Mint Pending Escrow Card */}
              <section className="flex flex-col justify-between rounded-[28px] border border-[#D4EDE1] bg-[#E8F5EF] p-7 text-[#1C1528] sm:p-8">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#059669]">
                      <UilClock className="h-4 w-4" />
                      <span>Pending Escrow</span>
                    </span>
                    <span className="rounded-full bg-white/90 px-3 py-1 text-[11px] font-semibold text-[#1C1528]">
                      Orders in transit
                    </span>
                  </div>

                  <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2">
                    <div>
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-[#4E6B5E]">
                        Pending KES
                      </p>
                      <p
                        data-testid="wallet-kes-pending"
                        className="mt-1.5 font-mono text-3xl font-semibold tracking-tight text-[#1C1528] sm:text-[2rem]"
                      >
                        {formatMoney(balances.KES.pendingEscrow, 'KES')}
                      </p>
                    </div>
                    <div className="sm:border-l sm:border-[#C7E5D6] sm:pl-5">
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-[#4E6B5E]">
                        Pending USD
                      </p>
                      <p
                        data-testid="wallet-usd-pending"
                        className="mt-1.5 font-mono text-3xl font-semibold tracking-tight text-[#1C1528] sm:text-[2rem]"
                      >
                        {formatMoney(balances.USD.pendingEscrow, 'USD')}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-7 flex items-center gap-2.5 border-t border-[#CDE8DA] pt-5 text-xs font-medium text-[#1C4D3A]">
                  <UilShieldCheck className="h-4 w-4 shrink-0 text-[#059669]" />
                  <span>
                    Paystack subaccount orders settle directly to your account;
                    pending studio splits clear immediately upon confirmation.
                  </span>
                </div>
              </section>
            </div>

            {/* Separated Currency Breakdown Cards (KES & USD Buckets) */}
            <div className="grid gap-6 md:grid-cols-2">
              {(['KES', 'USD'] as const).map((currency) => {
                const bucket = balances[currency]
                return (
                  <section
                    key={currency}
                    data-testid={`wallet-card-${currency}`}
                    className="rounded-[28px] border border-[#EAE7F2] bg-white p-6"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#1C1528]">
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#EEEBFA] text-[#6D4AFF]">
                          <UilWallet className="h-4 w-4" />
                        </span>
                        <span>{currency} Bucket</span>
                      </span>
                      <span className="rounded-full bg-[#F7F6FA] px-3 py-1 font-mono text-[11px] font-medium text-[#645E72]">
                        Min:{' '}
                        {currency === 'KES'
                          ? formatMoney(WITHDRAWAL_MIN_KES, 'KES')
                          : formatMoney(WITHDRAWAL_MIN_USD_CENTS, 'USD')}
                      </span>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-3">
                      <div className="rounded-2xl bg-[#F7F6FA] p-3.5">
                        <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                          Pending Escrow
                        </p>
                        <p className="mt-1 font-mono text-lg font-semibold text-[#1C1528]">
                          {formatMoney(bucket.pendingEscrow, currency)}
                        </p>
                      </div>
                      <div className="rounded-2xl bg-[#E8F5EF]/70 p-3.5">
                        <p className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#059669]">
                          Available Balance
                        </p>
                        <p className="mt-1 font-mono text-lg font-semibold text-[#1C1528]">
                          {formatMoney(bucket.availableBalance, currency)}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-[#EAE7F2] pt-3.5 text-xs text-[#645E72]">
                      <span>
                        Cleared Gross:{' '}
                        <strong className="font-mono font-semibold text-[#1C1528]">
                          {formatMoney(bucket.availableGross, currency)}
                        </strong>
                      </span>
                      <span>
                        Withdrawn:{' '}
                        <strong className="font-mono font-semibold text-[#1C1528]">
                          {formatMoney(bucket.totalWithdrawn, currency)}
                        </strong>
                      </span>
                    </div>
                  </section>
                )
              })}
            </div>

            {/* Withdrawal Card */}
            <section
              id="withdraw-section"
              className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAE7F2] pb-5">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                    <UilImport className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528] sm:text-2xl">
                      Withdraw Cleared Balance
                    </h2>
                    <p className="mt-0.5 text-xs text-[#645E72]">
                      Payout method:{' '}
                      <strong className="uppercase text-[#1C1528]">
                        {creator.payout_method}
                      </strong>{' '}
                      ·{' '}
                      {creator.payout_destination ? (
                        <span className="font-mono text-[#1C1528]">
                          {creator.payout_destination}
                        </span>
                      ) : (
                        <Link
                          to="/studio/settings"
                          className="font-semibold text-[#6D4AFF] underline underline-offset-4"
                        >
                          Configure payout destination →
                        </Link>
                      )}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-3.5 py-1.5 text-xs font-semibold text-[#059669]">
                  <UilShieldCheck className="h-3.5 w-3.5" />
                  <span>0% Withdrawal Fee</span>
                </span>
              </div>

              <form
                onSubmit={handleWithdraw}
                className="mt-5 grid gap-4 sm:grid-cols-12 sm:items-end"
              >
                <div className="sm:col-span-4">
                  <label
                    htmlFor="withdraw-currency"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Currency Bucket
                  </label>
                  <select
                    id="withdraw-currency"
                    value={withdrawCurrency}
                    onChange={(e) =>
                      setWithdrawCurrency(e.target.value as Currency)
                    }
                    className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  >
                    <option value="KES">
                      KES (Available:{' '}
                      {formatMoney(balances.KES.availableBalance, 'KES')})
                    </option>
                    <option value="USD">
                      USD (Available:{' '}
                      {formatMoney(balances.USD.availableBalance, 'USD')})
                    </option>
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label
                    htmlFor="withdraw-amount"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    {withdrawCurrency === 'KES'
                      ? 'Amount (Whole KES, min 500)'
                      : 'Amount (USD $, min 10.00)'}
                  </label>
                  <input
                    id="withdraw-amount"
                    type="number"
                    step={withdrawCurrency === 'KES' ? '1' : '0.01'}
                    min={withdrawCurrency === 'KES' ? '500' : '10'}
                    required
                    value={withdrawAmountInput}
                    onChange={(e) => setWithdrawAmountInput(e.target.value)}
                    placeholder={withdrawCurrency === 'KES' ? '500' : '10.00'}
                    className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-4">
                  <button
                    type="submit"
                    disabled={withdrawing || !creator.payout_destination}
                    data-testid="withdraw-submit-btn"
                    className="w-full rounded-full bg-[#6D4AFF] px-5 py-3 text-sm font-semibold text-white shadow-[0_8px_22px_rgba(109,74,255,0.26)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                  >
                    {withdrawing ? 'Processing Payout...' : 'Request Payout'}
                  </button>
                </div>
              </form>

              {withdrawCurrency === 'USD' &&
                (creator.payout_method === 'mpesa' ||
                  creator.payout_method === 'bank') &&
                previewUsdCents > 0 && (
                  <p className="mt-3 text-xs text-[#645E72]">
                    FX Conversion (1 USD = {DEFAULT_FX_KES_PER_USD} KES):{' '}
                    <span className="font-mono font-semibold text-[#1C1528]">
                      {formatMoney(previewUsdCents, 'USD')}
                    </span>{' '}
                    will settle as{' '}
                    <strong className="font-mono text-[#1C1528]">
                      {formatMoney(
                        convertUsdCentsToKes(
                          previewUsdCents,
                          DEFAULT_FX_KES_PER_USD,
                        ),
                        'KES',
                      )}
                    </strong>{' '}
                    via {creator.payout_method.toUpperCase()}.
                  </p>
                )}

              {withdrawStatus && (
                <div
                  role="status"
                  data-testid="withdraw-status"
                  className={`mt-4 flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm ${
                    withdrawStatus.type === 'success'
                      ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                      : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                  }`}
                >
                  <UilCheckCircle className="h-4 w-4 shrink-0" />
                  <span>{withdrawStatus.message}</span>
                </div>
              )}
            </section>

            {/* Ledger History Table */}
            <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8">
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display text-xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528] sm:text-2xl">
                  Settlement &amp; Payout Ledger
                </h2>
                <span className="rounded-full bg-[#F7F6FA] px-3 py-1 font-mono text-xs font-medium text-[#645E72]">
                  {wallet.entries.length}{' '}
                  {wallet.entries.length === 1 ? 'entry' : 'entries'}
                </span>
              </div>

              {wallet.entries.length === 0 ? (
                <p className="mt-4 rounded-2xl bg-[#F7F6FA] px-4 py-6 text-center text-sm text-[#645E72]">
                  No ledger entries yet. Tag a lookbook or publish a SKU to
                  start earning.
                </p>
              ) : (
                <div className="mt-5 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#EAE7F2] text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                        <th className="py-3 pr-4">Type</th>
                        <th className="py-3 pr-4">Order</th>
                        <th className="py-3 pr-4">Amount</th>
                        <th className="py-3 pr-4">Status</th>
                        <th className="py-3">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EAE7F2]">
                      {wallet.entries.map((entry) => (
                        <tr
                          key={entry.id}
                          className="transition hover:bg-[#F7F6FA]/70"
                        >
                          <td className="py-3.5 pr-4 font-semibold text-[#1C1528]">
                            {entry.entry_type}
                          </td>
                          <td className="py-3.5 pr-4 font-mono text-[#645E72]">
                            <div className="flex flex-col items-start gap-1">
                              <span>{entry.orderRefCode ?? '—'}</span>
                              {entry.externalOrderId && (
                                <span
                                  data-testid={`synced-order-badge-${entry.orderRefCode ?? entry.id}`}
                                  className="inline-flex items-center gap-1 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-2 py-0.5 font-sans text-[10px] font-semibold text-[#059669]"
                                >
                                  <UilSync className="h-2.5 w-2.5" />
                                  <span>
                                    {formatExternalOrderBadge(
                                      entry.externalOrderId,
                                      entry.externalStorePlatform,
                                    )}
                                  </span>
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 pr-4 font-mono font-semibold text-[#1C1528]">
                            {formatMoney(entry.amount, entry.currency)}
                          </td>
                          <td className="py-3.5 pr-4">
                            <span
                              className={`inline-flex rounded-full border px-3 py-0.5 font-mono text-[10.5px] font-semibold ${
                                entry.status === 'AVAILABLE'
                                  ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#059669]'
                                  : entry.status === 'PENDING'
                                    ? 'border-[#DFD8F7] bg-[#EEEBFA] text-[#6D4AFF]'
                                    : 'border-[#EAE7F2] bg-[#F7F6FA] text-[#1C1528]'
                              }`}
                            >
                              {entry.status}
                            </span>
                          </td>
                          <td className="py-3.5 font-mono text-[#645E72]">
                            {new Date(entry.created_at).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Brand Mode: My Catalog & Synced Store Products */}
            {(creator.role === 'brand' ||
              creator.role === 'both' ||
              ownProducts.length > 0 ||
              connectedStoreIds.length > 0) && (
              <CreatorCatalogSection
                products={ownProducts}
                hasConnectedStore={connectedStoreIds.length > 0}
                syncing={syncingStore}
                syncFeedback={syncFeedback}
                onSyncNow={handleSyncStore}
              />
            )}
          </>
        )}
      </div>
    </StudioShell>
  )
}
