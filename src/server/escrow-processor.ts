import '@tanstack/react-start/server-only'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import {
  ledger_entries,
  orders,
  products,
  type Currency,
  type OrderStatus,
} from '@/db/schema'
import {
  calculateReturnRefund,
  getCurrencyForRail,
} from '@/lib/business-rules'
import {
  initiateB2CRefundOrPayout,
  type B2CRefundOrPayoutResult,
} from '@/server/providers/intasend'
import { getLockStore, type LockStore } from '@/server/redis'

export class EscrowTransitionError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'ESCROW_ERROR') {
    super(message)
    this.name = 'EscrowTransitionError'
    this.status = status
    this.code = code
  }
}

export interface ProcessEscrowReleaseOptions {
  buyerConfirmed?: boolean
  db?: LoomiDb
  throwOnBlocked?: boolean
}

export interface ProcessEscrowReleaseResult {
  ok: true
  orderId: string
  released: boolean
  idempotent: boolean
  skipped: boolean
  status: OrderStatus
}

const BUYER_CONFIRMED_SOURCE_STATUSES: OrderStatus[] = [
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
]

const AUTO_RELEASE_SOURCE_STATUSES: OrderStatus[] = ['DELIVERED']

const BLOCKED_RELEASE_STATUSES = new Set<OrderStatus>([
  'DISPUTED',
  'RETURNED_TO_SELLER',
  'REFUNDED',
  'PENDING_PAY',
])

export async function processEscrowRelease(
  orderId: string,
  opts?: ProcessEscrowReleaseOptions,
): Promise<ProcessEscrowReleaseResult> {
  const database = opts?.db ?? db
  const allowedStatuses = opts?.buyerConfirmed
    ? BUYER_CONFIRMED_SOURCE_STATUSES
    : AUTO_RELEASE_SOURCE_STATUSES

  const txResult = await database.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)

    if (!order) {
      throw new EscrowTransitionError(404, 'Order not found', 'ORDER_NOT_FOUND')
    }

    if (order.status === 'RELEASED') {
      return {
        ok: true as const,
        orderId,
        released: false,
        idempotent: true,
        skipped: false,
        status: 'RELEASED' as OrderStatus,
      }
    }

    if (BLOCKED_RELEASE_STATUSES.has(order.status)) {
      if (opts?.throwOnBlocked) {
        throw new EscrowTransitionError(
          409,
          `Cannot release escrow when order status is ${order.status}`,
          'ESCROW_RELEASE_BLOCKED',
        )
      }
      return {
        ok: true as const,
        orderId,
        released: false,
        idempotent: false,
        skipped: true,
        status: order.status,
      }
    }

    if (!allowedStatuses.includes(order.status)) {
      if (opts?.throwOnBlocked) {
        throw new EscrowTransitionError(
          409,
          `Cannot release escrow when order status is ${order.status}`,
          'ESCROW_RELEASE_BLOCKED',
        )
      }
      return {
        ok: true as const,
        orderId,
        released: false,
        idempotent: false,
        skipped: true,
        status: order.status,
      }
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: 'RELEASED' })
      .where(and(eq(orders.id, orderId), inArray(orders.status, allowedStatuses)))
      .returning()

    if (!updated) {
      const [latest] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1)

      if (latest?.status === 'RELEASED') {
        return {
          ok: true as const,
          orderId,
          released: false,
          idempotent: true,
          skipped: false,
          status: 'RELEASED' as OrderStatus,
        }
      }

      if (opts?.throwOnBlocked) {
        throw new EscrowTransitionError(
          409,
          `Cannot release escrow when order status is ${latest?.status ?? order.status}`,
          'ESCROW_RELEASE_BLOCKED',
        )
      }

      return {
        ok: true as const,
        orderId,
        released: false,
        idempotent: false,
        skipped: true,
        status: latest?.status ?? order.status,
      }
    }

    await tx
      .update(ledger_entries)
      .set({ status: 'AVAILABLE' })
      .where(
        and(
          eq(ledger_entries.order_id, orderId),
          eq(ledger_entries.status, 'PENDING'),
          inArray(ledger_entries.entry_type, [
            'BRAND_SPLIT',
            'STYLIST_SPLIT',
            'PLATFORM_FEE',
          ]),
        ),
      )

    await tx
      .update(ledger_entries)
      .set({ status: 'PAID_OUT' })
      .where(
        and(
          eq(ledger_entries.order_id, orderId),
          eq(ledger_entries.status, 'PENDING'),
          eq(ledger_entries.entry_type, 'ESCROW_HOLD'),
        ),
      )

    return {
      ok: true as const,
      orderId,
      released: true,
      idempotent: false,
      skipped: false,
      status: 'RELEASED' as OrderStatus,
    }
  })

  if (opts?.buyerConfirmed && (txResult.released || txResult.idempotent)) {
    const { cancelEscrowRelease } = await import('./queue')
    await cancelEscrowRelease(orderId)
  }

  return txResult
}

export interface ProcessReturnedToSellerInput {
  missedPickup: boolean
  reason?: string
  db?: LoomiDb
  lockStore?: LockStore
  initiateRefund?: typeof initiateB2CRefundOrPayout
}

export interface ProcessReturnedToSellerResult {
  ok: true
  orderId: string
  idempotent: boolean
  status: OrderStatus
  refundAmount: number
  deduction: number
  currency: Currency
  refund?: B2CRefundOrPayoutResult
}

const RETURNABLE_SOURCE_STATUSES: OrderStatus[] = [
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
  'DISPUTED',
]

