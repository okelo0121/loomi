import '@tanstack/react-start/server-only'
import { and, eq, gte, sql } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import { ledger_entries, orders, products, type Order } from '@/db/schema'
import {
  calculateOrderSplits,
  getCurrencyForRail,
} from '@/lib/business-rules'
import { getEnv } from '@/lib/env'
import { sendSms } from '@/server/providers/mobilesasa'
import { getLockStore, type LockStore } from '@/server/redis'
import { pushPaidOrderToExternalStore } from '@/server/store-connect.server'

export class FinalizePaidOrderError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code: string) {
    super(message)
    this.name = 'FinalizePaidOrderError'
    this.status = status
    this.code = code
  }
}

export interface FinalizePaidOrderOptions {
  database?: LoomiDb
  lockStore?: LockStore
  invoiceId?: string
  targetStatus?: 'PAID_IN_ESCROW' | 'SETTLED_INSTANT'
}

export interface FinalizePaidOrderResult {
  idempotent: boolean
  order: Order
  trackingUrl?: string
  externalOrderId?: string | null
  externalOrderName?: string | null
}

/**
 * Shared payment finalization pipeline called by BOTH the live IntaSend webhook
 * (`POST /api/webhooks/intasend`) and the local dev payment simulator
 * (`POST /api/dev/simulate-payment`).
 *
 * Atomically transitions `PENDING_PAY -> PAID_IN_ESCROW`, decrements product stock,
 * records double-entry PENDING ledger splits, releases the reservation lock,
 * pushes the paid order to any connected Shopify/WooCommerce store, and sends
 * the buyer tracking SMS via MobileSasa.
 */
export async function finalizePaidOrder(
  orderId: string,
  opts: FinalizePaidOrderOptions = {},
): Promise<FinalizePaidOrderResult> {
  const database = opts.database ?? db
  const lockStore = opts.lockStore ?? getLockStore()

  const txResult = await database.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)

    if (!order) {
      throw new FinalizePaidOrderError(404, 'Order not found', 'ORDER_NOT_FOUND')
    }

    if (order.status !== 'PENDING_PAY') {
      return {
        idempotent: true as const,
        order,
      }
    }

    if (!order.product_id) {
      throw new FinalizePaidOrderError(
        400,
        'Order has no associated product_id',
        'MISSING_PRODUCT',
      )
    }

    const nextOrderStatus = opts.targetStatus ?? 'PAID_IN_ESCROW'
    const isDirectSettlement = nextOrderStatus === 'SETTLED_INSTANT'

    const [updatedOrder] = await tx
      .update(orders)
      .set({
        status: nextOrderStatus,
        ...(opts.invoiceId ? { intasend_invoice_id: opts.invoiceId } : {}),
      })
      .where(and(eq(orders.id, order.id), eq(orders.status, 'PENDING_PAY')))
      .returning()

    if (!updatedOrder) {
      const [latest] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, order.id))
        .limit(1)
      return {
        idempotent: true as const,
        order: latest ?? order,
      }
    }

    const [product] = await tx
      .select()
      .from(products)
      .where(eq(products.id, order.product_id))
      .limit(1)

    if (!product) {
      throw new FinalizePaidOrderError(
        404,
        'Product not found for order',
        'PRODUCT_NOT_FOUND',
      )
    }

    const [decremented] = await tx
      .update(products)
      .set({ stock_count: sql`${products.stock_count} - 1` })
      .where(and(eq(products.id, product.id), gte(products.stock_count, 1)))
      .returning({ id: products.id, stock_count: products.stock_count })

    if (!decremented) {
      throw new FinalizePaidOrderError(
        409,
        'Product stock exhausted before payment confirmation',
        'OUT_OF_STOCK',
      )
    }

    const currency = getCurrencyForRail(updatedOrder.rail)
    const splits = calculateOrderSplits({
      itemTotal: updatedOrder.item_total,
      stylistCommissionPct: product.stylist_commission_pct,
      brandId: product.brand_id,
      stylistId: updatedOrder.stylist_id,
      allowStylistTagging: product.allow_stylist_tagging,
    })

    const splitLedgerStatus = isDirectSettlement ? 'AVAILABLE' : 'PENDING'
    const holdLedgerStatus = isDirectSettlement ? 'PAID_OUT' : 'PENDING'

    const ledgerRows: Array<typeof ledger_entries.$inferInsert> = [
      {
        order_id: updatedOrder.id,
        recipient_id: null,
        entry_type: 'ESCROW_HOLD',
        amount: updatedOrder.item_total + updatedOrder.delivery_fee,
        currency,
        status: holdLedgerStatus,
      },
      {
        order_id: updatedOrder.id,
        recipient_id: product.brand_id,
        entry_type: 'BRAND_SPLIT',
        amount: splits.brandSplit,
        currency,
        status: splitLedgerStatus,
      },
      {
        order_id: updatedOrder.id,
        recipient_id: null,
        entry_type: 'PLATFORM_FEE',
        amount: splits.platformFee,
        currency,
        status: splitLedgerStatus,
      },
    ]

    if (splits.stylistSplit > 0 && updatedOrder.stylist_id) {
      ledgerRows.push({
        order_id: updatedOrder.id,
        recipient_id: updatedOrder.stylist_id,
        entry_type: 'STYLIST_SPLIT',
        amount: splits.stylistSplit,
        currency,
        status: splitLedgerStatus,
      })
    }

    await tx.insert(ledger_entries).values(ledgerRows)

    return {
      idempotent: false as const,
      order: updatedOrder,
      product,
    }
  })

  if (txResult.idempotent) {
    return {
      idempotent: true,
      order: txResult.order,
      externalOrderId: txResult.order.external_order_id ?? null,
    }
  }

  if (txResult.order.product_id) {
    await lockStore
      .releaseStockLock(txResult.order.product_id, txResult.order.ref_code)
      .catch(() => {})
  }

  let externalOrderId: string | null = txResult.order.external_order_id ?? null
  let externalOrderName: string | null = null
  if (txResult.product.store_connection_id) {
    try {
      const synced = await pushPaidOrderToExternalStore(
        database,
        txResult.order,
        txResult.product,
      )
      if (synced) {
        externalOrderId = synced.externalOrderId
        externalOrderName = synced.externalOrderName ?? null
      }
    } catch (syncErr) {
      console.error(
        `[loomi/finalize-order] External store order sync failed for ${txResult.order.ref_code}:`,
        syncErr,
      )
    }
  }

  const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
  const trackingUrl = `${baseUrl}/t/${txResult.order.tracking_token}`

  await sendSms({
    to: txResult.order.buyer_phone,
    message: `Loomi payment confirmed (${txResult.order.ref_code}). Track your parcel: ${trackingUrl}`,
  })

  return {
    idempotent: false,
    order: {
      ...txResult.order,
      external_order_id: externalOrderId,
    },
    trackingUrl,
    externalOrderId,
    externalOrderName,
  }
}
