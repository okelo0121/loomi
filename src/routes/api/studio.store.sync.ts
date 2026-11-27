import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession, UnauthorizedError } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { StoreSyncError } from '@/server/providers/store-sync'
import { syncExternalStoreCatalog } from '@/server/store-connect.server'

export async function handleStudioStoreSyncPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const { creator } = await requireCreatorSession(request, database)

    let connectionId: string | undefined
    const rawText = await request.text().catch(() => '')
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText) as { connectionId?: unknown }
        if (
          typeof parsed?.connectionId === 'string' &&
          parsed.connectionId.trim()
        ) {
          connectionId = parsed.connectionId.trim()
        }
      } catch {
        return Response.json(
          { ok: false, error: 'Invalid JSON request body' },
          { status: 400 },
        )
      }
    }

    const summary = await syncExternalStoreCatalog(
      database,
      creator.id,
      connectionId,
    )

    return Response.json({
      ok: true,
      ...summary,
    })
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return Response.json({ ok: false, error: err.message }, { status: 401 })
    }
    if (err instanceof StoreSyncError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : 'Failed to sync store catalog',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/studio/store/sync')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioStoreSyncPost(request, db)
      },
    },
  },
})