export async function processReturnedToSeller(
  orderId: string,
  params: ProcessReturnedToSellerInput,
): Promise<ProcessReturnedToSellerResult> {
  const database = params.db ?? db
  const refundExecutor = params.initiateRefund ?? initiateB2CRefundOrPayout
  const lockStore = params.lockStore ?? getLockStore()
  const lockToken = randomUUID()

  const acquired = await lockStore.acquireIdempotencyInFlight(
    'return',
    orderId,
    lockToken,
    60,
  )
  if (!acquired) {
    throw new EscrowTransitionError(
      409,
      'Return refund already in progress for this order',
      'REFUND_IN_PROGRESS',
    )
  }

  try {
    const phaseA = await database.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)

    if (!order) {
      throw new EscrowTransitionError(404, 'Order not found', 'ORDER_NOT_FOUND')
    }

    const currency = getCurrencyForRail(order.rail)

    if (order.status === 'REFUNDED') {
      const [existingRefund] = await tx
        .select()
        .from(ledger_entries)
        .where(
          and(
            eq(ledger_entries.order_id, orderId),
            eq(ledger_entries.entry_type, 'REFUND'),
          ),
        )
        .limit(1)

      const refundAmount = existingRefund?.amount ?? 0
      const grossPaid = order.item_total + order.delivery_fee
      const deduction = existingRefund
        ? Math.max(0, grossPaid - refundAmount)
        : 0

      return {
        alreadyRefunded: true as const,
        order,
        currency,
        refundAmount,
        deduction,
      }
    }

    if (order.status === 'RELEASED' || order.status === 'PENDING_PAY') {
      throw new EscrowTransitionError(
        409,
        `Cannot return order in status ${order.status}`,
        'INVALID_ORDER_STATE',
      )
    }

    if (order.status === 'RETURNED_TO_SELLER') {
      const [existingRefund] = await tx
        .select()
        .from(ledger_entries)
        .where(
          and(
            eq(ledger_entries.order_id, orderId),
            eq(ledger_entries.entry_type, 'REFUND'),
          ),
        )
        .limit(1)

      if (existingRefund) {
        const grossPaid = order.item_total + order.delivery_fee
        return {
          alreadyRefunded: false as const,
          order,
          currency: existingRefund.currency,
          refundAmount: existingRefund.amount,
          deduction: Math.max(0, grossPaid - existingRefund.amount),
        }
      }

      const { refundAmount, deduction } = calculateReturnRefund({
        itemTotal: order.item_total,
        deliveryFee: order.delivery_fee,
        missedPickup: params.missedPickup,
      })

      await tx.insert(ledger_entries).values({
        order_id: orderId,
        recipient_id: null,
        entry_type: 'REFUND',
        amount: refundAmount,
        currency,
        status: 'PAID_OUT',
      })

      return {
        alreadyRefunded: false as const,
        order,
        currency,
        refundAmount,
        deduction,
      }
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: 'RETURNED_TO_SELLER' })
      .where(
        and(
          eq(orders.id, orderId),
          inArray(orders.status, RETURNABLE_SOURCE_STATUSES),
        ),
      )
      .returning()

    if (!updated) {
      throw new EscrowTransitionError(
        409,
        'Order state changed concurrently during return processing',
        'INVALID_ORDER_STATE',
      )
    }

    await tx
      .update(ledger_entries)
      .set({ amount: 0 })
      .where(
        and(
          eq(ledger_entries.order_id, orderId),
          eq(ledger_entries.status, 'PENDING'),
          inArray(ledger_entries.entry_type, [
            'BRAND_SPLIT',
            'STYLIST_SPLIT',
            'PLATFORM_FEE',
          ]),
        ),
      )

    await tx
      .update(ledger_entries)
      .set({ status: 'PAID_OUT' })
      .where(
        and(
          eq(ledger_entries.order_id, orderId),
          eq(ledger_entries.status, 'PENDING'),
          eq(ledger_entries.entry_type, 'ESCROW_HOLD'),
        ),
      )

    if (order.product_id) {
      await tx
        .update(products)
        .set({ stock_count: sql`${products.stock_count} + 1` })
        .where(eq(products.id, order.product_id))
    }

    const { refundAmount, deduction } = calculateReturnRefund({
      itemTotal: order.item_total,
      deliveryFee: order.delivery_fee,
      missedPickup: params.missedPickup,
    })

    await tx.insert(ledger_entries).values({
      order_id: orderId,
      recipient_id: null,
      entry_type: 'REFUND',
      amount: refundAmount,
      currency,
      status: 'PAID_OUT',
    })

    return {
      alreadyRefunded: false as const,
      order: updated,
      currency,
      refundAmount,
      deduction,
    }
  })

    if (phaseA.alreadyRefunded) {
      return {
        ok: true,
        orderId,
        idempotent: true,
        status: 'REFUNDED',
        refundAmount: phaseA.refundAmount,
        deduction: phaseA.deduction,
        currency: phaseA.currency,
      }
    }

    const { cancelEscrowRelease } = await import('./queue')
    await cancelEscrowRelease(orderId)

    const refund = await refundExecutor({
      rail: phaseA.order.rail,
      amount: phaseA.refundAmount,
      currency: phaseA.currency,
      destination: phaseA.order.buyer_phone,
      reference: phaseA.order.ref_code,
      invoiceId: phaseA.order.intasend_invoice_id,
      reason:
        params.reason ??
        (params.missedPickup
          ? 'Returned to seller (missed pickup)'
          : 'Returned to seller'),
    })

    await database
      .update(orders)
      .set({ status: 'REFUNDED' })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'RETURNED_TO_SELLER')))

    return {
      ok: true,
      orderId,
      idempotent: false,
      status: 'REFUNDED',
      refundAmount: phaseA.refundAmount,
      deduction: phaseA.deduction,
      currency: phaseA.currency,
      refund,
    }
  } finally {
    await lockStore
      .releaseIdempotencyInFlight('return', orderId, lockToken)
      .catch(() => {})
  }
}
