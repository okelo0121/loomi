import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import { LoomiWordmark } from '@/components/LoomiWordmark'
import {
  UilArrowLeft,
  UilBox,
  UilCheckCircle,
  UilClock,
  UilCloudUpload,
  UilExclamationTriangle,
  UilMapMarker,
  UilPhone,
  UilShieldCheck,
  UilSpinnerAlt,
  UilTimes,
  UilTruck,
} from '@/components/Icons'
import type { OrderStatus } from '@/db/schema'
import {
  formatAttributionLabel,
  formatMoney,
} from '@/lib/lookbook-helpers'
import { getOrderTrackingFn } from '@/server/tracking'

const ALLOWED_ISSUE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
])
const MAX_ISSUE_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB

const ACTIONABLE_STATUSES = new Set<OrderStatus>([
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
])

const TIMELINE_STEPS: Array<{
  key: OrderStatus
  label: string
  description: string
}> = [
  {
    key: 'PAID_IN_ESCROW',
    label: 'Paid & Settled',
    description: 'Payment confirmed & settled directly to the merchant',
  },
  {
    key: 'DISPATCHED',
    label: 'Dispatched',
    description: 'Handed over to courier for delivery',
  },
  {
    key: 'DELIVERED',
    label: 'Delivered',
    description: 'Arrived with buyer for inspection & confirmation',
  },
  {
    key: 'RELEASED',
    label: 'Completed',
    description: 'Delivery confirmed and order completed',
  },
]

function getTimelineRank(status: OrderStatus): number {
  switch (status) {
    case 'PAID_IN_ESCROW':
    case 'SETTLED_INSTANT':
      return 0
    case 'DISPATCHED':
      return 1
    case 'DELIVERED':
      return 2
    case 'RELEASED':
      return 3
    case 'DISPUTED':
    case 'RETURNED_TO_SELLER':
    case 'REFUNDED':
      return 2
    case 'PENDING_PAY':
    default:
      return -1
  }
}

function getStatusBadgeClasses(status: OrderStatus): string {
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
    case 'DISPATCHED':
    case 'PENDING_PAY':
    default:
      return 'border-[#DFD8F7] bg-[#EEEBFA] text-[#6D4AFF]'
  }
}

function formatDateTime(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return `${date.toLocaleString('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  })} EAT`
}

interface TrackingSearchParams {
  reference?: string
}

export const Route = createFileRoute('/t/$token')({
  validateSearch: (search: Record<string, unknown>): TrackingSearchParams => ({
    reference:
      typeof search.reference === 'string' && search.reference.trim().length > 0
        ? search.reference.trim()
        : undefined,
  }),
  loader: ({ params }) =>
    getOrderTrackingFn({
      data: { token: params.token },
    }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `Order ${loaderData.order.refCode} — Loomi Tracking`
          : 'Track Order — Loomi',
      },
    ],
  }),
  component: GuestTrackingPage,
  notFoundComponent: TrackingNotFound,
})

