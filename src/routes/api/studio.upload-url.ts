import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { createDirectUploadUrl } from '@/server/providers/cloudflare-stream'
import { toHttpErrorResponse } from '@/server/studio.server'

export async function handleStudioUploadUrlPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)

    let maxDurationSeconds: number | undefined
    try {
      const text = await request.text()
      if (text.trim().length > 0) {
        const parsed = JSON.parse(text) as { maxDurationSeconds?: unknown }
        if (
          typeof parsed.maxDurationSeconds === 'number' &&
          Number.isInteger(parsed.maxDurationSeconds) &&
          parsed.maxDurationSeconds > 0
        ) {
          maxDurationSeconds = parsed.maxDurationSeconds
        }
      }
    } catch {
      // Ignore optional body parse errors if body wasn't JSON
    }

    const result = await createDirectUploadUrl({
      creatorId: auth.creator.id,
      maxDurationSeconds,
    })

    return Response.json({
      ok: true,
      ...result,
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/upload-url')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioUploadUrlPost(request, db)
      },
    },
  },
})
