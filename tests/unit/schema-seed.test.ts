import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { pushSchema } from 'drizzle-kit/api'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDb } from '@/db'
import { ensureDatabaseSchema } from '@/db/bootstrap'
import * as schema from '@/db/schema'
import {
  creators,
  ledger_entries,
  orders,
  products,
  video_tags,
  videos,
} from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

describe('schema & seed: PGlite bootstrap and idempotency', () => {
  it('bootstraps all 6 tables and seeds idempotently without duplicating rows', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)

    await ensureDatabaseSchema(db)
    await seedDatabase(db)
    await seedDatabase(db)

    const allCreators = await db.select().from(creators)
    const allProducts = await db.select().from(products)
    const allVideos = await db.select().from(videos)
    const allTags = await db.select().from(video_tags)
    const allOrders = await db.select().from(orders)
    const allLedger = await db.select().from(ledger_entries)

    expect(allCreators.length).toBe(5)
    expect(allCreators.map((c) => c.role)).toEqual(
      expect.arrayContaining(['brand', 'stylist', 'both']),
    )

    expect(allProducts.length).toBe(5)
    expect(allProducts.some((p) => p.allow_stylist_tagging === true)).toBe(true)
    expect(allProducts.some((p) => p.allow_stylist_tagging === false)).toBe(true)
    expect(
      allProducts.every(
        (p) => p.stylist_commission_pct >= 0 && p.stylist_commission_pct <= 30,
      ),
    ).toBe(true)

    expect(allVideos.length).toBe(4)
    expect(allTags.length).toBe(5)
    expect(allOrders.length).toBe(3)
    expect(allLedger.length).toBe(12)
  })

  it('enforces unique constraints on handle, slug, ref_code, and tracking_token', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)

    await seedDatabase(db)

    await expect(
      db.insert(creators).values({
        handle: 'amara',
        role: 'stylist',
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(products).values({
        brand_id: SEED_IDS.creators.kawangwareStudio,
        slug: 'maasai-shuka-denim-jacket',
        title: 'Duplicate Slug Product',
        price_kes: 2000,
        price_usd: 1500,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(orders).values({
        ref_code: 'LM-100001',
        tracking_token: 'unique-tracking-token-999',
        buyer_phone: '254712345678',
        buyer_location: 'Nairobi CBD',
        rail: 'mpesa_kes',
        delivery_method: 'pickup_mtaani',
        delivery_fee: 200,
        item_total: 2000,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(orders).values({
        ref_code: 'LM-999999',
        tracking_token: 'trk-demo-escrow-100001',
        buyer_phone: '254712345678',
        buyer_location: 'Nairobi CBD',
        rail: 'mpesa_kes',
        delivery_method: 'pickup_mtaani',
        delivery_fee: 200,
        item_total: 2000,
      }),
    ).rejects.toThrow()
  })

  it('enforces foreign key and check constraints across products, videos, orders, and ledger_entries', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)

    await seedDatabase(db)

    // Invalid FK brand_id
    await expect(
      db.insert(products).values({
        brand_id: '99999999-9999-4999-8999-999999999999',
        slug: 'orphan-product',
        title: 'Orphan Product',
        price_kes: 1000,
        price_usd: 800,
      }),
    ).rejects.toThrow()

    // Invalid FK video_id
    await expect(
      db.insert(video_tags).values({
        video_id: '99999999-9999-4999-8999-999999999999',
        product_id: SEED_IDS.products.maasaiDenimJacket,
        timestamp_sec: 1,
      }),
    ).rejects.toThrow()

    // Invalid commission pct (> 30)
    await expect(
      db.insert(products).values({
        brand_id: SEED_IDS.creators.kawangwareStudio,
        slug: 'bad-commission-pct',
        title: 'Bad Commission Product',
        price_kes: 1000,
        price_usd: 800,
        stylist_commission_pct: 45,
      }),
    ).rejects.toThrow()

    // Invalid ref_code prefix (must start with LM-)
    await expect(
      db.insert(orders).values({
        ref_code: 'BAD-123456',
        tracking_token: 'trk-bad-prefix-1',
        buyer_phone: '254712345678',
        buyer_location: 'Nairobi',
        rail: 'mpesa_kes',
        delivery_method: 'pickup_mtaani',
        delivery_fee: 200,
        item_total: 1000,
      }),
    ).rejects.toThrow()

    // Invalid ledger_entries FK order_id
    await expect(
      db.insert(ledger_entries).values({
        order_id: '99999999-9999-4999-8999-999999999999',
        entry_type: 'PLATFORM_FEE',
        amount: 100,
        currency: 'KES',
        status: 'PENDING',
      }),
    ).rejects.toThrow()
  })

  it('pushes all 17 CHECK constraints and 8 indexes from src/db/schema.ts via drizzle-kit pushSchema', async () => {
    const { db, client, close } = await createTestDb()
    cleanups.push(close)

    const pushed = await pushSchema(schema, drizzlePglite(client))
    await pushed.apply()

    const checkRows = await client.query<{ conname: string }>(
      `SELECT conname
       FROM pg_constraint
       WHERE contype = 'c'
         AND connamespace = 'public'::regnamespace
       ORDER BY conname`,
    )
    const checkNames = checkRows.rows.map((r) => r.conname)

    expect(checkNames).toEqual(
      [
        'creators_payout_method_check',
        'creators_role_check',
        'ledger_entries_amount_check',
        'ledger_entries_currency_check',
        'ledger_entries_entry_type_check',
        'ledger_entries_status_check',
        'orders_delivery_fee_check',
        'orders_delivery_method_check',
        'orders_item_total_check',
        'orders_rail_check',
        'orders_ref_code_check',
        'orders_status_check',
        'products_price_kes_check',
        'products_price_usd_check',
        'products_stock_count_check',
        'products_stylist_commission_pct_check',
        'store_connections_platform_check',
        'store_connections_status_check',
        'video_tags_timestamp_sec_check',
      ].sort(),
    )

    const indexRows = await client.query<{ indexname: string }>(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname LIKE 'idx_%'
       ORDER BY indexname`,
    )
    const indexNames = indexRows.rows.map((r) => r.indexname)

    expect(indexNames).toEqual(
      [
        'idx_ledger_entries_order_id',
        'idx_ledger_entries_recipient_id',
        'idx_orders_buyer_phone',
        'idx_orders_external_order_id',
        'idx_orders_status',
        'idx_products_brand_id',
        'idx_products_store_connection_id',
        'idx_store_connections_creator_id',
        'idx_video_tags_product_id',
        'idx_video_tags_video_id',
        'idx_videos_creator_id',
      ].sort(),
    )

    // Verify seedDatabase succeeds and CHECK constraints reject invalid inserts on pushSchema DB
    await seedDatabase(db)

    await expect(
      db.insert(products).values({
        brand_id: SEED_IDS.creators.kawangwareStudio,
        slug: 'negative-price-product',
        title: 'Negative Price',
        price_kes: -1,
        price_usd: 100,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(orders).values({
        ref_code: 'INVALID-100',
        tracking_token: 'trk-invalid-ref',
        buyer_phone: '254712345678',
        buyer_location: 'Nairobi',
        rail: 'mpesa_kes',
        delivery_method: 'pickup_mtaani',
        delivery_fee: 200,
        item_total: 1000,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(ledger_entries).values({
        order_id: SEED_IDS.orders.escrowOrder,
        entry_type: 'PLATFORM_FEE',
        amount: -50,
        currency: 'KES',
        status: 'PENDING',
      }),
    ).rejects.toThrow()
  })
})
