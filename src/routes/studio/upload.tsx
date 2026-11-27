import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  CreatorCatalogSection,
  type CreatorCatalogProductItem,
} from '@/components/CreatorCatalogSection'
import { UploadReelEmptySvg } from '@/components/EditorialIllustrations'
import {
  UilCheckCircle,
  UilCloudUpload,
  UilExternalLinkAlt,
  UilFilm,
  UilPlus,
  UilSearch,
  UilSync,
  UilTagAlt,
  UilTrashAlt,
} from '@/components/Icons'
import {
  StudioShell,
  type StudioSessionState,
} from '@/components/StudioShell'
import type { StorePlatform } from '@/db/schema'
import { deriveDefaultUsdCents } from '@/lib/business-rules'
import { formatMoney } from '@/lib/lookbook-helpers'

interface TaggableProductItem extends CreatorCatalogProductItem {
  brand_id: string
  allow_stylist_tagging: boolean
  stylist_commission_pct: number
  brandHandle: string
  brandName: string
  isOwn: boolean
  storePlatform?: StorePlatform | null
}

interface ConnectedStoreBrief {
  id: string
  platform: 'woocommerce' | 'shopify'
  store_url: string
  status: string
  last_synced_at: string | null
}

interface DraftVideoTag {
  product: TaggableProductItem
  timestamp_sec: number
}

export const Route = createFileRoute('/studio/upload')({
  head: () => ({
    meta: [{ title: 'Upload & Tagging Studio — Loomi Studio' }],
  }),
  component: StudioUploadPage,
})

