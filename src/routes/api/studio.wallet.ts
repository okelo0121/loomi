import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { getCreatorWallet, toHttpErrorResponse } from '@/server/studio.server'

export async function handleStudioWalletGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)
    const wallet = await getCreatorWallet(database, auth.creator.id)
    return Response.json({
      ok: true,
      ...wallet,
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/wallet')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioWalletGet(request, db)
      },
    },
  },
})
