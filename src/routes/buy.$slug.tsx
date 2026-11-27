import { createFileRoute, Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { CheckoutSheet } from '@/components/CheckoutSheet'
import { UilShieldCheck, UilShoppingBag } from '@/components/Icons'
import {
  formatAttributionLabel,
  formatMoney,
  type CheckoutSheetItem,
} from '@/lib/lookbook-helpers'
import { getProductBuyDataFn } from '@/server/lookbook'

interface BuySearchParams {
  stylist?: string
  video?: string
}

export const Route = createFileRoute('/buy/$slug')({
  validateSearch: (search: Record<string, unknown>): BuySearchParams => ({
    stylist:
      typeof search.stylist === 'string' && search.stylist.trim().length > 0
        ? search.stylist.trim()
        : undefined,
    video:
      typeof search.video === 'string' && search.video.trim().length > 0
        ? search.video.trim()
        : undefined,
  }),
  loaderDeps: ({ search }) => ({
    stylist: search.stylist,
    video: search.video,
  }),
  loader: ({ params, deps }) =>
    getProductBuyDataFn({
      data: {
        slug: params.slug,
        stylist: deps.stylist,
        video: deps.video,
      },
    }),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `${loaderData.product.title} — Loomi`
          : 'Product Checkout — Loomi',
      },
    ],
  }),
  component: BuyProductPage,
  notFoundComponent: ProductNotFound,
})

function BuyProductPage() {
  const data = Route.useLoaderData()
  const [sheetOpen, setSheetOpen] = useState(true)

  const item: CheckoutSheetItem = useMemo(
    () => ({
      ...data.product,
      stylistId: data.stylist?.id ?? null,
      stylistHandle: data.stylist?.handle ?? null,
      videoId: data.videoId ?? null,
    }),
    [data.product, data.stylist?.handle, data.stylist?.id, data.videoId],
  )

  const attribution = formatAttributionLabel({
    brandHandle: data.brand.handle,
    brandName: data.brand.displayName,
    brandId: data.brand.id,
    stylistHandle: data.stylist?.handle,
    stylistId: data.stylist?.id,
    allowStylistTagging: data.product.allow_stylist_tagging,
  })

  return (
    <main className="min-h-[100dvh] w-full bg-[#09090B] text-white">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[430px] flex-col justify-between">
        {/* Product Backdrop */}
        <div className="relative flex flex-1 flex-col justify-between overflow-hidden">
          {data.product.image_url ? (
            <img
              src={data.product.image_url}
              alt={data.product.title}
              className="absolute inset-0 h-full w-full object-cover opacity-70"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-b from-neutral-800 to-[#09090B]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-[#09090B]/65 via-transparent to-[#09090B]/90" />

          <header className="relative z-10 flex items-center justify-between px-4 pt-5">
            <Link
              to="/$handle"
              params={{
                handle: `@${data.stylist?.handle ?? data.brand.handle}`,
              }}
              className="rounded-full bg-black/45 px-3.5 py-1.5 text-xs font-medium text-white backdrop-blur-md transition hover:bg-black/65"
            >
              @{data.stylist?.handle ?? data.brand.handle}
            </Link>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md">
              <UilShieldCheck className="h-3.5 w-3.5 text-[#059669]" />
              <span>Direct Drop</span>
            </span>
          </header>

          <section className="relative z-10 space-y-3 px-5 pb-10">
            <p className="inline-flex items-center rounded-full bg-black/50 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md">
              {attribution.label}
            </p>
            <h1 className="font-display text-2xl font-extrabold leading-[1.05] tracking-[-0.035em] text-white">
              {data.product.title}
            </h1>
            <div className="flex items-center gap-3 font-mono text-sm">
              <span className="font-semibold text-white">
                {formatMoney(data.product.price_kes, 'KES')}
              </span>
              <span className="text-white/40">·</span>
              <span className="text-white/80">
                {formatMoney(data.product.price_usd, 'USD')}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              data-testid="reopen-checkout-btn"
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-full bg-white px-5 py-3.5 text-sm font-semibold text-[#141413] shadow-xl transition hover:bg-[#FAF9F6]"
            >
              <UilShoppingBag className="h-4 w-4" />
              <span>Buy Now</span>
            </button>
          </section>
        </div>

        {/* Immediately open 72dvh CheckoutSheet with single product pre-selected */}
        <CheckoutSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          items={[item]}
          initialSelectedProductId={data.product.id}
          videoId={data.videoId ?? null}
        />
      </div>
    </main>
  )
}

function ProductNotFound() {
  return (
    <main
      data-testid="product-not-found"
      className="mx-auto flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[#FAF9F6] px-6 text-center text-[#141413]"
    >
      <div className="w-full max-w-md rounded-3xl border border-[#E5E2DC] bg-white p-8">
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#6B6862]">
          404 · Product Not Found
        </p>
        <h1 className="mt-2 font-display text-3xl font-extrabold leading-[1.05] tracking-[-0.035em] text-[#141413]">
          Drop link unavailable
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#6B6862]">
          We couldn&apos;t find this Loomi product slug. Check the link or
          browse a creator lookbook.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            to="/$handle"
            params={{ handle: '@amara' }}
            className="rounded-full bg-[#141413] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#2A2926]"
          >
            Browse @amara
          </Link>
          <Link
            to="/"
            className="rounded-full border border-[#E5E2DC] bg-white px-5 py-2.5 text-xs font-semibold text-[#141413] transition hover:bg-[#F3F1EC]"
          >
            Go Home
          </Link>
        </div>
      </div>
    </main>
  )
}
