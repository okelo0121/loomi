import { useEffect, useRef, useState, type FormEvent } from 'react'
import { EscrowProtectionBadgeSvg } from '@/components/EditorialIllustrations'
import {
  UilCheckCircle,
  UilCreditCard,
  UilLock,
  UilMapMarker,
  UilMobileAndroid,
  UilPhone,
  UilShieldCheck,
  UilShoppingBag,
  UilTimes,
  UilTruck,
} from '@/components/Icons'
import { StkStatusPoller } from '@/components/StkStatusPoller'
import type {
  Currency,
  DeliveryMethod,
  OrderStatus,
  PaymentRail,
} from '@/db/schema'
import { DELIVERY_FEES, normalizePhoneForRail } from '@/lib/business-rules'
import {
  calculateCheckoutSummary,
  formatAttributionLabel,
  formatMoney,
  type CheckoutSheetItem,
  type GuestCheckoutDraft,
} from '@/lib/lookbook-helpers'

export interface CheckoutSheetProps {
  open: boolean
  onClose: () => void
  items: CheckoutSheetItem[]
  initialSelectedProductId?: string
  defaultLocation?: string
  videoId?: string | null
  onSubmitCheckout?: (draft: GuestCheckoutDraft) => Promise<void> | void
}

interface ActiveCheckoutOrder {
  orderRef: string
  trackingToken: string
  status: OrderStatus
  rail: PaymentRail
  grandTotal: number
  currency: Currency
  payeeName: string
  checkoutUrl?: string
  accessCode?: string
  provider?: 'paystack' | 'intasend' | 'mock'
  canSimulate: boolean
  message: string
}

const LOCKER_SUGGESTIONS = [
  'Pickup Mtaani - Westlands Sarit',
  'Pickup Mtaani - Kilimani Yaya',
  'Pickup Mtaani - CBD Moi Ave',
] as const

const DELIVERY_METHOD_OPTIONS = Object.keys(DELIVERY_FEES) as DeliveryMethod[]

