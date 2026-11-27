import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { processInboundStoreWebhook } from '@/server/store-connect.server'

export async function handleStoreWebhookPost(
  request: Request,
  connectionId: string,
  database: LoomiDb = db,
): Promise<Response> {
  const rawBody = await request.text()
  const result = await processInboundStoreWebhook(
    database,
    connectionId,
    request,
    rawBody,
  )
  return Response.json(result.body, { status: result.status })
}

export const Route = createFileRoute('/api/webhooks/store/$connectionId')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        await ensureSeededRuntimeDb()
        return handleStoreWebhookPost(request, params.connectionId, db)
      },
    },
  },
})
