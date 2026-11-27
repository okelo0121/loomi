import { relations, sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'

export const CREATOR_ROLES = ['brand', 'stylist', 'both'] as const
export type CreatorRole = (typeof CREATOR_ROLES)[number]

export const PAYOUT_METHODS = ['mpesa', 'bank', 'usdc'] as const
export type PayoutMethod = (typeof PAYOUT_METHODS)[number]

export const PAYMENT_RAILS = ['mpesa_kes', 'card_usd'] as const
export type PaymentRail = (typeof PAYMENT_RAILS)[number]

export const DELIVERY_METHODS = [
  'pickup_mtaani',
  'same_day_rider',
  'dhl_diaspora',
] as const
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number]

export const ORDER_STATUSES = [
  'PENDING_PAY',
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
  'DISPUTED',
  'RELEASED',
  'RETURNED_TO_SELLER',
  'REFUNDED',
] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const LEDGER_ENTRY_TYPES = [
  'ESCROW_HOLD',
  'BRAND_SPLIT',
  'STYLIST_SPLIT',
  'PLATFORM_FEE',
  'WITHDRAWAL',
  'REFUND',
] as const
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]

export const CURRENCIES = ['KES', 'USD'] as const
export type Currency = (typeof CURRENCIES)[number]

export const LEDGER_STATUSES = ['PENDING', 'AVAILABLE', 'PAID_OUT'] as const
export type LedgerStatus = (typeof LEDGER_STATUSES)[number]

export const STORE_PLATFORMS = ['woocommerce', 'shopify'] as const
export type StorePlatform = (typeof STORE_PLATFORMS)[number]

export const STORE_CONNECTION_STATUSES = [
  'connected',
  'error',
  'disconnected',
] as const
export type StoreConnectionStatus = (typeof STORE_CONNECTION_STATUSES)[number]

export const creators = pgTable(
  'creators',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    handle: text('handle').notNull().unique(),
    phone: text('phone'),
    email: text('email'),
    role: text('role').$type<CreatorRole>().notNull().default('brand'),
    payout_method: text('payout_method')
      .$type<PayoutMethod>()
      .notNull()
      .default('mpesa'),
    payout_destination: text('payout_destination'),
    paystack_subaccount_code: text('paystack_subaccount_code'),
    paystack_settlement_bank: text('paystack_settlement_bank'),
    paystack_account_number: text('paystack_account_number'),
    paystack_business_name: text('paystack_business_name'),
    pickup_locker_id: text('pickup_locker_id'),
    fit_note: text('fit_note'),
    avatar_url: text('avatar_url'),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      'creators_role_check',
      sql`${table.role} IN ('brand', 'stylist', 'both')`,
    ),
    check(
      'creators_payout_method_check',
      sql`${table.payout_method} IN ('mpesa', 'bank', 'usdc')`,
    ),
  ],
)

export const store_connections = pgTable(
  'store_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    creator_id: uuid('creator_id')
      .notNull()
      .references(() => creators.id, { onDelete: 'cascade' }),
    platform: text('platform').$type<StorePlatform>().notNull(),
    store_url: text('store_url').notNull(),
    api_key_encrypted: text('api_key_encrypted').notNull(),
    api_secret_encrypted: text('api_secret_encrypted').notNull(),
    webhook_secret: text('webhook_secret').notNull(),
    status: text('status')
      .$type<StoreConnectionStatus>()
      .notNull()
      .default('connected'),
    last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      'store_connections_platform_check',
      sql`${table.platform} IN ('woocommerce', 'shopify')`,
    ),
    check(
      'store_connections_status_check',
      sql`${table.status} IN ('connected', 'error', 'disconnected')`,
    ),
    index('idx_store_connections_creator_id').on(table.creator_id),
  ],
)

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    brand_id: uuid('brand_id')
      .notNull()
      .references(() => creators.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    price_kes: integer('price_kes').notNull(),
    price_usd: integer('price_usd').notNull(),
    sizes_json: jsonb('sizes_json')
      .$type<string[]>()
      .notNull()
      .default(['S', 'M', 'L']),
    stock_count: integer('stock_count').notNull().default(0),
    allow_stylist_tagging: boolean('allow_stylist_tagging')
      .notNull()
      .default(true),
    stylist_commission_pct: integer('stylist_commission_pct')
      .notNull()
      .default(10),
    image_url: text('image_url'),
    store_connection_id: uuid('store_connection_id').references(
      () => store_connections.id,
      { onDelete: 'set null' },
    ),
    external_product_id: text('external_product_id'),
    external_variant_map_json: jsonb('external_variant_map_json').$type<
      Record<string, string>
    >(),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check('products_price_kes_check', sql`${table.price_kes} >= 0`),
    check('products_price_usd_check', sql`${table.price_usd} >= 0`),
    check('products_stock_count_check', sql`${table.stock_count} >= 0`),
    check(
      'products_stylist_commission_pct_check',
      sql`${table.stylist_commission_pct} >= 0 AND ${table.stylist_commission_pct} <= 30`,
    ),
    index('idx_products_brand_id').on(table.brand_id),
    index('idx_products_store_connection_id').on(table.store_connection_id),
  ],
)

