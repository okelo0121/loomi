import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { CURRENCIES } from '@/db/schema'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  toHttpErrorResponse,
  withdrawFromWallet,
} from '@/server/studio.server'

const WithdrawSchema = z.object({
  amount: z.number().int().positive('Withdrawal amount must be positive'),
  currency: z.enum(CURRENCIES),
  idempotencyKey: z.string().min(1, 'idempotencyKey is required'),
})

export async function handleStudioWithdrawPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body' },
        { status: 400 },
      )
    }

    const parsed = WithdrawSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ?? 'Invalid withdrawal request',
        },
        { status: 400 },
      )
    }

    const result = await withdrawFromWallet(
      database,
      auth.creator.id,
      parsed.data,
    )

    return Response.json({
      ok: true,
      ...result,
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/withdraw')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioWithdrawPost(request, db)
      },
    },
  },
})
