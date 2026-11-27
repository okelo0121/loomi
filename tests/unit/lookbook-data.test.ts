import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckoutSheet } from '@/components/CheckoutSheet'
import { VideoLookbook } from '@/components/VideoLookbook'
import { createTestDb } from '@/db'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import { DELIVERY_FEES } from '@/lib/business-rules'
import {
  calculateCheckoutSummary,
  formatAttributionLabel,
  formatBrandName,
  formatMoney,
  getCreatorInitials,
  normalizeHandle,
  type CheckoutSheetItem,
} from '@/lib/lookbook-helpers'
import {
  queryLookbookByHandle,
  queryProductBySlug,
} from '@/server/lookbook.server'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

describe('Phase 2 helpers: handles, attribution, money & dual-rail summaries', () => {
  it('normalizes handles and formats brand display names and initials', () => {
    expect(normalizeHandle('@Amara')).toBe('amara')
    expect(normalizeHandle('  @@Zuri_Atelier  ')).toBe('zuri_atelier')
    expect(normalizeHandle('nairobi_drip')).toBe('nairobi_drip')

    expect(formatBrandName('kawangware_studio')).toBe('Kawangware Studio')
    expect(formatBrandName('@zuri_atelier')).toBe('Zuri Atelier')
    expect(formatBrandName('mila_official')).toBe('Mila Official')

    expect(getCreatorInitials('kawangware_studio')).toBe('KS')
    expect(getCreatorInitials('amara')).toBe('AM')
  })

  it('computes brand vs stylist attribution and enforces allow_stylist_tagging=false', () => {
    const stylistAttributed = formatAttributionLabel({
      brandHandle: 'kawangware_studio',
      brandId: SEED_IDS.creators.kawangwareStudio,
      stylistHandle: '@amara',
      stylistId: SEED_IDS.creators.amara,
      allowStylistTagging: true,
    })
    expect(stylistAttributed.isStylistAttributed).toBe(true)
    expect(stylistAttributed.label).toBe(
      'Fulfilled by Kawangware Studio · Styled by @amara',
    )

    const directBrand = formatAttributionLabel({
      brandHandle: 'zuri_atelier',
      brandId: SEED_IDS.creators.zuriAtelier,
      stylistHandle: 'zuri_atelier',
      stylistId: SEED_IDS.creators.zuriAtelier,
      allowStylistTagging: true,
    })
    expect(directBrand.isStylistAttributed).toBe(false)
    expect(directBrand.label).toBe('Fulfilled by Zuri Atelier')

    const disallowedTagging = formatAttributionLabel({
      brandHandle: 'zuri_atelier',
      brandId: SEED_IDS.creators.zuriAtelier,
      stylistHandle: 'amara',
      stylistId: SEED_IDS.creators.amara,
      allowStylistTagging: false,
    })
    expect(disallowedTagging.isStylistAttributed).toBe(false)
    expect(disallowedTagging.label).toBe('Fulfilled by Zuri Atelier')
  })

  it('formats KES & USD money and calculates dual-rail checkout summaries matching DELIVERY_FEES', () => {
    expect(formatMoney(4500, 'KES')).toBe('KES 4,500')
    expect(formatMoney(3500, 'USD')).toBe('$35.00')

    const kesLocker = calculateCheckoutSummary({
      priceKes: 4500,
      priceUsdCents: 3500,
      rail: 'mpesa_kes',
      deliveryMethod: 'pickup_mtaani',
    })
    expect(kesLocker).toEqual({
      currency: 'KES',
      itemTotal: 4500,
      deliveryFee: DELIVERY_FEES.pickup_mtaani.mpesa_kes,
      grandTotal: 4700,
      formattedItemTotal: 'KES 4,500',
      formattedDeliveryFee: 'KES 200',
      formattedGrandTotal: 'KES 4,700',
    })

    const kesRider = calculateCheckoutSummary({
      priceKes: 4500,
      priceUsdCents: 3500,
      rail: 'mpesa_kes',
      deliveryMethod: 'same_day_rider',
    })
    expect(kesRider.deliveryFee).toBe(DELIVERY_FEES.same_day_rider.mpesa_kes)
    expect(kesRider.grandTotal).toBe(4950)

    const usdDiaspora = calculateCheckoutSummary({
      priceKes: 4500,
      priceUsdCents: 3500,
      rail: 'card_usd',
      deliveryMethod: 'dhl_diaspora',
    })
    expect(usdDiaspora).toEqual({
      currency: 'USD',
      itemTotal: 3500,
      deliveryFee: DELIVERY_FEES.dhl_diaspora.card_usd,
      grandTotal: 7000,
      formattedItemTotal: '$35.00',
      formattedDeliveryFee: '$35.00',
      formattedGrandTotal: '$70.00',
    })
  })
})

