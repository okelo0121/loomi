import { and, eq, like } from 'drizzle-orm'
import { calculateOrderSplits, getCurrencyForRail, getDeliveryFee } from '@/lib/business-rules'
import { ensureDatabaseSchema } from './bootstrap'
import type { LoomiDb } from './index'
import {
  creators,
  ledger_entries,
  orders,
  products,
  video_tags,
  videos,
  type NewCreator,
  type NewLedgerEntry,
  type NewOrder,
  type NewProduct,
  type NewVideo,
  type NewVideoTag,
} from './schema'

export const SEED_IDS = {
  creators: {
    kawangwareStudio: '10000000-0000-4000-8000-000000000001',
    zuriAtelier: '10000000-0000-4000-8000-000000000002',
    amara: '10000000-0000-4000-8000-000000000003',
    nairobiDrip: '10000000-0000-4000-8000-000000000004',
    milaOfficial: '10000000-0000-4000-8000-000000000005',
  },
  products: {
    maasaiDenimJacket: '20000000-0000-4000-8000-000000000001',
    nairobiLinenSet: '20000000-0000-4000-8000-000000000002',
    zuriSilkSlip: '20000000-0000-4000-8000-000000000003',
    zuriVaultCoat: '20000000-0000-4000-8000-000000000004',
    milaKnitCardigan: '20000000-0000-4000-8000-000000000005',
  },
  videos: {
    amaraLook1: '30000000-0000-4000-8000-000000000001',
    amaraLook2: '30000000-0000-4000-8000-000000000002',
    zuriAtelierLook: '30000000-0000-4000-8000-000000000003',
    milaLook: '30000000-0000-4000-8000-000000000004',
  },
  videoTags: {
    amaraDenimTag: '40000000-0000-4000-8000-000000000001',
    amaraSilkTag: '40000000-0000-4000-8000-000000000002',
    amaraLinenTag: '40000000-0000-4000-8000-000000000003',
    zuriVaultTag: '40000000-0000-4000-8000-000000000004',
    milaCardiganTag: '40000000-0000-4000-8000-000000000005',
  },
  orders: {
    escrowOrder: '50000000-0000-4000-8000-000000000001',
    deliveredOrder: '50000000-0000-4000-8000-000000000002',
    releasedDiasporaOrder: '50000000-0000-4000-8000-000000000003',
  },
} as const

