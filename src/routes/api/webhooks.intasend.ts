import { createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import {
  finalizePaidOrder,
  FinalizePaidOrderError,
} from '@/server/finalize-order.server'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { verifyWebhookChallenge } from '@/server/providers/intasend'
import { getLockStore, type LockStore } from '@/server/redis'

const IntasendWebhookSchema = z.object({
  challenge: z.unknown().optional(),
  state: z.string().optional(),
  status: z.string().optional(),
  api_ref: z.string().trim().min(1).optional(),
  orderRef: z.string().trim().min(1).optional(),
  invoice_id: z.string().trim().min(1).optional(),
})

export async function handleIntasendWebhookPost(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON webhook payload' },
      { status: 400 },
    )
  }

  if (!verifyWebhookChallenge(rawBody)) {
    return Response.json(
      { ok: false, error: 'Invalid IntaSend webhook challenge' },
      { status: 401 },
    )
  }

  const parsed = IntasendWebhookSchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid webhook payload',
      },
      { status: 400 },
    )
  }

  const orderRef = parsed.data.api_ref ?? parsed.data.orderRef
  if (!orderRef) {
    return Response.json(
      { ok: false, error: 'Missing api_ref or orderRef' },
      { status: 400 },
    )
  }

  const state = (parsed.data.state ?? parsed.data.status ?? '')
    .trim()
    .toUpperCase()

  if (!state) {
    return Response.json(
      { ok: false, error: 'Missing payment state' },
      { status: 400 },
    )
  }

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

  if (state !== 'COMPLETE' && state !== 'COMPLETED') {
    return Response.json({
      ok: true,
      orderRef,
      state,
      ignored: true,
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
      invoiceId: parsed.data.invoice_id,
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
            : 'Failed to process IntaSend webhook',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/webhooks/intasend')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleIntasendWebhookPost(request, db)
      },
    },
  },
})