describe('Phase 2 DB loaders: queryLookbookByHandle & queryProductBySlug', () => {
  it('loads @amara and amara identically with tagged products across partner brands', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const withAt = await queryLookbookByHandle(db, '@Amara')
    const withoutAt = await queryLookbookByHandle(db, 'amara')

    expect(withAt).not.toBeNull()
    expect(withAt).toEqual(withoutAt)
    expect(withAt?.creator.handle).toBe('amara')
    expect(withAt?.videos).toHaveLength(2)

    const firstVideo = withAt!.videos[0]
    expect(firstVideo.tags).toHaveLength(2)
    expect(firstVideo.tags.map((t) => t.slug)).toEqual([
      'maasai-shuka-denim-jacket',
      'zuri-kiondo-silk-slip',
    ])

    const denimAttribution = formatAttributionLabel({
      brandHandle: firstVideo.tags[0].brandHandle,
      brandName: firstVideo.tags[0].brandName,
      brandId: firstVideo.tags[0].brand_id,
      stylistHandle: withAt!.creator.handle,
      stylistId: withAt!.creator.id,
      allowStylistTagging: firstVideo.tags[0].allow_stylist_tagging,
    })
    expect(denimAttribution.label).toBe(
      'Fulfilled by Kawangware Studio · Styled by @amara',
    )

    const secondVideo = withAt!.videos[1]
    expect(secondVideo.tags).toHaveLength(1)
    expect(secondVideo.tags[0].slug).toBe('nairobi-sun-linen-set')
  })

  it('loads direct brand lookbook (zuri_atelier), 0-video creator (nairobi_drip), and null for unknown handle', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const zuri = await queryLookbookByHandle(db, 'zuri_atelier')
    expect(zuri).not.toBeNull()
    expect(zuri!.videos).toHaveLength(1)
    const vaultProduct = zuri!.videos[0].tags[0]
    expect(vaultProduct.slug).toBe('zuri-vault-trench-coat')
    expect(vaultProduct.allow_stylist_tagging).toBe(false)
    expect(
      formatAttributionLabel({
        brandHandle: vaultProduct.brandHandle,
        brandId: vaultProduct.brand_id,
        stylistHandle: zuri!.creator.handle,
        stylistId: zuri!.creator.id,
        allowStylistTagging: vaultProduct.allow_stylist_tagging,
      }).label,
    ).toBe('Fulfilled by Zuri Atelier')

    const drip = await queryLookbookByHandle(db, '@nairobi_drip')
    expect(drip).not.toBeNull()
    expect(drip!.creator.handle).toBe('nairobi_drip')
    expect(drip!.videos).toEqual([])

    const missing = await queryLookbookByHandle(db, '@does_not_exist_999')
    expect(missing).toBeNull()
  })

  it('loads /buy/:slug product data, resolves optional stylist/video attribution, and blocks disallowed stylist tagging', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const directBuy = await queryProductBySlug(db, 'maasai-shuka-denim-jacket')
    expect(directBuy).not.toBeNull()
    expect(directBuy!.product.title).toBe('Maasai Shuka Panel Denim Jacket')
    expect(directBuy!.product.sizes_json).toEqual(['S', 'M', 'L', 'XL'])
    expect(directBuy!.product.stock_count).toBe(8)
    expect(directBuy!.brand.handle).toBe('kawangware_studio')
    expect(directBuy!.stylist).toBeNull()

    const viaStylistHandle = await queryProductBySlug(
      db,
      'maasai-shuka-denim-jacket',
      { stylistHandle: '@amara' },
    )
    expect(viaStylistHandle?.stylist?.handle).toBe('amara')

    const viaVideoId = await queryProductBySlug(
      db,
      'maasai-shuka-denim-jacket',
      { videoId: SEED_IDS.videos.amaraLook1 },
    )
    expect(viaVideoId?.stylist?.handle).toBe('amara')
    expect(viaVideoId?.videoId).toBe(SEED_IDS.videos.amaraLook1)

    // Product with allow_stylist_tagging = false ignores ?stylist=amara
    const blockedStylist = await queryProductBySlug(
      db,
      'zuri-vault-trench-coat',
      { stylistHandle: 'amara', videoId: SEED_IDS.videos.amaraLook1 },
    )
    expect(blockedStylist?.product.allow_stylist_tagging).toBe(false)
    expect(blockedStylist?.stylist).toBeNull()

    // Video UUID that exists but does NOT tag this product must not credit stylist or videoId
    const unrelatedVideoParam = await queryProductBySlug(
      db,
      'maasai-shuka-denim-jacket',
      { videoId: SEED_IDS.videos.amaraLook2 },
    )
    expect(unrelatedVideoParam?.videoId).toBeNull()
    expect(unrelatedVideoParam?.stylist).toBeNull()

    // Non-UUID videoId query does not crash PostgreSQL UUID column lookup
    const invalidVideoParam = await queryProductBySlug(
      db,
      'maasai-shuka-denim-jacket',
      { videoId: 'not-a-uuid', stylistHandle: 'amara' },
    )
    expect(invalidVideoParam?.videoId).toBeNull()
    expect(invalidVideoParam?.stylist?.handle).toBe('amara')

    const unknownSlug = await queryProductBySlug(db, 'nonexistent-drop-slug')
    expect(unknownSlug).toBeNull()
  })
})

