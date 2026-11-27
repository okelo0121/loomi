import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { CREATOR_ROLES, PAYOUT_METHODS } from '@/db/schema'
import { buildSessionCookie, requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  getCreatorProfile,
  toHttpErrorResponse,
  updateCreatorProfile,
} from '@/server/studio.server'

const UpdateProfileSchema = z.object({
  handle: z.string().optional(),
  role: z.enum(CREATOR_ROLES).optional(),
  payout_method: z.enum(PAYOUT_METHODS).optional(),
  payout_destination: z.string().nullable().optional(),
  paystack_subaccount_code: z.string().nullable().optional(),
  paystack_settlement_bank: z.string().nullable().optional(),
  paystack_account_number: z.string().nullable().optional(),
  paystack_business_name: z.string().nullable().optional(),
  pickup_locker_id: z.string().nullable().optional(),
  fit_note: z.string().nullable().optional(),
})

export async function handleStudioProfileGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)
    const profile = await getCreatorProfile(database, auth.creator.id)
    return Response.json({ ok: true, ...profile })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export async function handleStudioProfilePost(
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

    const parsed = UpdateProfileSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid profile payload',
        },
        { status: 400 },
      )
    }

    const updated = await updateCreatorProfile(
      database,
      auth.creator.id,
      parsed.data,
    )

    const refreshedCookie = buildSessionCookie({
      creatorId: updated.creator.id,
      handle: updated.creator.handle,
    })

    return Response.json(
      { ok: true, ...updated },
      {
        headers: {
          'Set-Cookie': refreshedCookie,
        },
      },
    )
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/profile')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioProfileGet(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioProfilePost(request, db)
      },
    },
  },
})
