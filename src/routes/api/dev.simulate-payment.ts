import { createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import { getEnv } from '@/lib/env'
import { isPaymentSimulatorEnabled } from '@/server/checkout.server'
import {
  finalizePaidOrder,
  FinalizePaidOrderError,
} from '@/server/finalize-order.server'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { getLockStore, type LockStore } from '@/server/redis'

const SimulatePaymentSchema = z.object({
  orderRef: z.string().trim().min(1, 'orderRef is required'),
  state: z.enum(['COMPLETE', 'FAILED', 'CANCELLED']).default('COMPLETE'),
})

export async function handleDevSimulatePaymentPost(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  const env = getEnv()
  if (!isPaymentSimulatorEnabled(env)) {
    return Response.json(
      {
        ok: false,
        error:
          'Payment simulation is disabled in production or when live IntaSend keys are configured',
      },
      { status: 403 },
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 },
    )
  }

  const parsed = SimulatePaymentSchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? 'Invalid simulation request',
      },
      { status: 400 },
    )
  }

  const { orderRef, state } = parsed.data
  const [order] = await database
    .select()
    .from(orders)
    .where(eq(orders.ref_code, orderRef))
    .limit(1)

  if (state === 'FAILED' || state === 'CANCELLED') {
    if (order && order.product_id && order.status === 'PENDING_PAY') {
      await lockStore.releaseStockLock(order.product_id, order.ref_code)
    }
    return Response.json({
      ok: true,
      orderRef,
      state,
      status: order?.status ?? 'UNKNOWN',
    })
  }

  if (!order) {
    return Response.json(
      { ok: false, error: 'Order not found', code: 'ORDER_NOT_FOUND' },
      { status: 404 },
    )
  }

  try {
    const result = await finalizePaidOrder(order.id, {
      database,
      lockStore,
      invoiceId: `IS-SIM-${orderRef}`,
    })

    if (result.idempotent) {
      return Response.json({
        ok: true,
        idempotent: true,
        orderRef: result.order.ref_code,
        status: result.order.status,
      })
    }

    return Response.json({
      ok: true,
      idempotent: false,
      orderRef: result.order.ref_code,
      status: result.order.status,
      trackingToken: result.order.tracking_token,
      trackingUrl: result.trackingUrl,
      ...(result.externalOrderId
        ? { externalOrderId: result.externalOrderId }
        : {}),
      ...(result.externalOrderName
        ? { externalOrderName: result.externalOrderName }
        : {}),
    })
  } catch (err) {
    if (err instanceof FinalizePaidOrderError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to simulate order payment',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/dev/simulate-payment')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleDevSimulatePaymentPost(request, db)
      },
    },
  },
})
