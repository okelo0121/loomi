import { sql } from 'drizzle-orm'
import type { LoomiDb } from './index'

const BOOTSTRAP_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS "creators" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "handle" text NOT NULL UNIQUE,
    "phone" text,
    "email" text,
    "role" text DEFAULT 'brand' NOT NULL CHECK ("role" IN ('brand', 'stylist', 'both')),
    "payout_method" text DEFAULT 'mpesa' NOT NULL CHECK ("payout_method" IN ('mpesa', 'bank', 'usdc')),
    "payout_destination" text,
    "paystack_subaccount_code" text,
    "paystack_settlement_bank" text,
    "paystack_account_number" text,
    "paystack_business_name" text,
    "pickup_locker_id" text,
    "fit_note" text,
    "avatar_url" text,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS "store_connections" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "creator_id" uuid NOT NULL REFERENCES "creators"("id") ON DELETE CASCADE,
    "platform" text NOT NULL CHECK ("platform" IN ('woocommerce', 'shopify')),
    "store_url" text NOT NULL,
    "api_key_encrypted" text NOT NULL,
    "api_secret_encrypted" text NOT NULL,
    "webhook_secret" text NOT NULL,
    "status" text DEFAULT 'connected' NOT NULL CHECK ("status" IN ('connected', 'error', 'disconnected')),
    "last_synced_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS "products" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "brand_id" uuid NOT NULL REFERENCES "creators"("id") ON DELETE CASCADE,
    "slug" text NOT NULL UNIQUE,
    "title" text NOT NULL,
    "price_kes" integer NOT NULL CHECK ("price_kes" >= 0),
    "price_usd" integer NOT NULL CHECK ("price_usd" >= 0),
    "sizes_json" jsonb DEFAULT '["S","M","L"]'::jsonb NOT NULL,
    "stock_count" integer DEFAULT 0 NOT NULL CHECK ("stock_count" >= 0),
    "allow_stylist_tagging" boolean DEFAULT true NOT NULL,
    "stylist_commission_pct" integer DEFAULT 10 NOT NULL CHECK ("stylist_commission_pct" >= 0 AND "stylist_commission_pct" <= 30),
    "image_url" text,
    "store_connection_id" uuid REFERENCES "store_connections"("id") ON DELETE SET NULL,
    "external_product_id" text,
    "external_variant_map_json" jsonb,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS "videos" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "creator_id" uuid NOT NULL REFERENCES "creators"("id") ON DELETE CASCADE,
    "stream_uid" text NOT NULL,
    "hls_url" text NOT NULL,
    "caption" text DEFAULT '' NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS "video_tags" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "video_id" uuid NOT NULL REFERENCES "videos"("id") ON DELETE CASCADE,
    "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
    "timestamp_sec" integer DEFAULT 0 NOT NULL CHECK ("timestamp_sec" >= 0)
  )`,

  `CREATE TABLE IF NOT EXISTS "orders" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "ref_code" text NOT NULL UNIQUE CHECK ("ref_code" LIKE 'LM-%'),
    "tracking_token" text NOT NULL UNIQUE,
    "buyer_phone" text NOT NULL,
    "buyer_location" text NOT NULL,
    "rail" text NOT NULL CHECK ("rail" IN ('mpesa_kes', 'card_usd')),
    "delivery_method" text NOT NULL CHECK ("delivery_method" IN ('pickup_mtaani', 'same_day_rider', 'dhl_diaspora')),
    "delivery_fee" integer NOT NULL CHECK ("delivery_fee" >= 0),
    "item_total" integer NOT NULL CHECK ("item_total" >= 0),
    "status" text DEFAULT 'PENDING_PAY' NOT NULL CHECK ("status" IN ('PENDING_PAY', 'PAID_IN_ESCROW', 'SETTLED_INSTANT', 'DISPATCHED', 'DELIVERED', 'DISPUTED', 'RELEASED', 'RETURNED_TO_SELLER', 'REFUNDED')),
    "delivered_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "product_id" uuid REFERENCES "products"("id") ON DELETE SET NULL,
    "stylist_id" uuid REFERENCES "creators"("id") ON DELETE SET NULL,
    "selected_size" text,
    "idempotency_key" text UNIQUE,
    "intasend_invoice_id" text,
    "external_order_id" text,
    "dispute_reason" text,
    "dispute_photo_url" text
  )`,

  `CREATE TABLE IF NOT EXISTS "ledger_entries" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "order_id" uuid REFERENCES "orders"("id") ON DELETE CASCADE,
    "recipient_id" uuid REFERENCES "creators"("id") ON DELETE SET NULL,
    "entry_type" text NOT NULL CHECK ("entry_type" IN ('ESCROW_HOLD', 'BRAND_SPLIT', 'STYLIST_SPLIT', 'PLATFORM_FEE', 'WITHDRAWAL', 'REFUND')),
    "amount" integer NOT NULL CHECK ("amount" >= 0),
    "currency" text NOT NULL CHECK ("currency" IN ('KES', 'USD')),
    "status" text NOT NULL CHECK ("status" IN ('PENDING', 'AVAILABLE', 'PAID_OUT')),
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
  )`,

  // Safe idempotent upgrades for existing databases
  `ALTER TABLE "creators" ADD COLUMN IF NOT EXISTS "paystack_subaccount_code" text`,
  `ALTER TABLE "creators" ADD COLUMN IF NOT EXISTS "paystack_settlement_bank" text`,
  `ALTER TABLE "creators" ADD COLUMN IF NOT EXISTS "paystack_account_number" text`,
  `ALTER TABLE "creators" ADD COLUMN IF NOT EXISTS "paystack_business_name" text`,
  `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "store_connection_id" uuid REFERENCES "store_connections"("id") ON DELETE SET NULL`,
  `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "external_product_id" text`,
  `ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "external_variant_map_json" jsonb`,
  `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_order_id" text`,
  `ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_status_check"`,
  `ALTER TABLE "orders" ADD CONSTRAINT "orders_status_check" CHECK ("status" IN ('PENDING_PAY', 'PAID_IN_ESCROW', 'SETTLED_INSTANT', 'DISPATCHED', 'DELIVERED', 'DISPUTED', 'RELEASED', 'RETURNED_TO_SELLER', 'REFUNDED'))`,

  `CREATE INDEX IF NOT EXISTS "idx_store_connections_creator_id" ON "store_connections" ("creator_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_products_brand_id" ON "products" ("brand_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_products_store_connection_id" ON "products" ("store_connection_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_videos_creator_id" ON "videos" ("creator_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_video_tags_video_id" ON "video_tags" ("video_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_video_tags_product_id" ON "video_tags" ("product_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_orders_buyer_phone" ON "orders" ("buyer_phone")`,
  `CREATE INDEX IF NOT EXISTS "idx_orders_status" ON "orders" ("status")`,
  `CREATE INDEX IF NOT EXISTS "idx_orders_external_order_id" ON "orders" ("external_order_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_ledger_entries_order_id" ON "ledger_entries" ("order_id")`,
  `CREATE INDEX IF NOT EXISTS "idx_ledger_entries_recipient_id" ON "ledger_entries" ("recipient_id")`,
]

export async function ensureDatabaseSchema(db: LoomiDb): Promise<void> {
  for (const statement of BOOTSTRAP_STATEMENTS) {
    await db.execute(sql.raw(statement))
  }
}
