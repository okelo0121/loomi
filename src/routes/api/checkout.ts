import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { CheckoutHttpError, executeCheckout } from '@/server/checkout.server'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { getLockStore, type LockStore } from '@/server/redis'

export async function handleCheckoutPost(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
  nowMs?: number,
): Promise<Response> {
  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 },
    )
  }

  try {
    const result = await executeCheckout(rawBody, {
      db: database,
      lockStore,
      nowMs,
    })
    return Response.json(result.payload, { status: result.status })
  } catch (err) {
    if (err instanceof CheckoutHttpError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : 'Unable to initiate checkout',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/checkout')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleCheckoutPost(request, db)
      },
    },
  },
})