export function CheckoutSheet({
  open,
  onClose,
  items,
  initialSelectedProductId,
  defaultLocation = '',
  videoId = null,
  onSubmitCheckout,
}: CheckoutSheetProps) {
  const defaultItem =
    items.find((item) => item.id === initialSelectedProductId) ?? items[0]

  const [selectedProductId, setSelectedProductId] = useState<string>(
    defaultItem?.id ?? '',
  )
  const [selectedSize, setSelectedSize] = useState<string>(
    defaultItem?.sizes_json[0] ?? 'One Size',
  )
  const [deliveryMethod, setDeliveryMethod] =
    useState<DeliveryMethod>('pickup_mtaani')
  const [rail, setRail] = useState<PaymentRail>('mpesa_kes')
  const [buyerLocation, setBuyerLocation] = useState<string>(defaultLocation)
  const [buyerPhone, setBuyerPhone] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [submittedDraft, setSubmittedDraft] =
    useState<GuestCheckoutDraft | null>(null)
  const [activeOrder, setActiveOrder] = useState<ActiveCheckoutOrder | null>(
    null,
  )
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null)

  // Keep selected item synced when caller switches videos or initial product changes
  useEffect(() => {
    const nextItem =
      items.find((item) => item.id === initialSelectedProductId) ?? items[0]
    if (!nextItem) return

    setSelectedProductId((current) => {
      if (
        initialSelectedProductId &&
        items.some((item) => item.id === initialSelectedProductId)
      ) {
        return initialSelectedProductId
      }
      return items.some((item) => item.id === current) ? current : nextItem.id
    })
  }, [items, initialSelectedProductId])

  const selectedItem =
    items.find((item) => item.id === selectedProductId) ?? items[0]

  // Keep selected size valid for the active product
  useEffect(() => {
    if (!selectedItem) return
    setSelectedSize((prev) =>
      selectedItem.sizes_json.includes(prev)
        ? prev
        : (selectedItem.sizes_json[0] ?? 'One Size'),
    )
    setSubmittedDraft(null)
    setActiveOrder(null)
    setErrorMessage(null)
  }, [selectedItem?.id])

  if (!selectedItem) {
    return null
  }

  const summary = calculateCheckoutSummary({
    priceKes: selectedItem.price_kes,
    priceUsdCents: selectedItem.price_usd,
    rail,
    deliveryMethod,
  })

  const selectedAttribution = formatAttributionLabel({
    brandHandle: selectedItem.brandHandle,
    brandName: selectedItem.brandName,
    brandId: selectedItem.brand_id,
    stylistHandle: selectedItem.stylistHandle,
    stylistId: selectedItem.stylistId,
    allowStylistTagging: selectedItem.allow_stylist_tagging,
  })

  const isOutOfStock = selectedItem.stock_count <= 0

  const handleSelectItem = (item: CheckoutSheetItem) => {
    setSelectedProductId(item.id)
    setSelectedSize(item.sizes_json[0] ?? 'One Size')
    setSubmittedDraft(null)
    setActiveOrder(null)
    setErrorMessage(null)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setErrorMessage(null)

    if (isOutOfStock) {
      setErrorMessage('This piece is currently sold out.')
      return
    }

    const trimmedLocation = buyerLocation.trim()
    if (!trimmedLocation) {
      setErrorMessage(
        deliveryMethod === 'pickup_mtaani'
          ? 'Please choose or enter a Pickup Mtaani locker.'
          : 'Please enter your delivery address.',
      )
      return
    }

    let normalizedPhone: string
    try {
      normalizedPhone = normalizePhoneForRail(buyerPhone, rail)
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Enter a valid phone number.',
      )
      return
    }

    const draft: GuestCheckoutDraft = {
      productId: selectedItem.id,
      productSlug: selectedItem.slug,
      productTitle: selectedItem.title,
      brandId: selectedItem.brand_id,
      stylistId: selectedAttribution.isStylistAttributed
        ? (selectedItem.stylistId ?? null)
        : null,
      selectedSize,
      deliveryMethod,
      rail,
      currency: summary.currency,
      itemTotal: summary.itemTotal,
      deliveryFee: summary.deliveryFee,
      grandTotal: summary.grandTotal,
      buyerLocation: trimmedLocation,
      buyerPhone: buyerPhone.trim(),
      normalizedPhone,
    }

    try {
      setIsSubmitting(true)
      if (onSubmitCheckout) {
        await onSubmitCheckout(draft)
        setSubmittedDraft(draft)
        return
      }

      const resolvedVideoId = selectedItem.videoId ?? videoId ?? null
      const signature = JSON.stringify([
        draft.productId,
        draft.selectedSize,
        draft.deliveryMethod,
        draft.rail,
        draft.normalizedPhone,
        draft.buyerLocation,
        draft.stylistId,
        resolvedVideoId,
      ])

      if (!idempotencyRef.current || idempotencyRef.current.signature !== signature) {
        const generatedKey =
          typeof globalThis.crypto?.randomUUID === 'function'
            ? `chk_${globalThis.crypto.randomUUID()}`
            : `chk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
        idempotencyRef.current = { signature, key: generatedKey }
      }

      const response = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: draft.productId,
          selectedSize: draft.selectedSize,
          deliveryMethod: draft.deliveryMethod,
          rail: draft.rail,
          buyerPhone: draft.normalizedPhone,
          buyerLocation: draft.buyerLocation,
          idempotencyKey: idempotencyRef.current.key,
          stylistId: draft.stylistId,
          videoId: resolvedVideoId,
        }),
      })

      const data = (await response.json()) as Partial<ActiveCheckoutOrder> & {
        ok?: boolean
        error?: string
      }

      if (!response.ok || !data.ok || !data.orderRef || !data.trackingToken) {
        throw new Error(data.error || 'Could not initiate checkout.')
      }

      setActiveOrder({
        orderRef: data.orderRef,
        trackingToken: data.trackingToken,
        status: data.status ?? 'PENDING_PAY',
        rail: data.rail ?? draft.rail,
        grandTotal: data.grandTotal ?? draft.grandTotal,
        currency: data.currency ?? draft.currency,
        payeeName: data.payeeName ?? 'LOOMI ESCROW',
        checkoutUrl: data.checkoutUrl,
        accessCode: data.accessCode,
        provider: data.provider,
        canSimulate: Boolean(data.canSimulate),
        message: data.message ?? 'Check your M-Pesa phone to confirm payment',
      })
      setSubmittedDraft(draft)
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Could not prepare checkout. Please try again.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <>
      {/* Subtle Backdrop */}
      <div
        aria-hidden={!open}
        onClick={onClose}
        data-testid="checkout-sheet-backdrop"
        className={`fixed inset-0 z-40 bg-[#1C1528]/55 backdrop-blur-[3px] transition-opacity duration-300 ${
          open
            ? 'pointer-events-auto opacity-100'
            : 'pointer-events-none opacity-0'
        }`}
      />

      {/* Crisp White Phantom-Style 72dvh Bottom Sheet */}
      <section
        role="dialog"
        aria-modal="true"
        aria-hidden={!open}
        aria-label={`Checkout ${selectedItem.title}`}
        data-testid="checkout-sheet"
        className={`fixed inset-x-0 bottom-0 z-50 mx-auto flex h-[72dvh] w-full max-w-[430px] flex-col overflow-hidden rounded-t-[32px] border-t border-[#EAE7F2] bg-white font-sans text-[#1C1528] shadow-[0_-18px_50px_rgba(28,21,40,0.24)] transition-transform duration-300 ease-out ${
          open
            ? 'translate-y-0 pointer-events-auto'
            : 'translate-y-full pointer-events-none'
        }`}
      >
        {/* Drag Handle & Sheet Header */}
        <div className="z-10 flex shrink-0 flex-col border-b border-[#EAE7F2] bg-white px-5 pt-3.5 pb-4">
          <div className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-[#E6E2F0]" />
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#6D4AFF]">
                Escrow-Protected Checkout
              </p>
              <h2 className="mt-0.5 truncate py-0.5 font-display text-lg font-extrabold leading-[1.2] tracking-[-0.02em] text-[#1C1528]">
                {items.length > 1
                  ? `${items.length} Tagged Pieces in This Look`
                  : selectedItem.title}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close checkout sheet"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#EAE7F2] bg-[#F7F6FA] text-[#645E72] transition hover:bg-[#EEEBFA] hover:text-[#1C1528]"
            >
              <UilTimes className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Sheet Content */}
        {activeOrder ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-5">
            <StkStatusPoller
              orderRef={activeOrder.orderRef}
              trackingToken={activeOrder.trackingToken}
              initialStatus={activeOrder.status}
              rail={activeOrder.rail}
              grandTotal={activeOrder.grandTotal}
              currency={activeOrder.currency}
              payeeName={activeOrder.payeeName}
              checkoutUrl={activeOrder.checkoutUrl}
              provider={activeOrder.provider}
              canSimulate={activeOrder.canSimulate}
              message={activeOrder.message}
              onReset={() => {
                setActiveOrder(null)
                setSubmittedDraft(null)
                idempotencyRef.current = null
              }}
            />
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pt-3 pb-5"
          >
            <div className="space-y-4">
              {/* Tagged Item Cards */}
              <div className="space-y-2">
                {items.map((item) => {
                  const isSelected = item.id === selectedItem.id
                  const attribution = formatAttributionLabel({
                    brandHandle: item.brandHandle,
                    brandName: item.brandName,
                    brandId: item.brand_id,
                    stylistHandle: item.stylistHandle,
                    stylistId: item.stylistId,
                    allowStylistTagging: item.allow_stylist_tagging,
                  })
                  const cardSummary = calculateCheckoutSummary({
                    priceKes: item.price_kes,
                    priceUsdCents: item.price_usd,
                    rail,
                    deliveryMethod,
                  })

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectItem(item)}
                      aria-pressed={isSelected}
                      data-testid={`checkout-item-card-${item.slug}`}
                      className={`flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left transition ${
                        isSelected
                          ? 'border-[#1C1528] bg-[#F7F6FA]'
                          : 'border-[#EAE7F2] bg-white hover:border-[#D4CEE5]'
                      }`}
                    >
                      {item.image_url ? (
                        <img
                          src={item.image_url}
                          alt={item.title}
                          className="h-14 w-14 shrink-0 rounded-xl object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#EEEBFA] text-[#6D4AFF]">
                          <UilShoppingBag className="h-5 w-5" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="truncate text-[13.5px] font-semibold text-[#1C1528]">
                            {item.title}
                          </p>
                          <span className="shrink-0 font-mono text-[13px] font-semibold text-[#1C1528]">
                            {cardSummary.formattedItemTotal}
                          </span>
                        </div>
                        <p
                          data-testid={`attribution-${item.slug}`}
                          className="mt-0.5 truncate text-[11.5px] text-[#645E72]"
                        >
                          {attribution.label}
                        </p>
                        <p className="mt-1 text-[11px] font-medium text-[#645E72]">
                          {item.stock_count > 0
                            ? `${item.stock_count} in stock`
                            : 'Sold out'}
                        </p>
                      </div>
                    </button>
                  )
                })}
              </div>

              {/* Smooth Segmented Dual-Rail Toggle */}
              <div>
                <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                  Payment Rail
                </span>
                <div className="grid grid-cols-2 gap-1 rounded-full bg-[#F7F6FA] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRail('mpesa_kes')
                      setErrorMessage(null)
                      setSubmittedDraft(null)
                    }}
                    aria-pressed={rail === 'mpesa_kes'}
                    data-testid="rail-mpesa-kes"
                    className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                      rail === 'mpesa_kes'
                        ? 'bg-[#1C1528] text-white shadow-xs'
                        : 'text-[#645E72] hover:text-[#1C1528]'
                    }`}
                  >
                    <UilMobileAndroid className="h-3.5 w-3.5" />
                    <span>M-Pesa KES</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRail('card_usd')
                      setErrorMessage(null)
                      setSubmittedDraft(null)
                    }}
                    aria-pressed={rail === 'card_usd'}
                    data-testid="rail-card-usd"
                    className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold transition ${
                      rail === 'card_usd'
                        ? 'bg-[#1C1528] text-white shadow-xs'
                        : 'text-[#645E72] hover:text-[#1C1528]'
                    }`}
                  >
                    <UilCreditCard className="h-3.5 w-3.5" />
                    <span>Diaspora USD Card</span>
                  </button>
                </div>
              </div>

              {/* Deep Plum-Black #1C1528 Active Size Pills */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                    Select Size
                  </span>
                  <span className="truncate text-[11px] text-[#645E72]">
                    {selectedAttribution.label}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedItem.sizes_json.map((size) => {
                    const active = selectedSize === size
                    return (
                      <button
                        key={size}
                        type="button"
                        onClick={() => {
                          setSelectedSize(size)
                          setSubmittedDraft(null)
                        }}
                        aria-pressed={active}
                        data-testid={`size-pill-${size}`}
                        className={`min-w-[46px] rounded-full border px-4 py-1.5 text-xs font-semibold transition ${
                          active
                            ? 'border-[#1C1528] bg-[#1C1528] text-white'
                            : 'border-[#E6E2F0] bg-white text-[#1C1528] hover:border-[#6D4AFF]'
                        }`}
                      >
                        {size}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Delivery Method Selector */}
              <div>
                <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.1em] text-[#645E72]">
                  Delivery Method
                </span>
                <div className="space-y-1.5">
                  {DELIVERY_METHOD_OPTIONS.map((method) => {
                    const entry = DELIVERY_FEES[method]
                    const feeAmount =
                      rail === 'mpesa_kes' ? entry.mpesa_kes : entry.card_usd
                    const active = deliveryMethod === method

                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => {
                          setDeliveryMethod(method)
                          setSubmittedDraft(null)
                        }}
                        aria-pressed={active}
                        data-testid={`delivery-option-${method}`}
                        className={`flex w-full items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left transition ${
                          active
                            ? 'border-[#6D4AFF] bg-[#EEEBFA]/55'
                            : 'border-[#EAE7F2] bg-white hover:border-[#D4CEE5]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <UilTruck
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-[#6D4AFF]' : 'text-[#645E72]'
                            }`}
                          />
                          <div>
                            <p className="text-xs font-semibold text-[#1C1528]">
                              {entry.label}
                            </p>
                            <p className="text-[11px] text-[#645E72]">
                              {entry.eta}
                            </p>
                          </div>
                        </div>
                        <span className="font-mono text-xs font-semibold text-[#1C1528]">
                          {formatMoney(feeAmount, summary.currency)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Guest Checkout Inputs ONLY (zero signup, zero password) */}
              <div className="space-y-3 rounded-2xl border border-[#EAE7F2] bg-[#F7F6FA] p-3.5">
                <div>
                  <label
                    htmlFor="loomi-buyer-location"
                    className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#645E72]"
                  >
                    <UilMapMarker className="h-3.5 w-3.5 text-[#6D4AFF]" />
                    <span>
                      {deliveryMethod === 'pickup_mtaani'
                        ? 'Pickup Mtaani Locker'
                        : deliveryMethod === 'dhl_diaspora'
                          ? 'International Delivery Address'
                          : 'Nairobi Delivery Address'}
                    </span>
                  </label>
                  <input
                    id="loomi-buyer-location"
                    name="buyer_location"
                    type="text"
                    required
                    value={buyerLocation}
                    onChange={(e) => setBuyerLocation(e.target.value)}
                    placeholder={
                      deliveryMethod === 'pickup_mtaani'
                        ? 'e.g. Pickup Mtaani - Westlands Sarit'
                        : deliveryMethod === 'dhl_diaspora'
                          ? 'Street, City, Postal Code, Country'
                          : 'Estate, Street, Apartment / Gate note'
                    }
                    className="w-full rounded-xl border border-[#E6E2F0] bg-white px-3.5 py-2.5 text-sm text-[#1C1528] placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                  />
                  {deliveryMethod === 'pickup_mtaani' && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {LOCKER_SUGGESTIONS.map((locker) => (
                        <button
                          key={locker}
                          type="button"
                          onClick={() => setBuyerLocation(locker)}
                          className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                            buyerLocation === locker
                              ? 'border-[#6D4AFF] bg-[#EEEBFA] text-[#6D4AFF]'
                              : 'border-[#E6E2F0] bg-white text-[#645E72] hover:border-[#6D4AFF] hover:text-[#1C1528]'
                          }`}
                        >
                          {locker.replace('Pickup Mtaani - ', '')}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="loomi-buyer-phone"
                    className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#645E72]"
                  >
                    <UilPhone className="h-3.5 w-3.5 text-[#6D4AFF]" />
                    <span>
                      {rail === 'mpesa_kes'
                        ? 'M-Pesa Phone Number (Kenyan)'
                        : 'WhatsApp / SMS Phone (E.164)'}
                    </span>
                  </label>
                  <input
                    id="loomi-buyer-phone"
                    name="buyer_phone"
                    type="tel"
                    required
                    value={buyerPhone}
                    onChange={(e) => setBuyerPhone(e.target.value)}
                    placeholder={
                      rail === 'mpesa_kes'
                        ? '0712 345 678 or 254712345678'
                        : '+44 7700 900123 or +1 415 555 0100'
                    }
                    className="w-full rounded-xl border border-[#E6E2F0] bg-white px-3.5 py-2.5 font-mono text-sm text-[#1C1528] placeholder:font-sans placeholder:text-[#9690A6] focus:border-[#6D4AFF] focus:outline-none"
                  />
                  <p className="mt-1.5 flex items-center gap-1 text-[11px] text-[#645E72]">
                    <UilLock className="h-3 w-3 text-[#059669]" />
                    <span>Guest checkout only — no account required.</span>
                  </p>
                </div>
              </div>

              {/* Direct Settlement Trust Badge + Live Totals Breakdown */}
              <div
                data-testid="checkout-summary"
                className="space-y-3 rounded-2xl border border-[#DFD8F7] bg-[#EEEBFA]/45 p-3.5 text-xs"
              >
                <div className="flex items-center gap-3 rounded-xl border border-[#C9E7D9] bg-[#E8F5EF] p-2.5">
                  <EscrowProtectionBadgeSvg className="h-9 w-9 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-semibold text-[#059669]">
                      Direct Instant Settlement
                    </p>
                    <p className="text-[11px] text-[#1C4D3A]">
                      Payments settle directly to the merchant with instant SMS
                      tracking.
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 px-1">
                  <div className="flex justify-between text-[#575068]">
                    <span>Item ({selectedSize})</span>
                    <span
                      data-testid="summary-item-total"
                      className="font-mono font-medium text-[#1C1528]"
                    >
                      {summary.formattedItemTotal}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#575068]">
                    <span>{DELIVERY_FEES[deliveryMethod].label}</span>
                    <span
                      data-testid="summary-delivery-fee"
                      className="font-mono font-medium text-[#1C1528]"
                    >
                      {summary.formattedDeliveryFee}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-[#DFD8F7] pt-2 text-sm font-bold text-[#1C1528]">
                    <span>Total (Direct Settlement)</span>
                    <span
                      data-testid="summary-grand-total"
                      className="font-mono font-semibold text-[#1C1528]"
                    >
                      {summary.formattedGrandTotal}
                    </span>
                  </div>
                </div>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3.5 py-2.5 text-xs font-medium text-[#9F1239]"
                >
                  {errorMessage}
                </div>
              )}

              {submittedDraft && (
                <div
                  data-testid="checkout-draft-confirmation"
                  className="rounded-xl border border-[#C9E7D9] bg-[#E8F5EF] px-3.5 py-2.5 text-xs text-[#065F46]"
                >
                  <div className="flex items-center gap-1.5 font-semibold text-[#059669]">
                    <UilCheckCircle className="h-4 w-4 shrink-0" />
                    <span>Guest Checkout Ready ({submittedDraft.currency})</span>
                  </div>
                  <p className="mt-1 text-[#065F46]">
                    {submittedDraft.productTitle} (Size{' '}
                    {submittedDraft.selectedSize}) ·{' '}
                    <span className="font-mono">
                      {formatMoney(
                        submittedDraft.grandTotal,
                        submittedDraft.currency,
                      )}
                    </span>{' '}
                    to {submittedDraft.normalizedPhone} (
                    {submittedDraft.buyerLocation}).
                  </p>
                </div>
              )}
            </div>

            {/* Sticky Footer CTA — M-Pesa Emerald #059669 */}
            <div className="mt-4 shrink-0 border-t border-[#EAE7F2] pt-3.5">
              <button
                type="submit"
                disabled={isOutOfStock || isSubmitting}
                data-testid="checkout-submit-btn"
                className="flex w-full items-center justify-center gap-2 rounded-full bg-[#059669] px-5 py-3.5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(5,150,105,0.28)] transition hover:bg-[#047857] active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-[#EAE7F2] disabled:text-[#645E72] disabled:shadow-none"
              >
                <UilShieldCheck className="h-4 w-4" />
                <span>
                  {isOutOfStock
                    ? 'Sold Out'
                    : isSubmitting
                      ? 'Preparing Checkout...'
                      : rail === 'mpesa_kes'
                        ? `Confirm Payment via M-Pesa · ${summary.formattedGrandTotal}`
                        : `Confirm Card Payment · ${summary.formattedGrandTotal}`}
                </span>
              </button>
            </div>
          </form>
        )}
      </section>
    </>
  )
}