function StudioUploadPage() {
  const navigate = useNavigate()
  const [session, setSession] = useState<StudioSessionState | null>(null)
  const [loadingSession, setLoadingSession] = useState(true)

  // Video upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [streamUid, setStreamUid] = useState('')
  const [hlsUrl, setHlsUrl] = useState('')
  const [uploadMode, setUploadMode] = useState<'cloudflare' | 'mock' | null>(
    null,
  )
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [caption, setCaption] = useState('')

  // Own SKU creation state
  const [skuTitle, setSkuTitle] = useState('')
  const [skuSlug, setSkuSlug] = useState('')
  const [skuPriceKes, setSkuPriceKes] = useState('3500')
  const [skuPriceUsdDollars, setSkuPriceUsdDollars] = useState('')
  const [skuSizes, setSkuSizes] = useState('S, M, L')
  const [skuStock, setSkuStock] = useState('5')
  const [skuAllowTagging, setSkuAllowTagging] = useState(true)
  const [skuCommissionPct, setSkuCommissionPct] = useState('10')
  const [creatingSku, setCreatingSku] = useState(false)
  const [skuFeedback, setSkuFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  // Product search & tagging state
  const [searchQuery, setSearchQuery] = useState('')
  const [searchScope, setSearchScope] = useState<'all' | 'own' | 'partner'>(
    'all',
  )
  const [productsList, setProductsList] = useState<TaggableProductItem[]>([])
  const [ownCatalogProducts, setOwnCatalogProducts] = useState<
    TaggableProductItem[]
  >([])
  const [loadingOwnCatalog, setLoadingOwnCatalog] = useState(false)
  const [loadingProducts, setLoadingProducts] = useState(false)
  const [selectedTags, setSelectedTags] = useState<DraftVideoTag[]>([])
  const [connectedStores, setConnectedStores] = useState<ConnectedStoreBrief[]>(
    [],
  )
  const [syncingCatalog, setSyncingCatalog] = useState(false)
  const [syncFeedback, setSyncFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null)

  // Publish state
  const [publishing, setPublishing] = useState(false)
  const [publishResult, setPublishResult] = useState<{
    type: 'success' | 'error'
    message: string
    videoId?: string
  } | null>(null)

  const loadProducts = useCallback(
    async (q = '', scope: 'all' | 'own' | 'partner' = 'all') => {
      setLoadingProducts(true)
      try {
        const params = new URLSearchParams()
        if (q.trim()) params.set('q', q.trim())
        params.set('scope', scope)
        const res = await fetch(`/api/studio/products?${params.toString()}`)
        if (!res.ok) return
        const data = (await res.json()) as {
          ok?: boolean
          products?: TaggableProductItem[]
        }
        if (data.products) {
          setProductsList(data.products)
        }
      } finally {
        setLoadingProducts(false)
      }
    },
    [],
  )

  const loadOwnCatalog = useCallback(async () => {
    setLoadingOwnCatalog(true)
    try {
      const res = await fetch('/api/studio/products?scope=own')
      if (!res.ok) return
      const data = (await res.json()) as {
        ok?: boolean
        products?: TaggableProductItem[]
      }
      if (data.products) {
        setOwnCatalogProducts(data.products)
      }
    } finally {
      setLoadingOwnCatalog(false)
    }
  }, [])

  const loadConnectedStores = useCallback(async () => {
    try {
      const res = await fetch('/api/studio/store/connect')
      if (!res.ok) return
      const data = (await res.json()) as {
        ok?: boolean
        connections?: ConnectedStoreBrief[]
      }
      if (data.ok && Array.isArray(data.connections)) {
        setConnectedStores(data.connections)
      }
    } catch {
      // ignore initial load error
    }
  }, [])

  const loadSessionAndProducts = useCallback(async () => {
    setLoadingSession(true)
    try {
      const res = await fetch('/api/auth/session')
      const data = (await res.json()) as StudioSessionState
      setSession(data)
      if (data.authenticated) {
        await Promise.all([
          loadProducts('', 'all'),
          loadOwnCatalog(),
          loadConnectedStores(),
        ])
      } else {
        void navigate({
          to: '/auth',
          search: { redirect: '/studio/upload' },
          replace: true,
        })
      }
    } finally {
      setLoadingSession(false)
    }
  }, [loadConnectedStores, loadOwnCatalog, loadProducts, navigate])

  useEffect(() => {
    void loadSessionAndProducts()
  }, [loadSessionAndProducts])

  const handleRequestAndUploadVideo = async (useSimulatedSample = false) => {
    setUploadingVideo(true)
    setPublishResult(null)

    try {
      const urlRes = await fetch('/api/studio/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxDurationSeconds: 180 }),
      })
      const urlData = (await urlRes.json()) as {
        ok?: boolean
        uid?: string
        uploadURL?: string
        hlsUrl?: string
        mode?: 'cloudflare' | 'mock'
        error?: string
      }

      if (!urlRes.ok || !urlData.ok || !urlData.uid || !urlData.uploadURL) {
        setPublishResult({
          type: 'error',
          message: urlData.error ?? 'Failed to request signed upload URL',
        })
        return
      }

      const payloadBody =
        !useSimulatedSample && selectedFile
          ? selectedFile
          : new Blob(['loomi-sample-video-bytes'], { type: 'video/mp4' })

      const uploadRes = await fetch(urlData.uploadURL, {
        method: 'PUT',
        headers: {
          'Content-Type':
            !useSimulatedSample && selectedFile?.type
              ? selectedFile.type
              : 'video/mp4',
        },
        body: payloadBody,
      })

      if (!uploadRes.ok) {
        setPublishResult({
          type: 'error',
          message: `Direct video upload failed (${uploadRes.status})`,
        })
        return
      }

      setStreamUid(urlData.uid)
      setHlsUrl(
        urlData.hlsUrl ?? 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      )
      setUploadMode(urlData.mode ?? 'mock')
    } catch {
      setPublishResult({
        type: 'error',
        message: 'Network error during direct video upload',
      })
    } finally {
      setUploadingVideo(false)
    }
  }

  const handleCreateSku = async (e: FormEvent) => {
    e.preventDefault()
    setSkuFeedback(null)
    setCreatingSku(true)

    try {
      const parsedKes = Number.parseInt(skuPriceKes, 10)
      if (!Number.isInteger(parsedKes) || parsedKes < 0) {
        setSkuFeedback({
          type: 'error',
          message: 'KES price must be a valid non-negative integer',
        })
        return
      }

      let parsedUsdCents: number | null = null
      if (skuPriceUsdDollars.trim().length > 0) {
        const usdFloat = Number(skuPriceUsdDollars)
        if (!Number.isFinite(usdFloat) || usdFloat < 0) {
          setSkuFeedback({
            type: 'error',
            message: 'USD price must be a valid non-negative number',
          })
          return
        }
        parsedUsdCents = Math.round(usdFloat * 100)
      }

      const sizesArray = skuSizes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)

      const res = await fetch('/api/studio/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: skuTitle,
          slug: skuSlug.trim() || undefined,
          price_kes: parsedKes,
          price_usd: parsedUsdCents,
          sizes_json: sizesArray.length > 0 ? sizesArray : ['S', 'M', 'L'],
          stock_count: Number.parseInt(skuStock, 10) || 0,
          allow_stylist_tagging: skuAllowTagging,
          stylist_commission_pct: Number.parseInt(skuCommissionPct, 10) || 0,
        }),
      })

      const data = (await res.json()) as {
        ok?: boolean
        product?: TaggableProductItem
        error?: string
      }

      if (!res.ok || !data.ok || !data.product) {
        setSkuFeedback({
          type: 'error',
          message: data.error ?? 'Failed to create SKU',
        })
        return
      }

      const created = data.product
      setSkuTitle('')
      setSkuSlug('')
      setSkuPriceUsdDollars('')
      setSkuFeedback({
        type: 'success',
        message: `Added "${created.title}" (${formatMoney(created.price_kes, 'KES')} / ${formatMoney(created.price_usd, 'USD')})`,
      })

      setSelectedTags((prev) =>
        prev.some((t) => t.product.id === created.id)
          ? prev
          : [...prev, { product: created, timestamp_sec: 0 }],
      )
      await Promise.all([
        loadProducts(searchQuery, searchScope),
        loadOwnCatalog(),
      ])
    } catch {
      setSkuFeedback({
        type: 'error',
        message: 'Network error while creating SKU',
      })
    } finally {
      setCreatingSku(false)
    }
  }

  const handleToggleTagProduct = (product: TaggableProductItem) => {
    setSelectedTags((prev) => {
      if (prev.some((t) => t.product.id === product.id)) {
        return prev.filter((t) => t.product.id !== product.id)
      }
      return [...prev, { product, timestamp_sec: prev.length * 3 }]
    })
  }

  const handleSyncConnectedStore = async () => {
    setSyncFeedback(null)
    setSyncingCatalog(true)
    try {
      const res = await fetch('/api/studio/store/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: connectedStores[0]?.id,
        }),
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
          message: data.error ?? 'Could not sync external store catalog',
        })
        return
      }
      setSyncFeedback({
        type: 'success',
        message: `Synced ${data.importedCount ?? 0} new & ${data.updatedCount ?? 0} updated products.`,
      })
      await Promise.all([
        loadProducts(searchQuery, searchScope),
        loadOwnCatalog(),
        loadConnectedStores(),
      ])
    } catch {
      setSyncFeedback({
        type: 'error',
        message: 'Network error while syncing store catalog',
      })
    } finally {
      setSyncingCatalog(false)
    }
  }

  const handleCopyBuyLink = async (slug: string) => {
    const url =
      typeof window !== 'undefined'
        ? `${window.location.origin}/buy/${slug}`
        : `/buy/${slug}`
    try {
      await navigator.clipboard.writeText(url)
      setCopiedSlug(slug)
      setTimeout(() => {
        setCopiedSlug((prev) => (prev === slug ? null : prev))
      }, 2000)
    } catch {
      // clipboard unavailable
    }
  }

  const handlePublishVideo = async (e: FormEvent) => {
    e.preventDefault()
    setPublishResult(null)
    setPublishing(true)

    try {
      const res = await fetch('/api/studio/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stream_uid: streamUid,
          hls_url: hlsUrl,
          caption,
          tags: selectedTags.map((t) => ({
            product_id: t.product.id,
            timestamp_sec: t.timestamp_sec,
          })),
        }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        error?: string
        video?: { id: string }
      }

      if (!res.ok || !data.ok) {
        setPublishResult({
          type: 'error',
          message: data.error ?? 'Failed to publish lookbook video',
        })
        return
      }

      setPublishResult({
        type: 'success',
        message: 'Lookbook reel published with tagged SKUs!',
        videoId: data.video?.id,
      })
      setCaption('')
      setSelectedTags([])
    } catch {
      setPublishResult({
        type: 'error',
        message: 'Network error while publishing lookbook video',
      })
    } finally {
      setPublishing(false)
    }
  }

  const numericKesPreview = Number.parseInt(skuPriceKes, 10)
  const autoUsdPreviewCents =
    Number.isInteger(numericKesPreview) && numericKesPreview >= 0
      ? deriveDefaultUsdCents(numericKesPreview, 130)
      : 0

  return (
    <StudioShell
      activeTab="upload"
      session={session}
      onSignedOut={() => {
        setSession({
          authenticated: false,
          creator: null,
          isHandleClaimed: false,
        })
        void navigate({ to: '/', replace: true })
      }}
    >
      <div className="space-y-7">
        {/* Page Header */}
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6D4AFF]">
            <UilFilm className="h-3.5 w-3.5" />
            <span>Tagging Studio</span>
          </span>
          <h1 className="mt-3 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528] sm:text-4xl">
            Upload Video &amp; Tag Shoppable SKUs
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#645E72]">
            Drop your 9:16 vertical reel, add your own inventory, or tag
            partner fashion brands that pay automatic stylist commissions.
          </p>
        </div>

        {loadingSession ? (
          <div className="rounded-[28px] border border-[#EAE7F2] bg-white p-10 text-center text-sm text-[#645E72]">
            Loading studio...
          </div>
        ) : !session?.authenticated ? (
          <div className="rounded-[28px] border border-[#EAE7F2] bg-white p-10 text-center shadow-xs">
            <h2 className="font-display text-2xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
              Sign in to upload &amp; tag lookbooks
            </h2>
            <p className="mt-2 text-sm text-[#645E72]">
              Complete 60-second Phone OTP or Google onboarding first.
            </p>
            <Link
              to="/auth"
              search={{ redirect: '/studio/upload' }}
              className="mt-6 inline-flex items-center rounded-full bg-[#6D4AFF] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#5B38EE]"
            >
              Go to Creator Onboarding
            </Link>
          </div>
        ) : (
          <div className="space-y-6">
            <CreatorCatalogSection
              products={ownCatalogProducts}
              loading={loadingOwnCatalog}
              hasConnectedStore={connectedStores.length > 0}
              syncing={syncingCatalog}
              syncFeedback={syncFeedback}
              onSyncNow={handleSyncConnectedStore}
            />

            <div className="grid gap-6 lg:grid-cols-12">
            {/* Left Column: Soft Lavender 9:16 Drag-and-Drop Uploader + Publish */}
            <div className="space-y-6 lg:col-span-6">
              <section className="rounded-[28px] border border-[#E2DCF4] bg-[#EEEBFA] p-6 sm:p-7">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[#6D4AFF] shadow-xs">
                    <UilCloudUpload className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      1. Direct 9:16 Reel Upload
                    </h2>
                    <p className="text-xs text-[#575068]">
                      Adaptive vertical HLS stream with instant local preview
                    </p>
                  </div>
                </div>

                <div className="mt-5 space-y-4">
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-[24px] border-2 border-dashed border-[#C7BCEE] bg-white/80 px-5 py-8 text-center transition hover:border-[#6D4AFF] hover:bg-white">
                    {!streamUid && (
                      <UploadReelEmptySvg className="mb-3 h-16 w-16" />
                    )}
                    <span className="text-sm font-semibold text-[#1C1528]">
                      {selectedFile
                        ? selectedFile.name
                        : 'Drop a 9:16 vertical reel or browse'}
                    </span>
                    <span className="mt-1 text-xs text-[#645E72]">
                      MP4 / MOV · Up to 3 minutes · Streamed in adaptive HLS
                    </span>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={(e) =>
                        setSelectedFile(e.target.files?.[0] ?? null)
                      }
                      className="sr-only"
                    />
                  </label>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={uploadingVideo || !selectedFile}
                      onClick={() => handleRequestAndUploadVideo(false)}
                      className="rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white shadow-[0_8px_20px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none"
                    >
                      {uploadingVideo ? 'Uploading...' : 'Upload Selected Video'}
                    </button>

                    <button
                      type="button"
                      disabled={uploadingVideo}
                      data-testid="simulate-upload-btn"
                      onClick={() => handleRequestAndUploadVideo(true)}
                      className="rounded-full border border-[#D8CFF3] bg-white px-4 py-2.5 text-xs font-semibold text-[#1C1528] transition hover:border-[#6D4AFF] hover:text-[#6D4AFF] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {uploadingVideo
                        ? 'Requesting URL...'
                        : 'Request Signed URL & Upload Sample'}
                    </button>
                  </div>

                  {streamUid && (
                    <div
                      data-testid="uploaded-stream-info"
                      className="rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] p-4 text-xs text-[#065F46]"
                    >
                      <p className="flex items-center gap-1.5 font-semibold text-[#059669]">
                        <UilCheckCircle className="h-4 w-4" />
                        <span>Stream ready ({uploadMode})</span>
                      </p>
                      <p className="mt-1 font-mono text-[11px] text-[#065F46]">
                        UID: {streamUid}
                      </p>
                      <p className="truncate font-mono text-[11px] text-[#065F46]/80">
                        HLS: {hlsUrl}
                      </p>
                    </div>
                  )}
                </div>
              </section>

              {/* Publish Video + Tagged Items */}
              <form
                onSubmit={handlePublishVideo}
                className="space-y-4 rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7"
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#F7F6FA] text-[#1C1528]">
                    <UilFilm className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      2. Caption &amp; Publish Look
                    </h2>
                    <p className="text-xs text-[#645E72]">
                      Attach selected SKUs with timestamp markers
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="video-caption"
                    className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                  >
                    Reel Caption
                  </label>
                  <textarea
                    id="video-caption"
                    rows={2}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="Westlands golden hour edit — tap Shop Look for 15s M-Pesa checkout"
                    className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                    Tagged Items ({selectedTags.length})
                  </span>

                  {selectedTags.length === 0 ? (
                    <p className="mt-2 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] px-4 py-3.5 text-xs text-[#645E72]">
                      No SKUs tagged yet. Pick own or partner SKUs on the right.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {selectedTags.map((tag) => (
                        <li
                          key={tag.product.id}
                          className="flex items-center justify-between gap-2 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold text-[#1C1528]">
                              {tag.product.title}
                            </p>
                            <p className="text-[11px] text-[#645E72]">
                              @{tag.product.brandHandle} ·{' '}
                              <span className="font-mono text-[#1C1528]">
                                {formatMoney(tag.product.price_kes, 'KES')}
                              </span>
                            </p>
                          </div>
                          <label className="flex items-center gap-1.5 text-[11px] text-[#645E72]">
                            <span>Sec:</span>
                            <input
                              type="number"
                              min={0}
                              value={tag.timestamp_sec}
                              onChange={(e) => {
                                const val =
                                  Number.parseInt(e.target.value, 10) || 0
                                setSelectedTags((prev) =>
                                  prev.map((item) =>
                                    item.product.id === tag.product.id
                                      ? {
                                          ...item,
                                          timestamp_sec: Math.max(0, val),
                                        }
                                      : item,
                                  ),
                                )
                              }}
                              className="w-14 rounded-xl border border-[#E6E2F0] bg-white px-2 py-1 text-center font-mono text-xs text-[#1C1528] focus:border-[#6D4AFF] focus:outline-none"
                            />
                          </label>
                          <button
                            type="button"
                            aria-label={`Remove ${tag.product.title}`}
                            onClick={() => handleToggleTagProduct(tag.product)}
                            className="rounded-full p-1.5 text-[#645E72] transition hover:bg-[#FFF1F2] hover:text-[#9F1239]"
                          >
                            <UilTrashAlt className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {publishResult && (
                  <div
                    role="status"
                    data-testid="publish-video-status"
                    className={`rounded-2xl border px-4 py-3 text-xs ${
                      publishResult.type === 'success'
                        ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                        : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                    }`}
                  >
                    <p className="font-semibold">{publishResult.message}</p>
                    {publishResult.type === 'success' &&
                      session.isHandleClaimed &&
                      session.creator && (
                        <Link
                          to="/$handle"
                          params={{ handle: `@${session.creator.handle}` }}
                          className="mt-1 inline-block font-semibold text-[#1C1528] underline underline-offset-4"
                        >
                          Open @{session.creator.handle} lookbook →
                        </Link>
                      )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={publishing || !streamUid || !hlsUrl}
                  data-testid="publish-video-btn"
                  className="w-full rounded-full bg-[#6D4AFF] px-5 py-3.5 text-sm font-semibold text-white shadow-[0_10px_26px_rgba(109,74,255,0.28)] transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none"
                >
                  {publishing ? 'Publishing...' : 'Publish Lookbook Video'}
                </button>
              </form>
            </div>

            {/* Right Column: Own SKU Creation + Partner Brand SKU Search */}
            <div className="space-y-6 lg:col-span-6">
              {/* Create Own SKU */}
              <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#E8F5EF] text-[#059669]">
                    <UilPlus className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      Add Own SKU
                    </h2>
                    <p className="text-xs text-[#645E72]">
                      Auto-derives USD diaspora pricing at 1 USD = 130 KES when
                      left blank
                    </p>
                  </div>
                </div>

                <form onSubmit={handleCreateSku} className="mt-5 space-y-3.5">
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="sku-title"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Product Title
                      </label>
                      <input
                        id="sku-title"
                        type="text"
                        required
                        value={skuTitle}
                        onChange={(e) => setSkuTitle(e.target.value)}
                        placeholder="Lamu Linen Overshirt"
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sku-price-kes"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Price (KES)
                      </label>
                      <input
                        id="sku-price-kes"
                        type="number"
                        min={0}
                        required
                        value={skuPriceKes}
                        onChange={(e) => setSkuPriceKes(e.target.value)}
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 font-mono text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sku-price-usd"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Price (USD $, optional)
                      </label>
                      <input
                        id="sku-price-usd"
                        type="number"
                        step="0.01"
                        min={0}
                        value={skuPriceUsdDollars}
                        onChange={(e) => setSkuPriceUsdDollars(e.target.value)}
                        placeholder={`Auto: ${(autoUsdPreviewCents / 100).toFixed(2)}`}
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 font-mono text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sku-sizes"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Sizes (comma-separated)
                      </label>
                      <input
                        id="sku-sizes"
                        type="text"
                        value={skuSizes}
                        onChange={(e) => setSkuSizes(e.target.value)}
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sku-stock"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Stock Count
                      </label>
                      <input
                        id="sku-stock"
                        type="number"
                        min={0}
                        value={skuStock}
                        onChange={(e) => setSkuStock(e.target.value)}
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 font-mono text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sku-commission"
                        className="block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                      >
                        Stylist Commission % (0–30)
                      </label>
                      <input
                        id="sku-commission"
                        type="number"
                        min={0}
                        max={30}
                        value={skuCommissionPct}
                        onChange={(e) => setSkuCommissionPct(e.target.value)}
                        className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-2.5 font-mono text-sm text-[#1C1528] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div className="flex items-end pb-1">
                      <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] px-3.5 py-2.5 text-xs font-medium text-[#1C1528]">
                        <input
                          type="checkbox"
                          checked={skuAllowTagging}
                          onChange={(e) => setSkuAllowTagging(e.target.checked)}
                          className="h-4 w-4 rounded accent-[#6D4AFF]"
                        />
                        <span>Allow stylists to tag</span>
                      </label>
                    </div>
                  </div>

                  {skuFeedback && (
                    <div
                      className={`flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                        skuFeedback.type === 'success'
                          ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                          : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                      }`}
                    >
                      <UilCheckCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>{skuFeedback.message}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={creatingSku}
                    data-testid="create-sku-btn"
                    className="w-full rounded-full bg-[#1C1528] px-5 py-3 text-xs font-semibold text-white transition hover:bg-[#2F2442] disabled:opacity-40"
                  >
                    {creatingSku ? 'Creating SKU...' : 'Create Own SKU'}
                  </button>
                </form>
              </section>

              {/* Search & Tag Partner SKUs */}
              <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
                      <UilTagAlt className="h-4 w-4" />
                    </span>
                    <h2 className="font-display text-lg font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                      Tag Own or Partner Brand SKUs
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {connectedStores.length > 0 ? (
                      <button
                        type="button"
                        disabled={syncingCatalog}
                        onClick={handleSyncConnectedStore}
                        data-testid="studio-sync-now-btn"
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#6D4AFF] px-3.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#5B38EE] disabled:opacity-45"
                      >
                        <UilSync className="h-3.5 w-3.5" />
                        <span>{syncingCatalog ? 'Syncing...' : 'Sync Now'}</span>
                      </button>
                    ) : (
                      <Link
                        to="/studio/settings"
                        className="inline-flex items-center gap-1 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3 py-1 text-[11px] font-semibold text-[#6D4AFF] transition hover:bg-[#E4DDF8]"
                      >
                        <UilSync className="h-3 w-3" />
                        <span>Connect Store</span>
                      </Link>
                    )}
                    <span className="rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-3 py-1 text-[11px] font-semibold text-[#059669]">
                      Stylist Commissions Active
                    </span>
                  </div>
                </div>

                {syncFeedback && (
                  <div
                    role="status"
                    data-testid="catalog-sync-status"
                    className={`mt-3 flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                      syncFeedback.type === 'success'
                        ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
                        : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
                    }`}
                  >
                    <UilCheckCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{syncFeedback.message}</span>
                  </div>
                )}

                <div className="mt-4 flex flex-wrap gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <UilSearch className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#645E72]" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => {
                        const val = e.target.value
                        setSearchQuery(val)
                        void loadProducts(val, searchScope)
                      }}
                      placeholder="Search product or @brand..."
                      className="w-full rounded-full border border-[#E6E2F0] bg-[#F7F6FA] py-2.5 pl-9 pr-4 text-xs text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div className="flex rounded-full bg-[#F7F6FA] p-1 text-xs">
                    {(['all', 'own', 'partner'] as const).map((scope) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => {
                          setSearchScope(scope)
                          void loadProducts(searchQuery, scope)
                        }}
                        className={`rounded-full px-3.5 py-1.5 font-semibold capitalize transition ${
                          searchScope === scope
                            ? 'bg-[#1C1528] text-white shadow-xs'
                            : 'text-[#645E72] hover:text-[#1C1528]'
                        }`}
                      >
                        {scope}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-4 max-h-96 space-y-2.5 overflow-y-auto pr-1">
                  {loadingProducts ? (
                    <p className="py-4 text-center text-xs text-[#645E72]">
                      Searching catalog...
                    </p>
                  ) : productsList.length === 0 ? (
                    <p className="py-4 text-center text-xs text-[#645E72]">
                      No matching taggable SKUs found.
                    </p>
                  ) : (
                    productsList.map((product) => {
                      const isTagged = selectedTags.some(
                        (t) => t.product.id === product.id,
                      )
                      const isSynced = Boolean(product.store_connection_id)
                      return (
                        <div
                          key={product.id}
                          className={`rounded-2xl border p-3.5 transition ${
                            isTagged
                              ? 'border-[#6D4AFF] bg-[#EEEBFA]/55'
                              : 'border-[#EAE7F2] bg-[#F7F6FA] hover:border-[#D4CEE5]'
                          }`}
                        >
                          <div
                            data-testid={`taggable-product-${product.slug}`}
                            className="flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="truncate text-xs font-semibold text-[#1C1528]">
                                  {product.title}
                                </p>
                                {isSynced && (
                                  <span
                                    data-testid={`synced-badge-${product.slug}`}
                                    className="inline-flex items-center gap-1 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#059669]"
                                  >
                                    <UilSync className="h-2.5 w-2.5" />
                                    <span>Synced</span>
                                  </span>
                                )}
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                                    product.isOwn
                                      ? 'bg-[#EEEBFA] text-[#6D4AFF]'
                                      : 'bg-[#E8F5EF] text-[#059669]'
                                  }`}
                                >
                                  {product.isOwn
                                    ? 'Own SKU'
                                    : `${product.stylist_commission_pct}% commission`}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-[#645E72]">
                                @{product.brandHandle} ·{' '}
                                <span className="font-mono font-medium text-[#1C1528]">
                                  {formatMoney(product.price_kes, 'KES')}
                                </span>{' '}
                                ·{' '}
                                <span className="font-mono">
                                  {formatMoney(product.price_usd, 'USD')}
                                </span>{' '}
                                ·{' '}
                                <span className="font-mono">
                                  {product.stock_count} in stock
                                </span>
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleToggleTagProduct(product)}
                              className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                                isTagged
                                  ? 'bg-[#6D4AFF] text-white'
                                  : 'border border-[#E6E2F0] bg-white text-[#1C1528] hover:border-[#6D4AFF] hover:text-[#6D4AFF]'
                              }`}
                            >
                              {isTagged ? 'Tagged' : 'Tag SKU'}
                            </button>
                          </div>

                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6E2F0]/80 pt-2">
                            <span className="truncate font-mono text-[10.5px] text-[#645E72]">
                              /buy/{product.slug}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyBuyLink(product.slug)}
                              data-testid={`copy-buy-link-${product.slug}`}
                              className="inline-flex items-center gap-1 rounded-full border border-[#DFD8F7] bg-white px-2.5 py-1 text-[10.5px] font-semibold text-[#6D4AFF] transition hover:border-[#6D4AFF] hover:bg-[#EEEBFA]"
                            >
                              <UilExternalLinkAlt className="h-3 w-3" />
                              <span>
                                {copiedSlug === product.slug
                                  ? 'Copied /buy Link!'
                                  : 'Copy /buy/:slug Link'}
                              </span>
                            </button>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </section>
            </div>
          </div>
          </div>
        )}
      </div>
    </StudioShell>
  )
}