function GuestTrackingPage() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const router = useRouter()

  const [status, setStatus] = useState<OrderStatus>(data.order.status)
  const [disputeReason, setDisputeReason] = useState<string | null>(
    data.order.disputeReason,
  )
  const [disputePhotoUrl, setDisputePhotoUrl] = useState<string | null>(
    data.order.disputePhotoUrl,
  )

  const [confirming, setConfirming] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  // Dispute modal state
  const [modalOpen, setModalOpen] = useState(false)
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState<string | null>(null)
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [reasonInput, setReasonInput] = useState('')
  const [submittingDispute, setSubmittingDispute] = useState(false)
  const [disputeSubmitError, setDisputeSubmitError] = useState<string | null>(
    null,
  )
  const uploadSeqRef = useRef(0)

  useEffect(() => {
    setStatus(data.order.status)
    setDisputeReason(data.order.disputeReason)
    setDisputePhotoUrl(data.order.disputePhotoUrl)
  }, [
    data.order.id,
    data.order.status,
    data.order.disputeReason,
    data.order.disputePhotoUrl,
  ])

  useEffect(() => {
    if (!search.reference || data.order.status !== 'PENDING_PAY') return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/payments/paystack/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference: search.reference }),
        })
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean
          verified?: boolean
          status?: OrderStatus
        } | null
        if (!cancelled && res.ok && json?.ok && json.verified && json.status) {
          setStatus(json.status)
          void router.invalidate()
        }
      } catch {
        // ignore transient errors; webhook will finalize asynchronously
      }
    })()
    return () => {
      cancelled = true
    }
  }, [search.reference, data.order.status, router])

  useEffect(() => {
    uploadSeqRef.current += 1
    setActionError(null)
    setActionSuccess(null)
    setModalOpen(false)
    setUploadedPhotoUrl(null)
    setUploadedFileName(null)
    setUploadingPhoto(false)
    setUploadError(null)
    setReasonInput('')
    setDisputeSubmitError(null)
  }, [data.order.id])

  const canTakeBuyerAction = ACTIONABLE_STATUSES.has(status)
  const currentRank = getTimelineRank(status)
  const creatorHandle = data.stylist?.handle ?? data.brand?.handle ?? 'amara'
  const attributionLabel =
    data.brand && data.product
      ? formatAttributionLabel({
          brandHandle: data.brand.handle,
          brandName: data.brand.displayName,
          brandId: data.brand.id,
          stylistHandle: data.stylist?.handle,
          stylistId: data.stylist?.id,
          allowStylistTagging: data.product.allowStylistTagging,
        }).label
      : 'Fulfilled by Loomi Partner'

  const deliveredLabel = formatDateTime(data.order.deliveredAt)
  const createdLabel = formatDateTime(data.order.createdAt)

  const handleConfirmReceived = async () => {
    if (!canTakeBuyerAction || confirming) return
    setConfirming(true)
    setActionError(null)
    setActionSuccess(null)

    try {
      const response = await fetch(
        `/api/orders/${encodeURIComponent(data.order.trackingToken)}/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
      )
      const json = (await response.json().catch(() => null)) as {
        ok?: boolean
        status?: OrderStatus
        error?: string
      } | null

      if (!response.ok || !json?.ok) {
        setActionError(
          json?.error ?? 'Could not confirm order receipt. Please try again.',
        )
        return
      }

      setStatus(json.status ?? 'RELEASED')
      setActionSuccess(
        'Receipt confirmed. Thank you for shopping with Loomi.',
      )
      void router.invalidate()
    } catch {
      setActionError('Network error while confirming receipt. Please retry.')
    } finally {
      setConfirming(false)
    }
  }

  const handleOpenDisputeModal = () => {
    setUploadError(null)
    setDisputeSubmitError(null)
    setModalOpen(true)
  }

  const handleCloseDisputeModal = () => {
    if (submittingDispute) return
    uploadSeqRef.current += 1
    setUploadingPhoto(false)
    setModalOpen(false)
    setUploadedPhotoUrl(null)
    setUploadedFileName(null)
    setUploadError(null)
    setReasonInput('')
    setDisputeSubmitError(null)
  }

  const handleIssuePhotoChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    setUploadError(null)
    setDisputeSubmitError(null)

    if (!file) {
      return
    }

    if (!ALLOWED_ISSUE_MIME_TYPES.has(file.type)) {
      setUploadError(
        'Invalid file type. Please upload a JPEG, PNG, or WebP photo.',
      )
      return
    }

    if (file.size <= 0 || file.size > MAX_ISSUE_IMAGE_BYTES) {
      setUploadError('Photo must be smaller than 5 MB.')
      return
    }

    const uploadSeq = ++uploadSeqRef.current
    setUploadingPhoto(true)
    try {
      const formData = new FormData()
      formData.append('file', file)

      const response = await fetch('/api/uploads/issue-photo', {
        method: 'POST',
        body: formData,
      })

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean
        url?: string
        error?: string
      } | null

      if (uploadSeq !== uploadSeqRef.current) return

      if (!response.ok || !json?.ok || !json.url) {
        setUploadError(json?.error ?? 'Photo upload failed. Please try again.')
        return
      }

      setUploadedPhotoUrl(json.url)
      setUploadedFileName(file.name)
    } catch {
      if (uploadSeq !== uploadSeqRef.current) return
      setUploadError('Network error while uploading photo. Please retry.')
    } finally {
      if (uploadSeq === uploadSeqRef.current) {
        setUploadingPhoto(false)
      }
    }
  }

  const handleDisputeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setDisputeSubmitError(null)

    if (submittingDispute) return

    if (uploadingPhoto) {
      setDisputeSubmitError('Please wait for the photo upload to finish.')
      return
    }

    if (!uploadedPhotoUrl) {
      setDisputeSubmitError(
        'Please upload a photo of the issue before submitting.',
      )
      return
    }

    const trimmedReason = reasonInput.trim()
    if (trimmedReason.length < 3) {
      setDisputeSubmitError(
        'Please describe the issue (at least 3 characters).',
      )
      return
    }

    setSubmittingDispute(true)
    try {
      const response = await fetch(
        `/api/orders/${encodeURIComponent(data.order.trackingToken)}/dispute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            disputePhotoUrl: uploadedPhotoUrl,
            reason: trimmedReason,
          }),
        },
      )

      const json = (await response.json().catch(() => null)) as {
        ok?: boolean
        status?: OrderStatus
        disputePhotoUrl?: string
        disputeReason?: string
        error?: string
      } | null

      if (!response.ok || !json?.ok) {
        setDisputeSubmitError(
          json?.error ?? 'Could not submit dispute. Please check your details.',
        )
        return
      }

      setStatus(json.status ?? 'DISPUTED')
      setDisputePhotoUrl(json.disputePhotoUrl ?? uploadedPhotoUrl)
      setDisputeReason(json.disputeReason ?? trimmedReason)
      setActionError(null)
      setActionSuccess(
        'Issue reported. Our merchant support team has been notified and will follow up shortly.',
      )
      setUploadedPhotoUrl(null)
      setUploadedFileName(null)
      setUploadError(null)
      setReasonInput('')
      setModalOpen(false)
      void router.invalidate()
    } catch {
      setDisputeSubmitError(
        'Network error while submitting dispute. Please retry.',
      )
    } finally {
      setSubmittingDispute(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F6FA] bg-[radial-gradient(ellipse_at_top,_rgba(109,74,255,0.08),_transparent_58%)] text-[#1C1528]">
      {/* Floating White Pill Header */}
      <div className="sticky top-0 z-30 pt-4">
        <div className="mx-auto max-w-7xl px-6 lg:px-10">
          <header className="flex items-center justify-between gap-4 rounded-full border border-[#EAE7F2] bg-white/95 px-4 py-2.5 shadow-[0_8px_28px_rgba(28,21,40,0.05)] backdrop-blur-md sm:px-6">
            <Link
              to="/"
              aria-label="Loomi Home"
              className="inline-flex items-center transition hover:opacity-80"
            >
              <LoomiWordmark className="h-7 w-auto object-contain" />
            </Link>

            <nav className="flex items-center gap-3 text-[13px] font-semibold">
              <Link
                to="/track"
                className="rounded-full px-3.5 py-2 text-[#645E72] transition hover:bg-[#EEEBFA] hover:text-[#1C1528]"
              >
                Find Another Order
              </Link>
              <Link
                to="/$handle"
                params={{ handle: `@${creatorHandle}` }}
                className="rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-4 py-2 text-xs font-semibold text-[#1C1528] transition hover:border-[#6D4AFF] hover:text-[#6D4AFF]"
              >
                @{creatorHandle} Lookbook
              </Link>
            </nav>
          </header>
        </div>
      </div>

      <main className="mx-auto max-w-3xl space-y-6 px-6 py-8 sm:py-12">
        {/* Main Order Receipt & Horizontal Milestone Stepper Card */}
        <section className="rounded-[32px] border border-[#EAE7F2] bg-white p-6 shadow-sm sm:p-9">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9E7D9] bg-[#E8F5EF] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#059669]">
                <UilShieldCheck className="h-3.5 w-3.5" />
                <span>Loomi Order Receipt</span>
              </span>
              <h1 className="mt-3 font-mono text-2xl font-semibold tracking-tight text-[#1C1528] sm:text-3xl">
                {data.order.refCode}
              </h1>
              {createdLabel && (
                <p className="mt-1 text-xs text-[#645E72]">
                  Placed {createdLabel}
                </p>
              )}
            </div>

            <span
              data-testid="tracking-order-status"
              className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 font-mono text-[11px] font-semibold tracking-wide ${getStatusBadgeClasses(status)}`}
            >
              {status === 'RELEASED' ? (
                <UilCheckCircle className="h-3.5 w-3.5" />
              ) : status === 'DISPUTED' || status === 'RETURNED_TO_SELLER' ? (
                <UilExclamationTriangle className="h-3.5 w-3.5" />
              ) : (
                <UilShieldCheck className="h-3.5 w-3.5" />
              )}
              <span>{status}</span>
            </span>
          </div>

          {/* Horizontal Milestone Stepper */}
          <div
            data-testid="tracking-timeline"
            className="mt-7 rounded-[24px] border border-[#EAE7F2] bg-[#F7F6FA] p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#645E72]">
                Live Parcel Milestones
              </h2>
              <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#1C1528] shadow-xs">
                {data.order.deliveryLabel}
              </span>
            </div>

            <ol className="relative mt-5 grid gap-4 sm:grid-cols-4">
              {/* Connecting track line on desktop */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-4 right-8 left-8 hidden h-0.5 bg-[#E2DCF4] sm:block"
              />
              {TIMELINE_STEPS.map((step, index) => {
                const isCompleted =
                  status === 'RELEASED'
                    ? true
                    : currentRank >= index &&
                      !(status === 'DISPUTED' && step.key === 'RELEASED') &&
                      !(
                        status === 'RETURNED_TO_SELLER' &&
                        step.key === 'RELEASED'
                      ) &&
                      !(status === 'REFUNDED' && step.key === 'RELEASED')
                const isCurrent = status === step.key
                const isPausedRelease =
                  step.key === 'RELEASED' &&
                  (status === 'DISPUTED' ||
                    status === 'RETURNED_TO_SELLER' ||
                    status === 'REFUNDED')

                return (
                  <li
                    key={step.key}
                    className={`relative rounded-2xl border p-3.5 transition ${
                      isPausedRelease
                        ? 'border-[#FECDD3] bg-[#FFF1F2]'
                        : isCurrent
                          ? 'border-[#6D4AFF] bg-white shadow-xs'
                          : isCompleted
                            ? 'border-[#EAE7F2] bg-white'
                            : 'border-transparent bg-white/60 opacity-65'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold ${
                          isPausedRelease
                            ? 'bg-[#9F1239] text-white'
                            : isCompleted
                              ? 'bg-[#059669] text-white'
                              : isCurrent
                                ? 'bg-[#6D4AFF] text-white'
                                : 'bg-[#EEEBFA] text-[#645E72]'
                        }`}
                      >
                        {isPausedRelease ? '!' : isCompleted ? '✓' : index + 1}
                      </span>
                      <span className="text-xs font-bold text-[#1C1528]">
                        {isPausedRelease ? 'Paused' : step.label}
                      </span>
                    </div>
                    <p className="mt-2 text-[11.5px] leading-relaxed text-[#645E72]">
                      {step.key === 'DELIVERED' && deliveredLabel
                        ? `Delivered ${deliveredLabel}`
                        : isPausedRelease
                          ? `Halted (${status})`
                          : step.description}
                    </p>
                  </li>
                )
              })}
            </ol>
          </div>

          {/* Status-specific banners */}
          {status === 'DELIVERED' && (
            <div className="mt-5 flex items-start gap-3 rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] p-4 text-sm text-[#065F46]">
              <UilShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
              <div>
                <p className="font-semibold text-[#059669]">
                  Parcel Delivered
                </p>
                <p className="mt-0.5 text-xs text-[#065F46]/90">
                  Confirm receipt once you&apos;ve inspected your piece, or
                  report an issue with photo evidence so the merchant can assist
                  promptly.
                </p>
              </div>
            </div>
          )}

          {status === 'PENDING_PAY' && (
            <div className="mt-5 flex items-start gap-3 rounded-2xl border border-[#DFD8F7] bg-[#EEEBFA] p-4 text-sm text-[#1C1528]">
              <UilClock className="mt-0.5 h-4 w-4 shrink-0 text-[#6D4AFF]" />
              <div>
                <p className="font-semibold text-[#1C1528]">
                  Awaiting Payment Confirmation
                </p>
                <p className="mt-0.5 text-xs text-[#575068]">
                  Once payment clears, your order is settled directly with the
                  merchant and queued for dispatch.
                </p>
              </div>
            </div>
          )}

          {status === 'DISPUTED' && (
            <div className="mt-5 space-y-3 rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] p-4 text-sm text-[#9F1239]">
              <div className="flex items-start gap-3">
                <UilExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9F1239]" />
                <div>
                  <p className="font-semibold text-[#9F1239]">
                    Issue Reported — Under Review
                  </p>
                  <p className="mt-0.5 text-xs text-[#9F1239]/85">
                    Your issue report has been logged for merchant &amp; support
                    review.
                  </p>
                </div>
              </div>

              {disputeReason && (
                <div className="rounded-xl border border-[#FECDD3] bg-white p-3 text-xs text-[#1C1528]">
                  <span className="font-semibold uppercase tracking-wider text-[#9F1239]">
                    Reported reason:{' '}
                  </span>
                  <span>{disputeReason}</span>
                </div>
              )}

              {disputePhotoUrl && (
                <div className="pt-1">
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#9F1239]">
                    Submitted evidence
                  </p>
                  <img
                    src={disputePhotoUrl}
                    alt="Reported issue evidence"
                    className="h-36 w-36 rounded-2xl border border-[#EAE7F2] object-cover"
                  />
                </div>
              )}
            </div>
          )}

          {status === 'RETURNED_TO_SELLER' && (
            <div className="mt-5 flex items-start gap-3 rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] p-4 text-sm text-[#9F1239]">
              <UilExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">Parcel Returned to Seller</p>
                <p className="mt-0.5 text-xs opacity-90">
                  This parcel was marked returned to the seller and closed.
                </p>
              </div>
            </div>
          )}

          {status === 'REFUNDED' && (
            <div className="mt-5 flex items-start gap-3 rounded-2xl border border-[#DFD8F7] bg-[#EEEBFA] p-4 text-sm text-[#1C1528]">
              <UilShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#6D4AFF]" />
              <div>
                <p className="font-semibold">Order Refunded</p>
                <p className="mt-0.5 text-xs text-[#575068]">
                  This order has been refunded and closed.
                </p>
              </div>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] px-4 py-3 text-sm text-[#9F1239]"
            >
              {actionError}
            </div>
          )}

          {actionSuccess && (
            <div className="mt-4 rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] px-4 py-3 text-sm text-[#065F46]">
              {actionSuccess}
            </div>
          )}

          {/* Buyer Action Buttons */}
          {canTakeBuyerAction && (
            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[#EAE7F2] pt-6">
              <button
                type="button"
                data-testid="confirm-received-btn"
                disabled={confirming || submittingDispute}
                onClick={handleConfirmReceived}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#059669] px-6 py-3.5 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(5,150,105,0.28)] transition hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
              >
                {confirming ? (
                  <>
                    <UilSpinnerAlt className="h-4 w-4 animate-spin" />
                    <span>Confirming...</span>
                  </>
                ) : (
                  <>
                    <UilCheckCircle className="h-4 w-4" />
                    <span>Confirm Received</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="report-issue-btn"
                disabled={confirming}
                onClick={handleOpenDisputeModal}
                className="inline-flex items-center justify-center gap-2 rounded-full border border-[#E6E2F0] bg-[#F7F6FA] px-5 py-3.5 text-sm font-semibold text-[#1C1528] transition hover:border-[#1C1528] hover:bg-white disabled:cursor-not-allowed disabled:opacity-45"
              >
                <UilExclamationTriangle className="h-4 w-4 text-[#645E72]" />
                <span>Report Issue</span>
              </button>
            </div>
          )}
        </section>

        {/* Item & Delivery Summary Cards */}
        <div className="grid gap-6 md:grid-cols-2">
          <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#645E72]">
              Item &amp; Attribution
            </h2>

            <div className="mt-4 flex items-start gap-4">
              {data.product?.imageUrl ? (
                <img
                  src={data.product.imageUrl}
                  alt={data.product.title}
                  className="h-20 w-20 shrink-0 rounded-2xl border border-[#EAE7F2] object-cover"
                />
              ) : (
                <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border border-[#EAE7F2] bg-[#EEEBFA] text-[#6D4AFF]">
                  <UilBox className="h-6 w-6" />
                </div>
              )}

              <div className="min-w-0 flex-1">
                <p className="font-display text-lg font-extrabold leading-[1.1] tracking-[-0.025em] text-[#1C1528]">
                  {data.product?.title ?? 'Loomi Order'}
                </p>
                <p className="mt-1 text-xs font-medium text-[#645E72]">
                  {attributionLabel}
                </p>
                {data.order.selectedSize && (
                  <p className="mt-2 inline-block rounded-full bg-[#EEEBFA] px-3 py-0.5 text-xs font-semibold text-[#1C1528]">
                    Size: {data.order.selectedSize}
                  </p>
                )}
              </div>
            </div>

            <dl className="mt-6 space-y-2.5 border-t border-dashed border-[#EAE7F2] pt-4 text-sm">
              <div className="flex items-center justify-between text-[#645E72]">
                <dt>Item total</dt>
                <dd className="font-mono font-medium text-[#1C1528]">
                  {formatMoney(data.order.itemTotal, data.order.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between text-[#645E72]">
                <dt>Delivery ({data.order.deliveryLabel})</dt>
                <dd className="font-mono font-medium text-[#1C1528]">
                  {formatMoney(data.order.deliveryFee, data.order.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between border-t border-[#EAE7F2] pt-3 text-base font-bold text-[#1C1528]">
                <dt>Grand total</dt>
                <dd className="font-mono text-[#1C1528]">
                  {formatMoney(data.order.grandTotal, data.order.currency)}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-7">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#645E72]">
              Delivery &amp; Buyer Details
            </h2>

            <dl className="mt-4 space-y-4 text-sm">
              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#EEEBFA] text-[#6D4AFF]">
                  <UilTruck className="h-4 w-4" />
                </span>
                <div>
                  <dt className="text-xs text-[#645E72]">Courier method</dt>
                  <dd className="mt-0.5 font-semibold text-[#1C1528]">
                    {data.order.deliveryLabel} · {data.order.deliveryEta}
                  </dd>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#E8F5EF] text-[#059669]">
                  <UilMapMarker className="h-4 w-4" />
                </span>
                <div>
                  <dt className="text-xs text-[#645E72]">Destination</dt>
                  <dd className="mt-0.5 font-semibold text-[#1C1528]">
                    {data.order.buyerLocation}
                  </dd>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#F7F6FA] text-[#1C1528]">
                  <UilPhone className="h-4 w-4" />
                </span>
                <div>
                  <dt className="text-xs text-[#645E72]">Buyer phone</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-[#1C1528]">
                    {data.order.maskedBuyerPhone}
                  </dd>
                </div>
              </div>

              {deliveredLabel && (
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#E8F5EF] text-[#059669]">
                    <UilClock className="h-4 w-4" />
                  </span>
                  <div>
                    <dt className="text-xs text-[#645E72]">Delivered at</dt>
                    <dd className="mt-0.5 font-semibold text-[#1C1528]">
                      {deliveredLabel}
                    </dd>
                  </div>
                </div>
              )}
            </dl>
          </section>
        </div>
      </main>

      {/* Report Issue Photo-Upload Dispute Modal */}
      {modalOpen && canTakeBuyerAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1528]/50 p-4 backdrop-blur-xs"
          role="presentation"
        >
          <div
            data-testid="report-issue-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-issue-modal-title"
            className="w-full max-w-lg rounded-[28px] border border-[#EAE7F2] bg-white p-6 text-[#1C1528] shadow-2xl sm:p-8"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#9F1239]">
                  Order Support
                </p>
                <h2
                  id="report-issue-modal-title"
                  className="mt-1 font-display text-xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]"
                >
                  Report an Issue with{' '}
                  <span className="font-mono text-xl">
                    {data.order.refCode}
                  </span>
                </h2>
              </div>
              <button
                type="button"
                onClick={handleCloseDisputeModal}
                disabled={submittingDispute}
                aria-label="Close modal"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-[#EAE7F2] bg-[#F7F6FA] text-[#645E72] transition hover:bg-[#EEEBFA] hover:text-[#1C1528] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <UilTimes className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-[#645E72]">
              Upload a photo of the received item or defect and describe what
              went wrong so the merchant and Loomi support can resolve it
              promptly.
            </p>

            <form onSubmit={handleDisputeSubmit} className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="issue-photo-input"
                  className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                >
                  Issue Photo Evidence (Required · JPEG, PNG, WebP ≤ 5 MB)
                </label>

                <label
                  htmlFor="issue-photo-input"
                  className="mt-2 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[22px] border-2 border-dashed border-[#C7BCEE] bg-[#EEEBFA]/55 px-4 py-6 text-center transition hover:border-[#6D4AFF] hover:bg-[#EEEBFA]"
                >
                  {uploadingPhoto ? (
                    <>
                      <UilSpinnerAlt className="h-6 w-6 animate-spin text-[#6D4AFF]" />
                      <span className="text-xs text-[#645E72]">
                        Uploading photo...
                      </span>
                    </>
                  ) : (
                    <>
                      <UilCloudUpload className="h-6 w-6 text-[#6D4AFF]" />
                      <span className="text-xs font-semibold text-[#1C1528]">
                        {uploadedPhotoUrl
                          ? 'Replace uploaded photo'
                          : 'Choose photo file'}
                      </span>
                    </>
                  )}
                  <input
                    id="issue-photo-input"
                    data-testid="issue-photo-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleIssuePhotoChange}
                    className="sr-only"
                  />
                </label>

                {uploadError && (
                  <p
                    role="alert"
                    className="mt-2 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 py-2 text-xs text-[#9F1239]"
                  >
                    {uploadError}
                  </p>
                )}

                {uploadedPhotoUrl && (
                  <div className="mt-3 flex items-center gap-3 rounded-2xl border border-[#C9E7D9] bg-[#E8F5EF] p-2.5">
                    <img
                      src={uploadedPhotoUrl}
                      data-testid="uploaded-photo-preview"
                      alt="Uploaded issue photo preview"
                      className="h-16 w-16 rounded-xl border border-[#EAE7F2] object-cover"
                    />
                    <div className="min-w-0 flex-1 text-xs">
                      <p className="font-semibold text-[#059669]">
                        Photo uploaded
                      </p>
                      <p className="truncate text-[#065F46]">
                        {uploadedFileName ?? uploadedPhotoUrl}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="issue-reason-input"
                  className="block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]"
                >
                  Describe the issue
                </label>
                <textarea
                  id="issue-reason-input"
                  data-testid="issue-reason-input"
                  rows={3}
                  value={reasonInput}
                  onChange={(e) => setReasonInput(e.target.value)}
                  placeholder="e.g., Wrong size delivered or damaged stitching on collar..."
                  className="mt-1.5 w-full rounded-2xl border border-[#E6E2F0] bg-[#F7F6FA] px-4 py-3 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:bg-white focus:outline-none"
                />
              </div>

              {disputeSubmitError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[#FECDD3] bg-[#FFF1F2] px-4 py-3 text-xs text-[#9F1239]"
                >
                  {disputeSubmitError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleCloseDisputeModal}
                  disabled={submittingDispute}
                  className="rounded-full border border-[#E6E2F0] bg-white px-5 py-2.5 text-xs font-semibold text-[#645E72] transition hover:bg-[#F7F6FA] hover:text-[#1C1528] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="submit-dispute-btn"
                  disabled={submittingDispute || uploadingPhoto}
                  className="inline-flex items-center gap-2 rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#5B38EE] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {submittingDispute ? (
                    <>
                      <UilSpinnerAlt className="h-3.5 w-3.5 animate-spin" />
                      <span>Submitting...</span>
                    </>
                  ) : uploadingPhoto ? (
                    <>
                      <UilSpinnerAlt className="h-3.5 w-3.5 animate-spin" />
                      <span>Uploading Photo...</span>
                    </>
                  ) : (
                    <span>Submit Dispute</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

function TrackingNotFound() {
  return (
    <main
      data-testid="tracking-not-found"
      className="mx-auto flex min-h-screen w-full flex-col items-center justify-center bg-[#F7F6FA] px-6 text-center text-[#1C1528]"
    >
      <div className="w-full max-w-md rounded-[32px] border border-[#EAE7F2] bg-white p-9 shadow-sm">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D4AFF]">
          404 · Order Not Found
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold leading-[1.06] tracking-[-0.03em] text-[#1C1528]">
          Tracking link not found
        </h1>
        <p className="mt-2.5 text-sm leading-relaxed text-[#645E72]">
          We couldn&apos;t locate an order matching this tracking token. Recover
          your order using your phone number or return home.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            to="/track"
            className="rounded-full bg-[#6D4AFF] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#5B38EE]"
          >
            Recover via Phone OTP
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-full border border-[#E6E2F0] bg-white px-5 py-2.5 text-xs font-semibold text-[#1C1528] transition hover:bg-[#F7F6FA]"
          >
            <UilArrowLeft className="h-3.5 w-3.5" />
            <span>Go Home</span>
          </Link>
        </div>
      </div>
    </main>
  )
}