export const videos = pgTable(
  'videos',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    creator_id: uuid('creator_id')
      .notNull()
      .references(() => creators.id, { onDelete: 'cascade' }),
    stream_uid: text('stream_uid').notNull(),
    hls_url: text('hls_url').notNull(),
    caption: text('caption').notNull().default(''),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('idx_videos_creator_id').on(table.creator_id)],
)

export const video_tags = pgTable(
  'video_tags',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    video_id: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    timestamp_sec: integer('timestamp_sec').notNull().default(0),
  },
  (table) => [
    check('video_tags_timestamp_sec_check', sql`${table.timestamp_sec} >= 0`),
    index('idx_video_tags_video_id').on(table.video_id),
    index('idx_video_tags_product_id').on(table.product_id),
  ],
)

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ref_code: text('ref_code').notNull().unique(),
    tracking_token: text('tracking_token').notNull().unique(),
    buyer_phone: text('buyer_phone').notNull(),
    buyer_location: text('buyer_location').notNull(),
    rail: text('rail').$type<PaymentRail>().notNull(),
    delivery_method: text('delivery_method').$type<DeliveryMethod>().notNull(),
    delivery_fee: integer('delivery_fee').notNull(),
    item_total: integer('item_total').notNull(),
    status: text('status')
      .$type<OrderStatus>()
      .notNull()
      .default('PENDING_PAY'),
    delivered_at: timestamp('delivered_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    product_id: uuid('product_id').references(() => products.id, {
      onDelete: 'set null',
    }),
    stylist_id: uuid('stylist_id').references(() => creators.id, {
      onDelete: 'set null',
    }),
    selected_size: text('selected_size'),
    idempotency_key: text('idempotency_key').unique(),
    intasend_invoice_id: text('intasend_invoice_id'),
    external_order_id: text('external_order_id'),
    dispute_reason: text('dispute_reason'),
    dispute_photo_url: text('dispute_photo_url'),
  },
  (table) => [
    check('orders_ref_code_check', sql`${table.ref_code} LIKE 'LM-%'`),
    check(
      'orders_rail_check',
      sql`${table.rail} IN ('mpesa_kes', 'card_usd')`,
    ),
    check(
      'orders_delivery_method_check',
      sql`${table.delivery_method} IN ('pickup_mtaani', 'same_day_rider', 'dhl_diaspora')`,
    ),
    check('orders_delivery_fee_check', sql`${table.delivery_fee} >= 0`),
    check('orders_item_total_check', sql`${table.item_total} >= 0`),
    check(
      'orders_status_check',
      sql`${table.status} IN ('PENDING_PAY', 'PAID_IN_ESCROW', 'SETTLED_INSTANT', 'DISPATCHED', 'DELIVERED', 'DISPUTED', 'RELEASED', 'RETURNED_TO_SELLER', 'REFUNDED')`,
    ),
    index('idx_orders_buyer_phone').on(table.buyer_phone),
    index('idx_orders_status').on(table.status),
    index('idx_orders_external_order_id').on(table.external_order_id),
  ],
)