export async function seedDatabase(db: LoomiDb): Promise<void> {
  await ensureDatabaseSchema(db)

  const seedCreators: NewCreator[] = [
    {
      id: SEED_IDS.creators.kawangwareStudio,
      handle: 'kawangware_studio',
      phone: '254712345601',
      email: 'ops@kawangwarestudio.ke',
      role: 'brand',
      payout_method: 'mpesa',
      payout_destination: '254712345601',
      pickup_locker_id: 'PM-WESTLANDS-04',
      fit_note: 'Boxy Nairobi streetwear cuts — true to size.',
      avatar_url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=240&q=80',
    },
    {
      id: SEED_IDS.creators.zuriAtelier,
      handle: 'zuri_atelier',
      phone: '254722345602',
      email: 'studio@zuriatelier.ke',
      role: 'brand',
      payout_method: 'bank',
      payout_destination: 'KCB:1104892301',
      pickup_locker_id: 'PM-KILIMANI-02',
      fit_note: 'Tailored Kilimani resort silhouettes. Size up if between sizes.',
      avatar_url: 'https://images.unsplash.com/photo-1531746020798-e6953c6e8e04?w=240&q=80',
    },
    {
      id: SEED_IDS.creators.amara,
      handle: 'amara',
      phone: '254733345603',
      email: 'amara@loomi.shop',
      role: 'stylist',
      payout_method: 'mpesa',
      payout_destination: '254733345603',
      pickup_locker_id: 'PM-CBD-01',
      fit_note: '5\'7" wearing M — effortless Nairobi-to-London layering.',
      avatar_url: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=240&q=80',
    },
    {
      id: SEED_IDS.creators.nairobiDrip,
      handle: 'nairobi_drip',
      phone: '254744345604',
      email: 'drip@loomi.shop',
      role: 'stylist',
      payout_method: 'usdc',
      payout_destination: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      pickup_locker_id: 'PM-SARIT-07',
      fit_note: '5\'10" wearing L for relaxed drape.',
      avatar_url: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=240&q=80',
    },
    {
      id: SEED_IDS.creators.milaOfficial,
      handle: 'mila_official',
      phone: '254755345605',
      email: 'mila@loomi.shop',
      role: 'both',
      payout_method: 'mpesa',
      payout_destination: '254755345605',
      pickup_locker_id: 'PM-YAYA-03',
      fit_note: 'Hand-loomed knits & curated local edits. Wearing S/M.',
      avatar_url: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=240&q=80',
    },
  ]

  await db.insert(creators).values(seedCreators).onConflictDoNothing()

  const seedProducts: NewProduct[] = [
    {
      id: SEED_IDS.products.maasaiDenimJacket,
      brand_id: SEED_IDS.creators.kawangwareStudio,
      slug: 'maasai-shuka-denim-jacket',
      title: 'Maasai Shuka Panel Denim Jacket',
      price_kes: 4500,
      price_usd: 3500,
      sizes_json: ['S', 'M', 'L', 'XL'],
      stock_count: 8,
      allow_stylist_tagging: true,
      stylist_commission_pct: 12,
      image_url: '/images/maasai-denim.jpg',
    },
    {
      id: SEED_IDS.products.nairobiLinenSet,
      brand_id: SEED_IDS.creators.kawangwareStudio,
      slug: 'nairobi-sun-linen-set',
      title: 'Nairobi Sun Two-Piece Linen Set',
      price_kes: 3800,
      price_usd: 3000,
      sizes_json: ['XS', 'S', 'M', 'L'],
      stock_count: 5,
      allow_stylist_tagging: true,
      stylist_commission_pct: 10,
      image_url: '/images/kawangware-street.jpg',
    },
    {
      id: SEED_IDS.products.zuriSilkSlip,
      brand_id: SEED_IDS.creators.zuriAtelier,
      slug: 'zuri-kiondo-silk-slip',
      title: 'Zuri Sunset Silk Slip Dress',
      price_kes: 5200,
      price_usd: 4200,
      sizes_json: ['XS', 'S', 'M', 'L'],
      stock_count: 6,
      allow_stylist_tagging: true,
      stylist_commission_pct: 15,
      image_url: '/images/zuri-slip.jpg',
    },
    {
      id: SEED_IDS.products.zuriVaultCoat,
      brand_id: SEED_IDS.creators.zuriAtelier,
      slug: 'zuri-vault-trench-coat',
      title: 'Zuri Vault Heritage Trench (Direct Only)',
      price_kes: 8900,
      price_usd: 7000,
      sizes_json: ['S', 'M', 'L'],
      stock_count: 3,
      allow_stylist_tagging: false,
      stylist_commission_pct: 0,
      image_url: 'https://images.unsplash.com/photo-1539533018447-63fcce2678e3?w=640&q=80',
    },
    {
      id: SEED_IDS.products.milaKnitCardigan,
      brand_id: SEED_IDS.creators.milaOfficial,
      slug: 'mila-rift-knit-cardigan',
      title: 'Mila Rift Valley Knit Cardigan',
      price_kes: 3200,
      price_usd: 2600,
      sizes_json: ['S', 'M', 'L', 'XL'],
      stock_count: 10,
      allow_stylist_tagging: true,
      stylist_commission_pct: 20,
      image_url: 'https://images.unsplash.com/photo-1434389677669-e08b4cac3105?w=640&q=80',
    },
  ]

  await db.insert(products).values(seedProducts).onConflictDoNothing()

  // Upgrade previously seeded local dev rows from legacy Unsplash stock URLs to local editorial photos
  for (const [productId, localImage] of [
    [SEED_IDS.products.maasaiDenimJacket, '/images/maasai-denim.jpg'],
    [SEED_IDS.products.nairobiLinenSet, '/images/kawangware-street.jpg'],
    [SEED_IDS.products.zuriSilkSlip, '/images/zuri-slip.jpg'],
  ] as const) {
    await db
      .update(products)
      .set({ image_url: localImage })
      .where(
        and(
          eq(products.id, productId),
          like(products.image_url, 'https://images.unsplash.com/%'),
        ),
      )
  }

  const seedVideos: NewVideo[] = [
    {
      id: SEED_IDS.videos.amaraLook1,
      creator_id: SEED_IDS.creators.amara,
      stream_uid: 'demo-stream-amara-01',
      hls_url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      caption: 'Westlands golden hour edit — denim jacket + sunset silk slip.',
    },
    {
      id: SEED_IDS.videos.amaraLook2,
      creator_id: SEED_IDS.creators.amara,
      stream_uid: 'demo-stream-amara-02',
      hls_url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      caption: 'Weekend Kilimani brunch linen co-ord under 15 seconds.',
    },
    {
      id: SEED_IDS.videos.zuriAtelierLook,
      creator_id: SEED_IDS.creators.zuriAtelier,
      stream_uid: 'demo-stream-zuri-01',
      hls_url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      caption: 'Zuri Vault Heritage Trench — direct from our Kilimani atelier.',
    },
    {
      id: SEED_IDS.videos.milaLook,
      creator_id: SEED_IDS.creators.milaOfficial,
      stream_uid: 'demo-stream-mila-01',
      hls_url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      caption: 'Hand-loomed Rift Valley knit drop — 10 pieces only.',
    },
  ]

  await db.insert(videos).values(seedVideos).onConflictDoNothing()

  const seedVideoTags: NewVideoTag[] = [
    {
      id: SEED_IDS.videoTags.amaraDenimTag,
      video_id: SEED_IDS.videos.amaraLook1,
      product_id: SEED_IDS.products.maasaiDenimJacket,
      timestamp_sec: 2,
    },
    {
      id: SEED_IDS.videoTags.amaraSilkTag,
      video_id: SEED_IDS.videos.amaraLook1,
      product_id: SEED_IDS.products.zuriSilkSlip,
      timestamp_sec: 8,
    },
    {
      id: SEED_IDS.videoTags.amaraLinenTag,
      video_id: SEED_IDS.videos.amaraLook2,
      product_id: SEED_IDS.products.nairobiLinenSet,
      timestamp_sec: 1,
    },
    {
      id: SEED_IDS.videoTags.zuriVaultTag,
      video_id: SEED_IDS.videos.zuriAtelierLook,
      product_id: SEED_IDS.products.zuriVaultCoat,
      timestamp_sec: 3,
    },
    {
      id: SEED_IDS.videoTags.milaCardiganTag,
      video_id: SEED_IDS.videos.milaLook,
      product_id: SEED_IDS.products.milaKnitCardigan,
      timestamp_sec: 0,
    },
  ]

  await db.insert(video_tags).values(seedVideoTags).onConflictDoNothing()

  const now = new Date()
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000)
  const twoDaysAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000)

  const seedOrders: NewOrder[] = [
    {
      id: SEED_IDS.orders.escrowOrder,
      ref_code: 'LM-100001',
      tracking_token: 'trk-demo-escrow-100001',
      buyer_phone: '254711000111',
      buyer_location: 'Pickup Mtaani Locker - Westlands Sarit',
      rail: 'mpesa_kes',
      delivery_method: 'pickup_mtaani',
      delivery_fee: getDeliveryFee('pickup_mtaani', 'mpesa_kes'),
      item_total: 4500,
      status: 'PAID_IN_ESCROW',
      product_id: SEED_IDS.products.maasaiDenimJacket,
      stylist_id: SEED_IDS.creators.amara,
      selected_size: 'M',
      idempotency_key: 'seed-order-100001',
      intasend_invoice_id: 'IS-SEED-100001',
      created_at: twoHoursAgo,
    },
    {
      id: SEED_IDS.orders.deliveredOrder,
      ref_code: 'LM-100002',
      tracking_token: 'trk-demo-delivered-100002',
      buyer_phone: '254722000222',
      buyer_location: 'Kilimani, Argwings Kodhek Rd, Apt 4B',
      rail: 'mpesa_kes',
      delivery_method: 'same_day_rider',
      delivery_fee: getDeliveryFee('same_day_rider', 'mpesa_kes'),
      item_total: 5200,
      status: 'DELIVERED',
      delivered_at: twoHoursAgo,
      product_id: SEED_IDS.products.zuriSilkSlip,
      stylist_id: SEED_IDS.creators.amara,
      selected_size: 'S',
      idempotency_key: 'seed-order-100002',
      intasend_invoice_id: 'IS-SEED-100002',
      created_at: twoDaysAgo,
    },
    {
      id: SEED_IDS.orders.releasedDiasporaOrder,
      ref_code: 'LM-100003',
      tracking_token: 'trk-demo-released-100003',
      buyer_phone: '+447700900123',
      buyer_location: '221B Baker St, London NW1, UK',
      rail: 'card_usd',
      delivery_method: 'dhl_diaspora',
      delivery_fee: getDeliveryFee('dhl_diaspora', 'card_usd'),
      item_total: 3500,
      status: 'RELEASED',
      delivered_at: twoDaysAgo,
      product_id: SEED_IDS.products.maasaiDenimJacket,
      stylist_id: SEED_IDS.creators.amara,
      selected_size: 'L',
      idempotency_key: 'seed-order-100003',
      intasend_invoice_id: 'IS-SEED-100003',
      created_at: twoDaysAgo,
    },
  ]

  await db.insert(orders).values(seedOrders).onConflictDoNothing()

  const order1Splits = calculateOrderSplits({
    itemTotal: 4500,
    stylistCommissionPct: 12,
    brandId: SEED_IDS.creators.kawangwareStudio,
    stylistId: SEED_IDS.creators.amara,
    allowStylistTagging: true,
  })

  const order2Splits = calculateOrderSplits({
    itemTotal: 5200,
    stylistCommissionPct: 15,
    brandId: SEED_IDS.creators.zuriAtelier,
    stylistId: SEED_IDS.creators.amara,
    allowStylistTagging: true,
  })

  const order3Splits = calculateOrderSplits({
    itemTotal: 3500,
    stylistCommissionPct: 12,
    brandId: SEED_IDS.creators.kawangwareStudio,
    stylistId: SEED_IDS.creators.amara,
    allowStylistTagging: true,
  })

  const seedLedger: NewLedgerEntry[] = [
    // Order 1: PAID_IN_ESCROW (KES) -> PENDING splits
    {
      id: '60000000-0000-4000-8000-000000000001',
      order_id: SEED_IDS.orders.escrowOrder,
      recipient_id: null,
      entry_type: 'ESCROW_HOLD',
      amount: 4500 + getDeliveryFee('pickup_mtaani', 'mpesa_kes'),
      currency: getCurrencyForRail('mpesa_kes'),
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000002',
      order_id: SEED_IDS.orders.escrowOrder,
      recipient_id: SEED_IDS.creators.kawangwareStudio,
      entry_type: 'BRAND_SPLIT',
      amount: order1Splits.brandSplit,
      currency: 'KES',
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000003',
      order_id: SEED_IDS.orders.escrowOrder,
      recipient_id: SEED_IDS.creators.amara,
      entry_type: 'STYLIST_SPLIT',
      amount: order1Splits.stylistSplit,
      currency: 'KES',
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000004',
      order_id: SEED_IDS.orders.escrowOrder,
      recipient_id: null,
      entry_type: 'PLATFORM_FEE',
      amount: order1Splits.platformFee,
      currency: 'KES',
      status: 'PENDING',
    },

    // Order 2: DELIVERED (KES, awaiting 48h or Confirm Received) -> PENDING splits
    {
      id: '60000000-0000-4000-8000-000000000005',
      order_id: SEED_IDS.orders.deliveredOrder,
      recipient_id: null,
      entry_type: 'ESCROW_HOLD',
      amount: 5200 + getDeliveryFee('same_day_rider', 'mpesa_kes'),
      currency: 'KES',
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000006',
      order_id: SEED_IDS.orders.deliveredOrder,
      recipient_id: SEED_IDS.creators.zuriAtelier,
      entry_type: 'BRAND_SPLIT',
      amount: order2Splits.brandSplit,
      currency: 'KES',
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000007',
      order_id: SEED_IDS.orders.deliveredOrder,
      recipient_id: SEED_IDS.creators.amara,
      entry_type: 'STYLIST_SPLIT',
      amount: order2Splits.stylistSplit,
      currency: 'KES',
      status: 'PENDING',
    },
    {
      id: '60000000-0000-4000-8000-000000000008',
      order_id: SEED_IDS.orders.deliveredOrder,
      recipient_id: null,
      entry_type: 'PLATFORM_FEE',
      amount: order2Splits.platformFee,
      currency: 'KES',
      status: 'PENDING',
    },

    // Order 3: RELEASED (USD) -> AVAILABLE splits + PAID_OUT hold
    {
      id: '60000000-0000-4000-8000-000000000009',
      order_id: SEED_IDS.orders.releasedDiasporaOrder,
      recipient_id: null,
      entry_type: 'ESCROW_HOLD',
      amount: 3500 + getDeliveryFee('dhl_diaspora', 'card_usd'),
      currency: getCurrencyForRail('card_usd'),
      status: 'PAID_OUT',
    },
    {
      id: '60000000-0000-4000-8000-000000000010',
      order_id: SEED_IDS.orders.releasedDiasporaOrder,
      recipient_id: SEED_IDS.creators.kawangwareStudio,
      entry_type: 'BRAND_SPLIT',
      amount: order3Splits.brandSplit,
      currency: 'USD',
      status: 'AVAILABLE',
    },
    {
      id: '60000000-0000-4000-8000-000000000011',
      order_id: SEED_IDS.orders.releasedDiasporaOrder,
      recipient_id: SEED_IDS.creators.amara,
      entry_type: 'STYLIST_SPLIT',
      amount: order3Splits.stylistSplit,
      currency: 'USD',
      status: 'AVAILABLE',
    },
    {
      id: '60000000-0000-4000-8000-000000000012',
      order_id: SEED_IDS.orders.releasedDiasporaOrder,
      recipient_id: null,
      entry_type: 'PLATFORM_FEE',
      amount: order3Splits.platformFee,
      currency: 'USD',
      status: 'AVAILABLE',
    },
  ]

  await db.insert(ledger_entries).values(seedLedger).onConflictDoNothing()
}
