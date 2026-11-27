import { createFileRoute, Link } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { CreatorAuthExperience } from '@/components/CreatorAuthExperience'
import {
  UilBox,
  UilCheckCircle,
  UilExternalLinkAlt,
  UilImport,
  UilKeySkeleton,
  UilMapMarker,
  UilSetting,
  UilShieldCheck,
  UilStore,
  UilSync,
  UilUsersAlt,
  UilWallet,
} from '@/components/Icons'
import {
  StudioShell,
  type StudioSessionState,
} from '@/components/StudioShell'
import type { CreatorRole, PayoutMethod, StorePlatform } from '@/db/schema'

interface StoreConnectionItem {
  id: string
  creator_id: string
  platform: StorePlatform
  store_url: string
  webhook_secret: string
  webhookUrl: string
  status: 'connected' | 'error' | 'disconnected'
  last_synced_at: string | null
  created_at: string
}

const LOCKER_PRESETS = [
  'PM-WESTLANDS-04',
  'PM-KILIMANI-02',
  'PM-CBD-01',
  'PM-SARIT-07',
  'PM-YAYA-03',
]

const PAYSTACK_SETTLEMENT_OPTIONS = [
  { code: 'MPESA', label: 'M-Pesa Mobile Money (Kenya)', placeholder: '0712345678 or 254712345678' },
  { code: 'MPPAYBILL', label: 'M-Pesa Paybill (Shortcode)', placeholder: 'Paybill / Account number' },
  { code: 'MPTILL', label: 'M-Pesa Buy Goods Till', placeholder: 'Till number (e.g. 5432100)' },
  { code: '001', label: 'KCB Bank Kenya', placeholder: 'KCB account number' },
  { code: '068', label: 'Equity Bank Kenya', placeholder: 'Equity account number' },
  { code: '007', label: 'NCBA Bank Kenya', placeholder: 'NCBA account number' },
  { code: '011', label: 'Co-operative Bank of Kenya', placeholder: 'Co-op account number' },
  { code: '003', label: 'Absa Bank Kenya', placeholder: 'Absa account number' },
  { code: '031', label: 'Stanbic Bank Kenya', placeholder: 'Stanbic account number' },
  { code: '063', label: 'Diamond Trust Bank (DTB)', placeholder: 'DTB account number' },
] as const

interface SettingsSearchParams {
  handle?: string
  store?: string
  reason?: string
}

export const Route = createFileRoute('/studio/settings')({
  validateSearch: (search: Record<string, unknown>): SettingsSearchParams => ({
    handle:
      typeof search.handle === 'string' && search.handle.trim().length > 0
        ? search.handle.trim().replace(/^@+/, '').toLowerCase()
        : undefined,
    store:
      typeof search.store === 'string' && search.store.trim().length > 0
        ? search.store.trim().toLowerCase()
        : undefined,
    reason:
      typeof search.reason === 'string' && search.reason.trim().length > 0
        ? search.reason.trim().toLowerCase()
        : undefined,
  }),
  head: () => ({
    meta: [{ title: 'Creator Settings & Onboarding — Loomi Studio' }],
  }),
  component: StudioSettingsPage,
})