describe('Phase 2 component SSR rendering: VideoLookbook & CheckoutSheet', () => {
  it('renders VideoLookbook with 9:16 vertical player, WebView attributes, avatar/initials, fit_note, Shop Look pill, and empty state', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const amaraData = await queryLookbookByHandle(db, 'amara')
    expect(amaraData).not.toBeNull()

    const html = renderToStaticMarkup(
      createElement(VideoLookbook, {
        creator: amaraData!.creator,
        videos: amaraData!.videos,
        onOpenShopLook: () => {},
      }),
    )

    expect(html).toContain('h-[100dvh]')
    expect(html).toContain('aspect-[9/16]')
    expect(html).toContain('snap-y snap-mandatory')
    expect(html).toContain('playsInline')
    expect(html).toContain('webkit-playsinline="true"')
    expect(html).toContain('@amara')
    expect(html).toContain('effortless Nairobi-to-London layering')
    expect(html).toContain('Shop Look')
    expect(html).toContain('2 items')

    // Fallback initials avatar when avatar_url is null
    const noAvatarHtml = renderToStaticMarkup(
      createElement(VideoLookbook, {
        creator: { ...amaraData!.creator, avatar_url: null },
        videos: amaraData!.videos,
        onOpenShopLook: () => {},
      }),
    )
    expect(noAvatarHtml).toContain('>AM<')

    // Empty-state UI for creator with 0 videos (@nairobi_drip)
    const dripData = await queryLookbookByHandle(db, 'nairobi_drip')
    const emptyHtml = renderToStaticMarkup(
      createElement(VideoLookbook, {
        creator: dripData!.creator,
        videos: dripData!.videos,
        onOpenShopLook: () => {},
      }),
    )
    expect(emptyHtml).toContain('No lookbook reels yet')
    expect(emptyHtml).toContain('@nairobi_drip')
  })

  it('renders CheckoutSheet with 72dvh dialog, attribution, size pills, delivery options, dual-rail toggle, and guest-only inputs', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const amaraData = await queryLookbookByHandle(db, 'amara')
    const items: CheckoutSheetItem[] = amaraData!.videos[0].tags.map((tag) => ({
      ...tag,
      stylistId: amaraData!.creator.id,
      stylistHandle: amaraData!.creator.handle,
    }))

    const sheetHtml = renderToStaticMarkup(
      createElement(CheckoutSheet, {
        open: true,
        onClose: () => {},
        items,
        initialSelectedProductId: items[0].id,
      }),
    )

    expect(sheetHtml).toContain('role="dialog"')
    expect(sheetHtml).toContain('aria-modal="true"')
    expect(sheetHtml).toContain('h-[72dvh]')
    expect(sheetHtml).toContain(
      'Fulfilled by Kawangware Studio · Styled by @amara',
    )
    expect(sheetHtml).toContain('Fulfilled by Zuri Atelier · Styled by @amara')
    expect(sheetHtml).toContain('size-pill-S')
    expect(sheetHtml).toContain('size-pill-M')
    expect(sheetHtml).toContain('size-pill-L')
    expect(sheetHtml).toContain('size-pill-XL')
    expect(sheetHtml).toContain('Pickup Mtaani Locker')
    expect(sheetHtml).toContain('Same-Day Rider')
    expect(sheetHtml).toContain('DHL Diaspora')
    expect(sheetHtml).toContain('M-Pesa KES')
    expect(sheetHtml).toContain('Diaspora USD Card')
    expect(sheetHtml).toContain('KES 4,500')
    expect(sheetHtml).toContain('KES 200')
    expect(sheetHtml).toContain('KES 4,700')
    expect(sheetHtml).toContain('name="buyer_location"')
    expect(sheetHtml).toContain('name="buyer_phone"')

    // Zero buyer signup / password creation fields
    expect(sheetHtml).not.toContain('type="password"')
    expect(sheetHtml.toLowerCase()).not.toContain('create account')
    expect(sheetHtml.toLowerCase()).not.toContain('sign up')
  })

  it('falls back to One Size on SSR when sizes_json is empty, formats empty-state role both as Brand & Stylist, and disables 0-tag Shop Look pill', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const amaraData = await queryLookbookByHandle(db, 'amara')
    const emptySizesItem: CheckoutSheetItem = {
      ...amaraData!.videos[0].tags[0],
      sizes_json: [],
      stylistId: amaraData!.creator.id,
      stylistHandle: amaraData!.creator.handle,
    }

    const oneSizeHtml = renderToStaticMarkup(
      createElement(CheckoutSheet, {
        open: true,
        onClose: () => {},
        items: [emptySizesItem],
        initialSelectedProductId: emptySizesItem.id,
      }),
    )
    expect(oneSizeHtml).toContain('Item (One Size)')
    expect(oneSizeHtml).not.toContain('Item (M)')

    const milaData = await queryLookbookByHandle(db, 'mila_official')
    expect(milaData).not.toBeNull()
    expect(milaData!.creator.role).toBe('both')

    const emptyBothHtml = renderToStaticMarkup(
      createElement(VideoLookbook, {
        creator: milaData!.creator,
        videos: [],
        onOpenShopLook: () => {},
      }),
    )
    expect(emptyBothHtml).toContain('Brand &amp; Stylist')
    expect(emptyBothHtml).toContain('No lookbook reels yet')

    const zeroTagVideo = {
      ...milaData!.videos[0],
      tags: [],
    }
    const zeroTagHtml = renderToStaticMarkup(
      createElement(VideoLookbook, {
        creator: milaData!.creator,
        videos: [zeroTagVideo],
        onOpenShopLook: () => {},
      }),
    )
    expect(zeroTagHtml).toContain('disabled=""')
    expect(zeroTagHtml).toContain('No items tagged yet')
    expect(zeroTagHtml).not.toContain('>Shop Look<')
  })
})
