import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { requireCreatorSession, UnauthorizedError } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  buildShopifyAuthorizeUrl,
  createShopifyOAuthState,
  normalizeShopifyShopDomain,
  StoreSyncError,
} from '@/server/providers/store-sync'

export async function handleShopifyAuthGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  loadLocalEnvFiles()

  try {
    const { creator } = await requireCreatorSession(request, database)

    const env = getEnv()
    if (!env.providers.shopifyOAuth) {
      return Response.json(
        {
          ok: false,
          error:
            'Shopify OAuth is not configured. Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env.',
        },
        { status: 400 },
      )
    }

    const url = new URL(request.url)
    const rawShop = url.searchParams.get('shop') ?? ''
    const shop = normalizeShopifyShopDomain(rawShop)

    const { state, cookie } = createShopifyOAuthState({
      creatorId: creator.id,
      shop,
    })

    const authorizeUrl = buildShopifyAuthorizeUrl({ shop, state })
    const headers = new Headers()
    headers.set('Location', authorizeUrl)
    headers.append('Set-Cookie', cookie)

    return new Response(null, { status: 302, headers })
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
          err instanceof Error
            ? err.message
            : 'Failed to initiate Shopify OAuth',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/store/shopify-auth')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleShopifyAuthGet(request, db)
      },
    },
  },
})