function StudioSettingsPage() {
  const search = Route.useSearch()

  const [session, setSession] = useState<StudioSessionState | null>(null)
  const [loadingSession, setLoadingSession] = useState(true)

  // Profile form states
  const [onboardingPath, setOnboardingPath] = useState<
    'independent' | 'connected' | 'stylist'
  >('independent')
  const [handleInput, setHandleInput] = useState(search.handle ?? '')
  const [role, setRole] = useState<CreatorRole>('brand')
  const [payoutMethod, setPayoutMethod] = useState<PayoutMethod>('mpesa')
  const [payoutDestination, setPayoutDestination] = useState('')
  const [pickupLockerId, setPickupLockerId] = useState('PM-WESTLANDS-04')
  const [fitNote, setFitNote] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileStatus, setProfileStatus] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  // Paystack Direct Settlement Subaccount states
  const [paystackSubaccountCode, setPaystackSubaccountCode] = useState('')
  const [paystackBusinessName, setPaystackBusinessName] = useState('')
  const [paystackSettlementBank, setPaystackSettlementBank] = useState('MPESA')
  const [paystackAccountNumber, setPaystackAccountNumber] = useState('')
  const [manualSubaccountInput, setManualSubaccountInput] = useState('')
  const [showManualSubaccount, setShowManualSubaccount] = useState(false)
  const [savingPaystack, setSavingPaystack] = useState(false)
  const [paystackStatus, setPaystackStatus] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  // External Store Connector (Shopify / WooCommerce) states
  const [storeConnections, setStoreConnections] = useState<
    StoreConnectionItem[]
  >([])
  const [storePlatform, setStorePlatform] = useState<StorePlatform>('shopify')
  const [shopifyDomain, setShopifyDomain] = useState('')
  const [showManualShopifyToken, setShowManualShopifyToken] = useState(false)
  const [storeUrl, setStoreUrl] = useState('')
  const [wcConsumerKey, setWcConsumerKey] = useState('')
  const [wcConsumerSecret, setWcConsumerSecret] = useState('')
  const [shopifyAdminToken, setShopifyAdminToken] = useState('')
  const [connectingStore, setConnectingStore] = useState(false)
  const [syncingConnectionId, setSyncingConnectionId] = useState<string | null>(
    null,
  )
  const [disconnectingConnectionId, setDisconnectingConnectionId] = useState<
    string | null
  >(null)
  const [copiedWebhookKey, setCopiedWebhookKey] = useState<string | null>(null)
  const [storeStatus, setStoreStatus] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(() => {
    if (search.store === 'connected') {
      return {
        type: 'success',
        message:
          'Shopify store connected! Your active products have been auto-imported with instant /buy/:slug links.',
      }
    }
    if (search.store === 'error') {
      return {
        type: 'error',
        message: search.reason
          ? `Could not finish connecting Shopify (${search.reason.replace(/_/g, ' ')}). Please try again.`
          : 'Could not finish connecting Shopify. Please try again.',
      }
    }
    return null
  })

  const loadStoreConnections = useCallback(async () => {
    try {
      const res = await fetch('/api/studio/store/connect')
      if (!res.ok) return
      const data = (await res.json()) as {
        ok?: boolean
        connections?: StoreConnectionItem[]
      }
      if (data.ok && Array.isArray(data.connections)) {
        setStoreConnections(data.connections)
        if (data.connections.length > 0) {
          setOnboardingPath('connected')
        }
      }
    } catch {
      // ignore transient network errors on initial load
    }
  }, [])

  const syncProfileFormFromSession = useCallback(
    (data: StudioSessionState) => {
      if (!data.creator) return
      const creator = data.creator
      if (data.isHandleClaimed) {
        setHandleInput(creator.handle)
      } else if (search.handle) {
        setHandleInput(search.handle)
      } else {
        setHandleInput('')
      }
      setRole(creator.role)
      if (creator.role === 'stylist') {
        setOnboardingPath('stylist')
      }
      setPayoutMethod(creator.payout_method)
      setPayoutDestination(creator.payout_destination ?? '')
      setPickupLockerId(creator.pickup_locker_id ?? 'PM-WESTLANDS-04')
      setFitNote(creator.fit_note ?? '')
      setPaystackSubaccountCode(creator.paystack_subaccount_code ?? '')
      setPaystackBusinessName(
        creator.paystack_business_name ??
          (data.isHandleClaimed ? creator.handle : ''),
      )
      setPaystackSettlementBank(creator.paystack_settlement_bank ?? 'MPESA')
      setPaystackAccountNumber(creator.paystack_account_number ?? '')
      setManualSubaccountInput(creator.paystack_subaccount_code ?? '')
    },
    [search.handle],
  )

  const refreshSession = useCallback(async () => {
    setLoadingSession(true)
    try {
      const res = await fetch('/api/auth/session')
      const data = (await res.json()) as StudioSessionState
      setSession(data)
      if (data.authenticated && data.creator) {
        syncProfileFormFromSession(data)
        void loadStoreConnections()
      }
    } catch {
      setSession({
        authenticated: false,
        creator: null,
        isHandleClaimed: false,
      })
    } finally {
      setLoadingSession(false)
    }
  }, [loadStoreConnections, syncProfileFormFromSession])

  useEffect(() => {
    void refreshSession()
  }, [refreshSession])

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault()
    setProfileStatus(null)
    setSavingProfile(true)

    try {
      const res = await fetch('/api/studio/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: handleInput,
          role,
          payout_method: payoutMethod,
          payout_destination: payoutDestination,
          pickup_locker_id: pickupLockerId,
          fit_note: fitNote,
        }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        creator?: StudioSessionState['creator']
        isHandleClaimed?: boolean
      }
      if (!res.ok || !data.ok) {
        setProfileStatus({
          type: 'error',
          message: data.error ?? 'Could not save studio settings',
        })
        return
      }

      setSession((prev) => ({
        authenticated: true,
        creator: data.creator ?? prev?.creator ?? null,
        isHandleClaimed: Boolean(data.isHandleClaimed),
        providers: prev?.providers,
      }))

      setProfileStatus({
        type: 'success',
        message: 'Studio profile & payout settings saved.',
      })
    } catch {
      setProfileStatus({
        type: 'error',
        message: 'Network error while saving settings',
      })
    } finally {
      setSavingProfile(false)
    }
  }

  const handleSavePaystackSubaccount = async (e: FormEvent) => {
    e.preventDefault()
    setPaystackStatus(null)
    setSavingPaystack(true)

    try {
      const payload =
        showManualSubaccount && manualSubaccountInput.trim()
          ? {
              paystackSubaccountCode: manualSubaccountInput.trim(),
              businessName: paystackBusinessName.trim() || undefined,
              settlementBank: paystackSettlementBank.trim() || undefined,
              accountNumber: paystackAccountNumber.trim() || undefined,
            }
          : {
              businessName: paystackBusinessName.trim() || undefined,
              settlementBank: paystackSettlementBank.trim(),
              accountNumber: paystackAccountNumber.trim(),
            }

      const res = await fetch('/api/studio/paystack-subaccount', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        mode?: string
        paystackSubaccountCode?: string
        platformFeePercent?: number
        creator?: StudioSessionState['creator']
      }

      if (!res.ok || !data.ok || !data.paystackSubaccountCode) {
        setPaystackStatus({
          type: 'error',
          message: data.error ?? 'Could not configure Paystack subaccount',
        })
        return
      }

      setPaystackSubaccountCode(data.paystackSubaccountCode)
      setManualSubaccountInput(data.paystackSubaccountCode)
      if (data.creator) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                creator: data.creator ?? prev.creator,
              }
            : prev,
        )
      }
      setPaystackStatus({
        type: 'success',
        message: `Paystack subaccount ${data.paystackSubaccountCode} linked (${data.platformFeePercent ?? 3}% platform fee · direct settlement active).`,
      })
    } catch {
      setPaystackStatus({
        type: 'error',
        message: 'Network error while saving Paystack subaccount',
      })
    } finally {
      setSavingPaystack(false)
    }
  }

  const handleStartShopifyOAuth = (e: FormEvent) => {
    e.preventDefault()
    setStoreStatus(null)
    const trimmed = shopifyDomain.trim()
    if (!trimmed) {
      setStoreStatus({
        type: 'error',
        message: 'Enter your Shopify shop domain (e.g. yourstore.myshopify.com).',
      })
      return
    }
    setConnectingStore(true)
    window.location.assign(
      `/api/store/shopify-auth?shop=${encodeURIComponent(trimmed)}`,
    )
  }

  const handleDisconnectStore = async (connectionId: string) => {
    setStoreStatus(null)
    setDisconnectingConnectionId(connectionId)
    try {
      const res = await fetch('/api/studio/store/connect', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setStoreStatus({
          type: 'error',
          message: data.error ?? 'Failed to disconnect store',
        })
        return
      }
      setStoreStatus({
        type: 'success',
        message: 'Store disconnected from Loomi.',
      })
      await loadStoreConnections()
    } catch {
      setStoreStatus({
        type: 'error',
        message: 'Network error while disconnecting store',
      })
    } finally {
      setDisconnectingConnectionId(null)
    }
  }

  const handleConnectStore = async (e: FormEvent) => {
    e.preventDefault()
    setStoreStatus(null)
    setConnectingStore(true)

    try {
      const payload =
        storePlatform === 'woocommerce'
          ? {
              platform: 'woocommerce' as const,
              storeUrl: storeUrl.trim(),
              consumerKey: wcConsumerKey.trim(),
              consumerSecret: wcConsumerSecret.trim(),
            }
          : {
              platform: 'shopify' as const,
              storeUrl: (shopifyDomain.trim() || storeUrl.trim()),
              adminAccessToken: shopifyAdminToken.trim(),
            }

      const res = await fetch('/api/studio/store/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        shopName?: string
        connection?: StoreConnectionItem
      }

      if (!res.ok || !data.ok) {
        setStoreStatus({
          type: 'error',
          message: data.error ?? 'Could not connect external store',
        })
        return
      }

      setStoreUrl('')
      setWcConsumerKey('')
      setWcConsumerSecret('')
      setShopifyAdminToken('')
      setStoreStatus({
        type: 'success',
        message: `Connected ${data.shopName ?? storePlatform} store. Click "Sync Products Now" to auto-import your catalog.`,
      })
      await loadStoreConnections()
    } catch {
      setStoreStatus({
        type: 'error',
        message: 'Network error while connecting store',
      })
    } finally {
      setConnectingStore(false)
    }
  }

  const handleSyncStore = async (connectionId: string) => {
    setStoreStatus(null)
    setSyncingConnectionId(connectionId)

    try {
      const res = await fetch('/api/studio/store/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        importedCount?: number
        updatedCount?: number
      }

      if (!res.ok || !data.ok) {
        setStoreStatus({
          type: 'error',
          message: data.error ?? 'Failed to sync store catalog',
        })
        return
      }

      setStoreStatus({
        type: 'success',
        message: `Catalog synced: ${data.importedCount ?? 0} imported, ${data.updatedCount ?? 0} updated with instant /buy/:slug links.`,
      })
      await loadStoreConnections()
    } catch {
      setStoreStatus({
        type: 'error',
        message: 'Network error while syncing products',
      })
    } finally {
      setSyncingConnectionId(null)
    }
  }

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedWebhookKey(key)
      setTimeout(() => {
        setCopiedWebhookKey((prev) => (prev === key ? null : prev))
      }, 2000)
    } catch {
      // clipboard unavailable
    }
  }

  const payoutPlaceholder =
    payoutMethod === 'mpesa'
      ? '0712345678 or 254712345678'
      : payoutMethod === 'bank'
        ? 'KCB:1104892301'
        : '0x71C7656EC7ab88b098defB751B7401B5f6d8976F'

  // Unauthenticated visitors render the dedicated editorial split-screen auth view
  // directly (preserving ?handle= and seamless E2E onboarding flow).
  if (!loadingSession && !session?.authenticated) {
    return (
      <CreatorAuthExperience
        handle={search.handle}
        googleOAuthEnabled={Boolean(session?.providers?.googleOAuth)}
        onAuthenticated={refreshSession}
      />
    )
  }

  return (
    <StudioShell
      activeTab="settings"
      session={session}
      onSignedOut={() => {
        setSession({
          authenticated: false,
          creator: null,
          isHandleClaimed: false,
          providers: session?.providers,
        })
        setProfileStatus(null)
      }}
    >
      <div className="space-y-7">
        {/* Header */}
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF]">
            <UilSetting className="h-3.5 w-3.5" />
            <span>60-Second Onboarding</span>
          </span>
          <h1 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl">
            Creator Settings &amp; Payouts
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#645E72]">
            Claim your{' '}
            <span className="font-mono font-medium text-[#1C1528]">
              loomi.shop/@handle
            </span>
            , choose your creator role, configure M-Pesa/Bank/USDC payouts, and
            pin your default Pickup Mtaani locker.
          </p>
        </div>

        {loadingSession ? (
          <div className="rounded-[28px] border border-[#EAE7F2] bg-white p-10 text-center text-sm text-[#645E72]">
            Checking creator session...
          </div>
        ) : (
          <div className="space-y-6">
            {/* 3-Path Onboarding Selector */}
            <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF]">
                    Choose Your Path
                  </p>
                  <h2 className="mt-1 font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                    How do you sell on Loomi?
                  </h2>
                </div>
                <span className="rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3 py-1 text-[11px] font-semibold text-[#6D4AFF]">
                  3 Onboarding Paths
                </span>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <button
                  type="button"
                  data-testid="onboarding-path-independent"
                  onClick={() => {
                    setOnboardingPath('independent')
                    setRole('brand')
                  }}
                  className={`rounded-[22px] border p-4 text-left transition ${
                    onboardingPath === 'independent'
                      ? 'border-[#6D4AFF] bg-[#EEEBFA]/65 shadow-xs'
                      : 'border-[#EAE7F2] bg-[#F7F6FA]/70 hover:border-[#D4CEE5] hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-[#1C1528]">
                      Independent Brand
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#6D4AFF]">
                      <UilBox className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#575068]">
                    Upload your own drops directly on Loomi with instant M-Pesa
                    &amp; card direct settlement.
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="onboarding-path-connected"
                  onClick={() => {
                    setOnboardingPath('connected')
                    setRole('brand')
                    document
                      .getElementById('store-connector')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }}
                  className={`rounded-[22px] border p-4 text-left transition ${
                    onboardingPath === 'connected'
                      ? 'border-[#6D4AFF] bg-[#EEEBFA]/65 shadow-xs'
                      : 'border-[#EAE7F2] bg-[#F7F6FA]/70 hover:border-[#D4CEE5] hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-[#1C1528]">
                      Connected Store
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#059669]">
                      <UilImport className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#575068]">
                    Bridge your WooCommerce or Shopify store for 1-click catalog
                    import &amp; two-way order sync.
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="onboarding-path-stylist"
                  onClick={() => {
                    setOnboardingPath('stylist')
                    setRole('stylist')
                  }}
                  className={`rounded-[22px] border p-4 text-left transition ${
                    onboardingPath === 'stylist'
                      ? 'border-[#6D4AFF] bg-[#EEEBFA]/65 shadow-xs'
                      : 'border-[#EAE7F2] bg-[#F7F6FA]/70 hover:border-[#D4CEE5] hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-[#1C1528]">
                      Stylist
                    </span>
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#6D4AFF]">
                      <UilUsersAlt className="h-4 w-4" />
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#575068]">
                    Curate shoppable lookbooks &amp; tag partner brand SKUs to
                    earn automatic commissions.
                  </p>
                </button>
              </div>
            </section>

            <form onSubmit={handleSaveProfile} className="space-y-6">
            {search.handle && !session?.isHandleClaimed && (
              <div className="rounded-[24px] border border-[#DFD8F7] bg-[#EEEBFA] px-5 py-3.5 text-xs text-[#4C3F78]">
                Pre-filled your requested handle:{' '}
                <strong className="font-mono font-semibold text-[#1C1528]">
                  @{search.handle}
                </strong>
                . Save below to claim it.
              </div>
            )}

            {/* Card 1: Storefront Handle & Creator Role */}
            <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                  <UilStore className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                    Storefront Handle &amp; Role
                  </h2>
                  <p className="text-xs text-[#645E72]">
                    Your public link for Instagram &amp; TikTok bios
                  </p>
                </div>
              </div>

              <div className="mt-6 space-y-6">
                <div>
                  <label
                    htmlFor="creator-handle"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Claim Your @handle
                  </label>
                  <div className="mt-1.5 flex items-center rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-3 transition focus-within:border-[#6D4AFF] focus-within:bg-white">
                    <span className="font-mono text-sm text-[#645E72]">
                      loomi.shop/@
                    </span>
                    <input
                      id="creator-handle"
                      name="handle"
                      type="text"
                      required
                      value={handleInput}
                      onChange={(e) =>
                        setHandleInput(
                          e.target.value.replace(/^@+/, '').toLowerCase(),
                        )
                      }
                      placeholder="amara_style"
                      className="ml-0.5 w-full bg-transparent font-mono text-sm font-semibold text-[#1C1528] placeholder:text-[#9690A6] focus:outline-none"
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-[#645E72]">
                    3–30 lowercase letters, numbers, or underscores.
                  </p>
                </div>

                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                    Creator Role
                  </span>
                  <div className="mt-2.5 grid gap-3 sm:grid-cols-3">
                    {(
                      [
                        {
                          value: 'brand',
                          title: 'Brand',
                          desc: 'Fulfill your own SKUs & set stylist commissions.',
                        },
                        {
                          value: 'stylist',
                          title: 'Stylist',
                          desc: 'Curate & tag partner brand SKUs in lookbooks.',
                        },
                        {
                          value: 'both',
                          title: 'Both',
                          desc: 'Sell your own drops and style partner brands.',
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => setRole(item.value)}
                        data-testid={`role-option-${item.value}`}
                        className={`rounded-[22px] border p-4 text-left transition ${
                          role === item.value
                            ? 'border-[#6D4AFF] bg-[#EEEBFA]/70 text-[#1C1528] shadow-xs'
                            : 'border-[#EAE7F2] bg-[#F7F6FA]/70 text-[#645E72] hover:border-[#D4CEE5] hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-[#1C1528]">
                            {item.title}
                          </span>
                          <span
                            className={`flex h-7 w-7 items-center justify-center rounded-full ${
                              role === item.value
                                ? 'bg-[#6D4AFF] text-white'
                                : 'bg-white text-[#645E72]'
                            }`}
                          >
                            <UilStore className="h-3.5 w-3.5" />
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-[#575068]">
                          {item.desc}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Card 2: Payout Destination & Default Locker */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#059669]">
                    <UilWallet className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      Payout Destination
                    </h2>
                    <p className="text-xs text-[#645E72]">
                      M-Pesa, Kenyan Bank, or USDC wallet
                    </p>
                  </div>
                </div>

                <div className="mt-5 space-y-4">
                  <div>
                    <label
                      htmlFor="payout-method"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Payout Method
                    </label>
                    <select
                      id="payout-method"
                      name="payout_method"
                      value={payoutMethod}
                      onChange={(e) =>
                        setPayoutMethod(e.target.value as PayoutMethod)
                      }
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    >
                      <option value="mpesa">M-Pesa (Kenya)</option>
                      <option value="bank">Kenyan Bank (CODE:ACCOUNT)</option>
                      <option value="usdc">USDC Wallet (USD only)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="payout-destination"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Payout Destination
                    </label>
                    <input
                      id="payout-destination"
                      name="payout_destination"
                      type="text"
                      value={payoutDestination}
                      onChange={(e) => setPayoutDestination(e.target.value)}
                      placeholder={payoutPlaceholder}
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
              </section>

              <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                    <UilMapMarker className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      Pickup Locker &amp; Fit Note
                    </h2>
                    <p className="text-xs text-[#645E72]">
                      Default drop-off locker &amp; model sizing hint
                    </p>
                  </div>
                </div>

                <div className="mt-5 space-y-4">
                  <div>
                    <label
                      htmlFor="pickup-locker"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Default Pickup Mtaani Locker
                    </label>
                    <input
                      id="pickup-locker"
                      name="pickup_locker_id"
                      type="text"
                      value={pickupLockerId}
                      onChange={(e) => setPickupLockerId(e.target.value)}
                      placeholder="PM-WESTLANDS-04"
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    />
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {LOCKER_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setPickupLockerId(preset)}
                          className={`rounded-full border px-2.5 py-1 font-mono text-[10.5px] font-medium transition ${
                            pickupLockerId === preset
                              ? 'border-[#6D4AFF] bg-[#EEEBFA] text-[#6D4AFF]'
                              : 'border-[#EAE7F2] bg-[#F7F6FA] text-[#645E72] hover:border-[#6D4AFF] hover:text-[#1C1528]'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="fit-note"
                      className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Lookbook Fit Note
                    </label>
                    <input
                      id="fit-note"
                      name="fit_note"
                      type="text"
                      value={fitNote}
                      onChange={(e) => setFitNote(e.target.value)}
                      placeholder={'5\'7" wearing M — true to size'}
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
              </section>
            </div>

            {profileStatus && (
              <div
                role="status"
                data-testid="profile-save-status"
                className={`flex items-center gap-2 rounded-2xl border px-5 py-3.5 text-sm ${
                  profileStatus.type === 'success'
                    ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                    : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                }`}
              >
                <UilCheckCircle className="h-4 w-4 shrink-0" />
                <span>{profileStatus.message}</span>
              </div>
            )}

            {/* Save Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-[28px] border border-[#EAE7F2] bg-white px-6 py-5 sm:px-8">
              <div className="flex items-center gap-2 text-xs text-[#645E72]">
                <UilShieldCheck className="h-4 w-4 text-[#059669]" />
                <span>Direct settlement via Paystack with zero withdrawal fees.</span>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {session?.isHandleClaimed && (
                  <Link
                    to="/studio/upload"
                    className="rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-2.5 text-xs font-semibold text-[#1C1528] transition hover:border-[#6D4AFF] hover:bg-[#EEEBFA]"
                  >
                    Go to Tagging Studio
                  </Link>
                )}
                <button
                  type="submit"
                  disabled={savingProfile}
                  data-testid="save-profile-btn"
                  className="rounded-full bg-[#6D4AFF] px-6 py-3 text-sm font-semibold text-white shadow-[0_8px_22px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:opacity-45 disabled:shadow-none"
                >
                  {savingProfile ? 'Saving...' : 'Save Studio Settings'}
                </button>
              </div>
            </div>
          </form>

          {/* Card 2b: Paystack Direct Settlement Subaccount */}
          <section
            id="paystack-settlement"
            data-testid="paystack-subaccount-card"
            className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#059669]">
                  <UilWallet className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                    Direct Settlement (Paystack Subaccount)
                  </h2>
                  <p className="mt-0.5 text-xs text-[#645E72]">
                    Receive M-Pesa STK Push and Card payments directly to your
                    M-Pesa Paybill, Till, or Kenyan bank account without holding
                    funds on Loomi.
                  </p>
                </div>
              </div>

              {paystackSubaccountCode ? (
                <span
                  data-testid="paystack-subaccount-badge"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-3 py-1 font-mono text-[11px] font-semibold text-[#059669]"
                >
                  <UilCheckCircle className="h-3.5 w-3.5" />
                  <span>{paystackSubaccountCode}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3 py-1 text-[11px] font-semibold text-[#6D4AFF]">
                  <UilShieldCheck className="h-3.5 w-3.5" />
                  <span>Direct Split Payouts</span>
                </span>
              )}
            </div>

            <form
              onSubmit={handleSavePaystackSubaccount}
              className="mt-6 space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="paystack-business-name"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Business / Brand Name
                  </label>
                  <input
                    id="paystack-business-name"
                    type="text"
                    required={!showManualSubaccount}
                    value={paystackBusinessName}
                    onChange={(e) => setPaystackBusinessName(e.target.value)}
                    placeholder="Zuri Atelier Nairobi"
                    className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="paystack-settlement-bank"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Settlement Channel / Bank
                  </label>
                  <select
                    id="paystack-settlement-bank"
                    value={paystackSettlementBank}
                    onChange={(e) => setPaystackSettlementBank(e.target.value)}
                    className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  >
                    {PAYSTACK_SETTLEMENT_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="paystack-account-number"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Paybill / Till / Account Number
                  </label>
                  <input
                    id="paystack-account-number"
                    type="text"
                    required={!showManualSubaccount}
                    value={paystackAccountNumber}
                    onChange={(e) => setPaystackAccountNumber(e.target.value)}
                    placeholder={
                      PAYSTACK_SETTLEMENT_OPTIONS.find(
                        (opt) => opt.code === paystackSettlementBank,
                      )?.placeholder ?? 'Account number'
                    }
                    className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:font-sans placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="border-t border-[#EAE7F2] pt-3">
                <button
                  type="button"
                  data-testid="paystack-manual-subaccount-toggle"
                  onClick={() => setShowManualSubaccount((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#645E72] transition hover:text-[#6D4AFF]"
                >
                  <UilKeySkeleton className="h-3.5 w-3.5" />
                  <span>
                    {showManualSubaccount
                      ? 'Hide existing subaccount code input'
                      : 'Already have a Paystack subaccount code (ACCT_...)?'}
                  </span>
                </button>

                {showManualSubaccount && (
                  <div className="mt-3 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] p-4">
                    <label
                      htmlFor="paystack-subaccount-code"
                      className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                    >
                      Paystack Subaccount Code
                    </label>
                    <input
                      id="paystack-subaccount-code"
                      type="text"
                      value={manualSubaccountInput}
                      onChange={(e) => setManualSubaccountInput(e.target.value)}
                      placeholder="ACCT_xxxxxxxxxxxxxxxx"
                      className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-white px-4 py-2.5 font-mono text-xs text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {paystackStatus && (
                <div
                  role="status"
                  data-testid="paystack-subaccount-status"
                  className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs ${
                    paystackStatus.type === 'success'
                      ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                      : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                  }`}
                >
                  <UilCheckCircle className="h-4 w-4 shrink-0" />
                  <span>{paystackStatus.message}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-[#645E72]">
                  Paystack splits the Loomi platform fee automatically and
                  settles your share directly to your settlement account.
                </p>
                <button
                  type="submit"
                  disabled={savingPaystack}
                  data-testid="save-paystack-subaccount-btn"
                  className="rounded-full bg-[#1C1528] px-6 py-2.5 text-xs font-semibold text-white transition hover:bg-[#2F2442] disabled:opacity-45"
                >
                  {savingPaystack
                    ? 'Linking Subaccount...'
                    : paystackSubaccountCode
                      ? 'Update Paystack Subaccount'
                      : 'Create & Link Paystack Subaccount'}
                </button>
              </div>
            </form>
          </section>

          {/* Card 3: Connect Existing Store (Shopify / WooCommerce) */}
          <section
            id="store-connector"
            data-testid="store-connector-card"
            className="rounded-[28px] border border-[#DFD8F7] bg-white p-6 sm:p-8"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                  <UilSync className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                    Connect Existing Store (Shopify / WooCommerce)
                  </h2>
                  <p className="mt-0.5 text-xs text-[#645E72]">
                    Auto-import products with instant{' '}
                    <span className="font-mono text-[#1C1528]">/buy/:slug</span>{' '}
                    checkout links, push paid Loomi orders to your store, and
                    sync stock &amp; fulfillment both ways.
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-3 py-1 text-[11px] font-semibold text-[#059669]">
                <UilShieldCheck className="h-3.5 w-3.5" />
                <span>Secure Store Sync</span>
              </span>
            </div>

            <div className="mt-6 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { value: 'shopify', label: 'Shopify (1-Click OAuth)' },
                    { value: 'woocommerce', label: 'WooCommerce (REST v3)' },
                  ] as const
                ).map((plat) => (
                  <button
                    key={plat.value}
                    type="button"
                    data-testid={`platform-${plat.value}`}
                    onClick={() => {
                      setStorePlatform(plat.value)
                      setStoreStatus(null)
                    }}
                    className={`rounded-full px-4 py-2 text-xs font-semibold transition ${
                      storePlatform === plat.value
                        ? 'bg-[#1C1528] text-white shadow-xs'
                        : 'border border-[#E6E2F0] bg-[#F7F6FA] text-[#645E72] hover:border-[#6D4AFF] hover:text-[#1C1528]'
                    }`}
                  >
                    {plat.label}
                  </button>
                ))}
              </div>

              {storePlatform === 'shopify' ? (
                <div className="space-y-4">
                  <form
                    onSubmit={handleStartShopifyOAuth}
                    className="space-y-4"
                  >
                    <div>
                      <label
                        htmlFor="shopify-shop-domain"
                        className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Shop Domain
                      </label>
                      <div className="mt-1.5 flex flex-col gap-3 sm:flex-row">
                        <input
                          id="shopify-shop-domain"
                          type="text"
                          required
                          value={shopifyDomain}
                          onChange={(e) => setShopifyDomain(e.target.value)}
                          placeholder="yourstore.myshopify.com"
                          className="w-full flex-1 rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={connectingStore}
                          data-testid="connect-shopify-oauth-btn"
                          className="shrink-0 rounded-full bg-[#6D4AFF] px-6 py-3 text-xs font-semibold text-white shadow-[0_8px_22px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:opacity-45 disabled:shadow-none"
                        >
                          {connectingStore
                            ? 'Redirecting to Shopify...'
                            : 'Connect Shopify'}
                        </button>
                      </div>
                      <p className="mt-1.5 text-xs text-[#645E72]">
                        Approves read_products, write_orders &amp; read_inventory
                        in one click and registers real-time sync webhooks
                        automatically.
                      </p>
                    </div>
                  </form>

                  <div className="border-t border-[#EAE7F2] pt-3">
                    <button
                      type="button"
                      data-testid="shopify-manual-token-toggle"
                      onClick={() =>
                        setShowManualShopifyToken((prev) => !prev)
                      }
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#645E72] transition hover:text-[#6D4AFF]"
                    >
                      <UilKeySkeleton className="h-3.5 w-3.5" />
                      <span>
                        {showManualShopifyToken
                          ? 'Hide manual token entry'
                          : 'Advanced: Enter token manually'}
                      </span>
                    </button>

                    {showManualShopifyToken && (
                      <form
                        onSubmit={handleConnectStore}
                        className="mt-3 space-y-3 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] p-4"
                      >
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="store-url"
                              className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                            >
                              Store URL
                            </label>
                            <input
                              id="store-url"
                              type="text"
                              required={!shopifyDomain.trim()}
                              value={storeUrl || shopifyDomain}
                              onChange={(e) => {
                                setStoreUrl(e.target.value)
                                setShopifyDomain(e.target.value)
                              }}
                              placeholder="https://yourstore.myshopify.com"
                              className="mt-1 w-full rounded-full border border-[#E6E2F0] bg-white px-4 py-2.5 font-mono text-xs text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="shopify-admin-token"
                              className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                            >
                              Admin API Access Token
                            </label>
                            <input
                              id="shopify-admin-token"
                              type="password"
                              required
                              value={shopifyAdminToken}
                              onChange={(e) =>
                                setShopifyAdminToken(e.target.value)
                              }
                              placeholder="shpat_xxxxxxxxxxxxxxxx"
                              className="mt-1 w-full rounded-full border border-[#E6E2F0] bg-white px-4 py-2.5 font-mono text-xs text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={connectingStore}
                            data-testid="connect-store-btn"
                            className="rounded-full bg-[#1C1528] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#2F2442] disabled:opacity-45"
                          >
                            {connectingStore
                              ? 'Validating Token...'
                              : 'Connect with Manual Token'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleConnectStore} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="store-url"
                        className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Store URL
                      </label>
                      <input
                        id="store-url"
                        type="text"
                        required
                        value={storeUrl}
                        onChange={(e) => setStoreUrl(e.target.value)}
                        placeholder="https://shop.yourbrand.co.ke"
                        className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="wc-consumer-key"
                        className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Consumer Key
                      </label>
                      <input
                        id="wc-consumer-key"
                        type="text"
                        required
                        value={wcConsumerKey}
                        onChange={(e) => setWcConsumerKey(e.target.value)}
                        placeholder="ck_xxxxxxxxxxxxxxxx"
                        className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="wc-consumer-secret"
                        className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Consumer Secret
                      </label>
                      <input
                        id="wc-consumer-secret"
                        type="password"
                        required
                        value={wcConsumerSecret}
                        onChange={(e) => setWcConsumerSecret(e.target.value)}
                        placeholder="cs_xxxxxxxxxxxxxxxx"
                        className="mt-1.5 w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p className="text-xs text-[#645E72]">
                      Store keys are verified immediately and protected at rest.
                    </p>
                    <button
                      type="submit"
                      disabled={connectingStore}
                      data-testid="connect-store-btn"
                      className="rounded-full bg-[#1C1528] px-6 py-2.5 text-xs font-semibold text-white transition hover:bg-[#2F2442] disabled:opacity-45"
                    >
                      {connectingStore ? 'Validating Store...' : 'Connect Store'}
                    </button>
                  </div>
                </form>
              )}

              {storeStatus && (
                <div
                  role="status"
                  data-testid="store-connect-status"
                  className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs ${
                    storeStatus.type === 'success'
                      ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                      : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                  }`}
                >
                  <UilCheckCircle className="h-4 w-4 shrink-0" />
                  <span>{storeStatus.message}</span>
                </div>
              )}
            </div>

            {storeConnections.length > 0 && (
              <div className="mt-6 space-y-3 border-t border-[#EAE7F2] pt-5">
                <h3 className="text-xs font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                  Connected Stores ({storeConnections.length})
                </h3>
                {storeConnections.map((conn) => (
                  <div
                    key={conn.id}
                    data-testid={`connected-store-${conn.id}`}
                    className="rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-[#EEEBFA] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#6D4AFF]">
                            {conn.platform}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                              conn.status === 'connected'
                                ? 'bg-[#E8F5EF] text-[#059669]'
                                : 'bg-[#FFF1F2] text-[#9F1239]'
                            }`}
                          >
                            {conn.status === 'connected'
                              ? 'Connected'
                              : conn.status}
                          </span>
                          <span className="truncate font-mono text-xs font-semibold text-[#1C1528]">
                            {conn.store_url}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#645E72]">
                          {conn.last_synced_at
                            ? `Last synced ${new Date(conn.last_synced_at).toLocaleString()}`
                            : 'Not synced yet — import products to generate /buy/:slug links'}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={syncingConnectionId === conn.id}
                          onClick={() => handleSyncStore(conn.id)}
                          data-testid={`sync-store-btn-${conn.id}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[#6D4AFF] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#5B38EE] disabled:opacity-45"
                        >
                          <UilSync className="h-3.5 w-3.5" />
                          <span>
                            {syncingConnectionId === conn.id
                              ? 'Syncing...'
                              : 'Sync Products Now'}
                          </span>
                        </button>
                        <Link
                          to="/studio/upload"
                          className="inline-flex items-center gap-1 rounded-full border border-[#E6E2F0] bg-white px-3.5 py-2 text-xs font-semibold text-[#1C1528] transition hover:border-[#6D4AFF] hover:text-[#6D4AFF]"
                        >
                          <span>Catalog</span>
                          <UilExternalLinkAlt className="h-3 w-3" />
                        </Link>
                        <button
                          type="button"
                          disabled={disconnectingConnectionId === conn.id}
                          onClick={() => handleDisconnectStore(conn.id)}
                          data-testid={`disconnect-store-btn-${conn.id}`}
                          className="inline-flex items-center rounded-full border border-[#FECDD3] bg-white px-3.5 py-2 text-xs font-semibold text-[#9F1239] transition hover:bg-[#FFF1F2] disabled:opacity-45"
                        >
                          {disconnectingConnectionId === conn.id
                            ? 'Disconnecting...'
                            : 'Disconnect'}
                        </button>
                      </div>
                    </div>

                    {conn.platform === 'shopify' ? (
                      <p className="mt-3 flex items-center gap-1.5 rounded-xl border border-[#EAE7F2] bg-white px-3 py-2 text-[11px] text-[#645E72]">
                        <UilCheckCircle className="h-3.5 w-3.5 shrink-0 text-[#059669]" />
                        <span>
                          Two-way sync webhooks active for products, inventory,
                          and fulfillments.
                        </span>
                      </p>
                    ) : (
                      <div className="mt-3 grid gap-2 rounded-xl border border-[#EAE7F2] bg-white p-3 text-[11px] sm:grid-cols-2">
                        <div className="min-w-0">
                          <span className="block font-semibold uppercase tracking-wider text-[#645E72]">
                            Inbound Webhook URL
                          </span>
                          <div className="mt-1 flex items-center gap-2">
                            <code className="truncate font-mono text-[#1C1528]">
                              {conn.webhookUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyText(`url-${conn.id}`, conn.webhookUrl)
                              }
                              className="shrink-0 rounded-full border border-[#E6E2F0] px-2 py-0.5 text-[10px] font-semibold text-[#6D4AFF] hover:bg-[#EEEBFA]"
                            >
                              {copiedWebhookKey === `url-${conn.id}`
                                ? 'Copied'
                                : 'Copy'}
                            </button>
                          </div>
                        </div>

                        <div className="min-w-0">
                          <span className="block font-semibold uppercase tracking-wider text-[#645E72]">
                            HMAC Webhook Secret
                          </span>
                          <div className="mt-1 flex items-center gap-2">
                            <code className="truncate font-mono text-[#1C1528]">
                              {conn.webhook_secret}
                            </code>
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyText(
                                  `sec-${conn.id}`,
                                  conn.webhook_secret,
                                )
                              }
                              className="shrink-0 rounded-full border border-[#E6E2F0] px-2 py-0.5 text-[10px] font-semibold text-[#6D4AFF] hover:bg-[#EEEBFA]"
                            >
                              {copiedWebhookKey === `sec-${conn.id}`
                                ? 'Copied'
                                : 'Copy'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
          </div>
        )}
      </div>
    </StudioShell>
  )
}
