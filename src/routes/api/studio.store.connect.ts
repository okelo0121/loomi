import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession, UnauthorizedError } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { StoreSyncError } from '@/server/providers/store-sync'
import {
  connectExternalStore,
  disconnectExternalStore,
  listCreatorStoreConnections,
} from '@/server/store-connect.server'

const ConnectWooSchema = z.object({
  platform: z.literal('woocommerce'),
  storeUrl: z.string().trim().min(1, 'Store URL is required'),
  consumerKey: z.string().trim().min(1, 'WooCommerce Consumer Key is required'),
  consumerSecret: z
    .string()
    .trim()
    .min(1, 'WooCommerce Consumer Secret is required'),
})

const ConnectShopifySchema = z.object({
  platform: z.literal('shopify'),
  storeUrl: z.string().trim().min(1, 'Shopify store URL is required'),
  adminAccessToken: z
    .string()
    .trim()
    .min(1, 'Shopify Admin Access Token is required'),
})

const ConnectStoreRequestSchema = z.discriminatedUnion('platform', [
  ConnectWooSchema,
  ConnectShopifySchema,
])

export async function handleStudioStoreConnectGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const { creator } = await requireCreatorSession(request, database)
    const connections = await listCreatorStoreConnections(database, creator.id)
    return Response.json({ ok: true, connections })
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return Response.json({ ok: false, error: err.message }, { status: 401 })
    }
    return Response.json(
      { ok: false, error: 'Failed to load store connections' },
      { status: 500 },
    )
  }
}

export async function handleStudioStoreConnectPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const { creator } = await requireCreatorSession(request, database)

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body' },
        { status: 400 },
      )
    }

    const parsed = ConnectStoreRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ?? 'Invalid store connection input',
        },
        { status: 400 },
      )
    }

    const result = await connectExternalStore(database, creator.id, parsed.data)

    return Response.json(
      {
        ok: true,
        ...result,
      },
      { status: 201 },
    )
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
          err instanceof Error ? err.message : 'Failed to connect store',
      },
      { status: 500 },
    )
  }
}

export async function handleStudioStoreConnectDelete(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const { creator } = await requireCreatorSession(request, database)

    const url = new URL(request.url)
    let connectionId = url.searchParams.get('connectionId')?.trim() ?? ''
    if (!connectionId) {
      try {
        const body = (await request.json()) as { connectionId?: unknown }
        if (typeof body?.connectionId === 'string') {
          connectionId = body.connectionId.trim()
        }
      } catch {
        // empty body allowed when query param is provided
      }
    }

    if (!connectionId) {
      return Response.json(
        { ok: false, error: 'connectionId is required' },
        { status: 400 },
      )
    }

    const disconnected = await disconnectExternalStore(
      database,
      creator.id,
      connectionId,
    )

    return Response.json({ ok: true, connection: disconnected })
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
      { ok: false, error: 'Failed to disconnect store' },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/studio/store/connect')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioStoreConnectGet(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioStoreConnectPost(request, db)
      },
      DELETE: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioStoreConnectDelete(request, db)
      },
    },
  },
})
