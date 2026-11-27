import { createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import {
  EscrowTransitionError,
  processEscrowRelease,
} from '@/server/escrow-processor'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export async function handleOrderConfirmPost(
  token: string,
  database: LoomiDb = db,
): Promise<Response> {
  const cleanToken = token.trim()
  if (!cleanToken) {
    return Response.json(
      {
        ok: false,
        error: 'Tracking token is required',
        code: 'MISSING_TOKEN',
      },
      { status: 400 },
    )
  }

  const [order] = await database
    .select()
    .from(orders)
    .where(eq(orders.tracking_token, cleanToken))
    .limit(1)

  if (!order) {
    return Response.json(
      {
        ok: false,
        error: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      },
      { status: 404 },
    )
  }

  try {
    const result = await processEscrowRelease(order.id, {
      buyerConfirmed: true,
      db: database,
      throwOnBlocked: true,
    })

    return Response.json({
      ok: true,
      orderId: order.id,
      orderRef: order.ref_code,
      trackingToken: order.tracking_token,
      status: result.status,
      released: result.released,
      idempotent: result.idempotent,
    })
  } catch (err) {
    if (err instanceof EscrowTransitionError) {
      return Response.json(
        {
          ok: false,
          error: err.message,
          code: err.code,
        },
        { status: err.status },
      )
    }

    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to confirm order receipt',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/orders/$token/confirm')({
  server: {
    handlers: {
      POST: async ({ params }) => {
        await ensureSeededRuntimeDb()
        return handleOrderConfirmPost(params.token, db)
      },
    },
  },
})
