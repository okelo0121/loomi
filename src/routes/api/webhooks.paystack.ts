import { createFileRoute } from '@tanstack/react-router'
import { eq, or } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import {
  finalizePaidOrder,
  FinalizePaidOrderError,
} from '@/server/finalize-order.server'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { verifyPaystackWebhookSignature } from '@/server/providers/paystack'
import { getLockStore, type LockStore } from '@/server/redis'

const PaystackWebhookSchema = z.object({
  event: z.string().trim().min(1),
  data: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      reference: z.string().trim().min(1).optional(),
      status: z.string().optional(),
      amount: z.number().optional(),
      currency: z.string().optional(),
      channel: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
})

export async function handlePaystackWebhookPost(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  const rawBody = await request.text()
  const signature = request.headers.get('x-paystack-signature')

  if (!verifyPaystackWebhookSignature(rawBody, signature)) {
    return Response.json(
      { ok: false, error: 'Invalid Paystack webhook signature' },
      { status: 401 },
    )
  }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(rawBody)
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON webhook payload' },
      { status: 400 },
    )
  }

  const parsed = PaystackWebhookSchema.safeParse(rawJson)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ??
          'Invalid Paystack webhook payload',
      },
      { status: 400 },
    )
  }

  const eventName = parsed.data.event.toLowerCase()
  const data = parsed.data.data
  const reference =
    data?.reference ??
    (typeof data?.metadata?.orderRef === 'string'
      ? data.metadata.orderRef.trim()
      : undefined)

  if (!reference) {
    return Response.json({
      ok: true,
      event: eventName,
      ignored: true,
      reason: 'Missing transaction reference',
    })
  }

  const [order] = await database
    .select()
    .from(orders)
    .where(
      or(eq(orders.ref_code, reference), eq(orders.intasend_invoice_id, reference)),
    )
    .limit(1)

  if (
    eventName === 'charge.failed' ||
    eventName === 'charge.abandoned' ||
    eventName === 'charge.reversed'
  ) {
    if (order && order.product_id && order.status === 'PENDING_PAY') {
      await lockStore.releaseStockLock(order.product_id, order.ref_code)
    }
    return Response.json({
      ok: true,
      event: eventName,
      orderRef: order?.ref_code ?? reference,
      status: order?.status ?? 'UNKNOWN',
    })
  }

  if (eventName !== 'charge.success') {
    return Response.json({
      ok: true,
      event: eventName,
      orderRef: order?.ref_code ?? reference,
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
    const invoiceId =
      data?.id !== undefined && data?.id !== null
        ? `PS-${String(data.id)}`
        : reference

    const result = await finalizePaidOrder(order.id, {
      database,
      lockStore,
      invoiceId,
      targetStatus: 'SETTLED_INSTANT',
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
            : 'Failed to process Paystack webhook',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/webhooks/paystack')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handlePaystackWebhookPost(request, db)
      },
    },
  },
})