export const ledger_entries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    order_id: uuid('order_id').references(() => orders.id, {
      onDelete: 'cascade',
    }),
    recipient_id: uuid('recipient_id').references(() => creators.id, {
      onDelete: 'set null',
    }),
    entry_type: text('entry_type').$type<LedgerEntryType>().notNull(),
    amount: integer('amount').notNull(),
    currency: text('currency').$type<Currency>().notNull(),
    status: text('status').$type<LedgerStatus>().notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      'ledger_entries_entry_type_check',
      sql`${table.entry_type} IN ('ESCROW_HOLD', 'BRAND_SPLIT', 'STYLIST_SPLIT', 'PLATFORM_FEE', 'WITHDRAWAL', 'REFUND')`,
    ),
    check('ledger_entries_amount_check', sql`${table.amount} >= 0`),
    check(
      'ledger_entries_currency_check',
      sql`${table.currency} IN ('KES', 'USD')`,
    ),
    check(
      'ledger_entries_status_check',
      sql`${table.status} IN ('PENDING', 'AVAILABLE', 'PAID_OUT')`,
    ),
    index('idx_ledger_entries_order_id').on(table.order_id),
    index('idx_ledger_entries_recipient_id').on(table.recipient_id),
  ],
)

export const creatorsRelations = relations(creators, ({ many }) => ({
  storeConnections: many(store_connections),
  products: many(products),
  videos: many(videos),
  styledOrders: many(orders),
  ledgerEntries: many(ledger_entries),
}))

export const storeConnectionsRelations = relations(
  store_connections,
  ({ one, many }) => ({
    creator: one(creators, {
      fields: [store_connections.creator_id],
      references: [creators.id],
    }),
    products: many(products),
  }),
)

export const productsRelations = relations(products, ({ one, many }) => ({
  brand: one(creators, {
    fields: [products.brand_id],
    references: [creators.id],
  }),
  storeConnection: one(store_connections, {
    fields: [products.store_connection_id],
    references: [store_connections.id],
  }),
  videoTags: many(video_tags),
  orders: many(orders),
}))

export const videosRelations = relations(videos, ({ one, many }) => ({
  creator: one(creators, {
    fields: [videos.creator_id],
    references: [creators.id],
  }),
  tags: many(video_tags),
}))

export const videoTagsRelations = relations(video_tags, ({ one }) => ({
  video: one(videos, {
    fields: [video_tags.video_id],
    references: [videos.id],
  }),
  product: one(products, {
    fields: [video_tags.product_id],
    references: [products.id],
  }),
}))

export const ordersRelations = relations(orders, ({ one, many }) => ({
  product: one(products, {
    fields: [orders.product_id],
    references: [products.id],
  }),
  stylist: one(creators, {
    fields: [orders.stylist_id],
    references: [creators.id],
  }),
  ledgerEntries: many(ledger_entries),
}))

export const ledgerEntriesRelations = relations(ledger_entries, ({ one }) => ({
  order: one(orders, {
    fields: [ledger_entries.order_id],
    references: [orders.id],
  }),
  recipient: one(creators, {
    fields: [ledger_entries.recipient_id],
    references: [creators.id],
  }),
}))

export type Creator = typeof creators.$inferSelect
export type NewCreator = typeof creators.$inferInsert

export type Product = typeof products.$inferSelect
export type NewProduct = typeof products.$inferInsert

export type Video = typeof videos.$inferSelect
export type NewVideo = typeof videos.$inferInsert

export type VideoTag = typeof video_tags.$inferSelect
export type NewVideoTag = typeof video_tags.$inferInsert

export type Order = typeof orders.$inferSelect
export type NewOrder = typeof orders.$inferInsert

export type LedgerEntry = typeof ledger_entries.$inferSelect
export type NewLedgerEntry = typeof ledger_entries.$inferInsert

export type StoreConnection = typeof store_connections.$inferSelect
export type NewStoreConnection = typeof store_connections.$inferInsert
