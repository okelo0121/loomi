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
import { verifyPaystackTransaction } from '@/server/providers/paystack'
import { getLockStore, type LockStore } from '@/server/redis'

const VerifyPaystackBodySchema = z.object({
  reference: z.string().trim().min(1, 'reference is required'),
})

export async function handlePaystackVerify(
  reference: string,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  const cleanRef = reference.trim()
  if (!cleanRef) {
    return Response.json(
      { ok: false, error: 'Missing required reference parameter' },
      { status: 400 },
    )
  }

  const [order] = await database
    .select()
    .from(orders)
    .where(
      or(eq(orders.ref_code, cleanRef), eq(orders.intasend_invoice_id, cleanRef)),
    )
    .limit(1)

  if (!order) {
    return Response.json(
      { ok: false, error: 'Order not found', code: 'ORDER_NOT_FOUND' },
      { status: 404 },
    )
  }

  if (order.status !== 'PENDING_PAY') {
    return Response.json({
      ok: true,
      verified: true,
      idempotent: true,
      orderRef: order.ref_code,
      status: order.status,
      trackingToken: order.tracking_token,
      ...(order.external_order_id
        ? { externalOrderId: order.external_order_id }
        : {}),
    })
  }

  try {
    const verification = await verifyPaystackTransaction(cleanRef)

    if (verification.status !== 'success') {
      return Response.json({
        ok: true,
        verified: false,
        paystackStatus: verification.status,
        orderRef: order.ref_code,
        status: order.status,
        gatewayResponse: verification.gatewayResponse,
      })
    }

    const result = await finalizePaidOrder(order.id, {
      database,
      lockStore,
      invoiceId: verification.transactionId
        ? `PS-${verification.transactionId}`
        : verification.reference,
      targetStatus: 'SETTLED_INSTANT',
    })

    return Response.json({
      ok: true,
      verified: true,
      idempotent: result.idempotent,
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
            : 'Failed to verify Paystack transaction',
      },
      { status: 502 },
    )
  }
}

export async function handlePaystackVerifyRequest(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  const url = new URL(request.url)
  let reference = url.searchParams.get('reference')?.trim() ?? ''

  if (!reference && request.method !== 'GET') {
    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body' },
        { status: 400 },
      )
    }
    const parsed = VerifyPaystackBodySchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ?? 'Missing transaction reference',
        },
        { status: 400 },
      )
    }
    reference = parsed.data.reference
  }

  return handlePaystackVerify(reference, database, lockStore)
}

export const Route = createFileRoute('/api/payments/paystack/verify')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handlePaystackVerifyRequest(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handlePaystackVerifyRequest(request, db)
      },
    },
  },
})
