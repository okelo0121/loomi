import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import {
  UilBox,
  UilCheckCircle,
  UilExternalLinkAlt,
  UilStore,
  UilSync,
} from '@/components/Icons'
import type { StorePlatform } from '@/db/schema'
import { formatMoney } from '@/lib/lookbook-helpers'

export interface CreatorCatalogProductItem {
  id: string
  slug: string
  title: string
  price_kes: number
  price_usd: number
  sizes_json: string[]
  stock_count: number
  image_url?: string | null
  store_connection_id?: string | null
  external_product_id?: string | null
  storePlatform?: StorePlatform | null
}

interface CreatorCatalogSectionProps {
  products: CreatorCatalogProductItem[]
  loading?: boolean
  hasConnectedStore?: boolean
  syncing?: boolean
  syncFeedback?: { type: 'success' | 'error'; message: string } | null
  onSyncNow?: () => void
}

export function CreatorCatalogSection({
  products,
  loading = false,
  hasConnectedStore = false,
  syncing = false,
  syncFeedback = null,
  onSyncNow,
}: CreatorCatalogSectionProps) {
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null)

  const handleCopyLink = async (slug: string) => {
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

  return (
    <section
      data-testid="my-catalog-section"
      className="rounded-[28px] border border-[#EAE7F2] bg-white p-6 sm:p-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#EEEBFA] text-[#6D4AFF]">
            <UilStore className="h-5 w-5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-extrabold leading-[1.08] tracking-[-0.03em] text-[#1C1528]">
                My Catalog &amp; Synced Store Products
              </h2>
              <span className="rounded-full bg-[#F7F6FA] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#645E72]">
                {products.length}{' '}
                {products.length === 1 ? 'product' : 'products'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#645E72]">
              Every synced or native product gets an instant{' '}
              <span className="font-mono text-[#1C1528]">/buy/:slug</span>{' '}
              checkout link for Instagram, TikTok, and WhatsApp.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasConnectedStore && onSyncNow ? (
            <button
              type="button"
              disabled={syncing}
              onClick={onSyncNow}
              data-testid="my-catalog-sync-now-btn"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#6D4AFF] px-4 py-2 text-xs font-semibold text-white shadow-[0_8px_20px_rgba(109,74,255,0.24)] transition hover:bg-[#5B38EE] disabled:opacity-45"
            >
              <UilSync className="h-3.5 w-3.5" />
              <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
            </button>
          ) : (
            <Link
              to="/studio/settings"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-4 py-2 text-xs font-semibold text-[#6D4AFF] transition hover:bg-[#E4DDF8]"
            >
              <UilSync className="h-3.5 w-3.5" />
              <span>Connect Shopify Store</span>
            </Link>
          )}
        </div>
      </div>

      {syncFeedback && (
        <div
          role="status"
          className={`mt-4 flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-xs ${
            syncFeedback.type === 'success'
              ? 'border-[#C9E7D9] bg-[#E8F5EF] text-[#065F46]'
              : 'border-[#FECDD3] bg-[#FFF1F2] text-[#9F1239]'
          }`}
        >
          <UilCheckCircle className="h-4 w-4 shrink-0" />
          <span>{syncFeedback.message}</span>
        </div>
      )}

      {loading ? (
        <div className="mt-5 rounded-2xl bg-[#F7F6FA] px-4 py-8 text-center text-xs text-[#645E72]">
          Loading your catalog...
        </div>
      ) : products.length === 0 ? (
        <div className="mt-5 rounded-2xl border border-dashed border-[#DFD8F7] bg-[#F7F6FA] px-5 py-8 text-center">
          <p className="text-sm font-semibold text-[#1C1528]">
            No products in your catalog yet
          </p>
          <p className="mt-1 text-xs text-[#645E72]">
            Connect your Shopify store in Settings to auto-import products, or
            add an SKU directly in the Tagging Studio.
          </p>
        </div>
      ) : (
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {products.map((product) => {
            const isSynced = Boolean(product.store_connection_id)
            const syncedLabel =
              product.storePlatform === 'woocommerce'
                ? 'Synced from WooCommerce'
                : 'Synced from Shopify'

            return (
              <article
                key={product.id}
                data-testid={`catalog-product-${product.slug}`}
                className="flex flex-col justify-between overflow-hidden rounded-[22px] border border-[#EAE7F2] bg-[#F7F6FA] transition hover:border-[#D4CEE5] hover:bg-white"
              >
                <div>
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#EEEBFA]">
                    {product.image_url ? (
                      <img
                        src={product.image_url}
                        alt={product.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[#8B7FB8]">
                        <UilBox className="h-8 w-8" />
                        <span className="font-mono text-[10px] uppercase tracking-wider">
                          No image
                        </span>
                      </div>
                    )}

                    <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
                      {isSynced && (
                        <span
                          data-testid={`catalog-synced-badge-${product.slug}`}
                          className="inline-flex items-center gap-1 rounded-full border border-[#C9E7D9] bg-[#E8F5EF]/95 px-2.5 py-0.5 text-[10px] font-semibold text-[#059669] backdrop-blur-xs"
                        >
                          <UilSync className="h-2.5 w-2.5" />
                          <span>{syncedLabel}</span>
                        </span>
                      )}
                    </div>

                    <span
                      className={`absolute bottom-3 right-3 rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold backdrop-blur-xs ${
                        product.stock_count > 0
                          ? 'bg-[#1C1528]/85 text-white'
                          : 'bg-[#9F1239]/90 text-white'
                      }`}
                    >
                      {product.stock_count > 0
                        ? `${product.stock_count} in stock`
                        : 'Out of stock'}
                    </span>
                  </div>

                  <div className="p-4">
                    <h3 className="line-clamp-1 text-sm font-bold text-[#1C1528]">
                      {product.title}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-xs">
                      <span className="font-semibold text-[#1C1528]">
                        {formatMoney(product.price_kes, 'KES')}
                      </span>
                      <span className="text-[#645E72]">
                        / {formatMoney(product.price_usd, 'USD')}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[10.5px] text-[#645E72]">
                      /buy/{product.slug}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 border-t border-[#EAE7F2] bg-white/80 px-3.5 py-3">
                  <button
                    type="button"
                    onClick={() => handleCopyLink(product.slug)}
                    data-testid={`catalog-copy-link-${product.slug}`}
                    className="flex-1 rounded-full border border-[#DFD8F7] bg-[#EEEBFA] px-3 py-1.5 text-[11px] font-semibold text-[#6D4AFF] transition hover:border-[#6D4AFF] hover:bg-[#E4DDF8]"
                  >
                    {copiedSlug === product.slug
                      ? 'Copied!'
                      : 'Copy /buy/:slug'}
                  </button>
                  <Link
                    to="/buy/$slug"
                    params={{ slug: product.slug }}
                    data-testid={`catalog-preview-checkout-${product.slug}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#1C1528] px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#2F2442]"
                  >
                    <span>Preview Checkout ↗</span>
                    <UilExternalLinkAlt className="hidden h-3 w-3" />
                  </Link>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
