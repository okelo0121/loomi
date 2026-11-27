import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  buildClearShopifyOAuthStateCookie,
  exchangeShopifyOAuthCode,
  normalizeShopifyShopDomain,
  StoreSyncError,
  verifyShopifyOAuthHmac,
  verifyShopifyOAuthState,
} from '@/server/providers/store-sync'
import { completeShopifyOAuthConnection } from '@/server/store-connect.server'

function buildSettingsRedirect(
  origin: string,
  params: Record<string, string>,
): Response {
  const target = new URL('/studio/settings', origin)
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v)
  }
  const headers = new Headers()
  headers.set('Location', target.toString())
  headers.append('Set-Cookie', buildClearShopifyOAuthStateCookie())
  return new Response(null, { status: 302, headers })
}

export async function handleShopifyCallbackGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  loadLocalEnvFiles()

  const env = getEnv()
  if (!env.providers.shopifyOAuth || !env.SHOPIFY_CLIENT_SECRET) {
    return Response.json(
      { ok: false, error: 'Shopify OAuth credentials are not configured' },
      { status: 400 },
    )
  }

  const url = new URL(request.url)
  const rawShop = url.searchParams.get('shop') ?? ''
  const code = url.searchParams.get('code')?.trim() ?? ''
  const stateParam = url.searchParams.get('state')

  // 1. Verify Shopify HMAC query signature
  if (!verifyShopifyOAuthHmac(url, env.SHOPIFY_CLIENT_SECRET)) {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    headers.append('Set-Cookie', buildClearShopifyOAuthStateCookie())
    return new Response(
      JSON.stringify({
        ok: false,
        error: 'Invalid Shopify OAuth HMAC signature',
      }),
      { status: 401, headers },
    )
  }

  // 2. Verify signed HttpOnly CSRF state cookie
  const verifiedState = verifyShopifyOAuthState(stateParam, request)
  if (!verifiedState) {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    headers.append('Set-Cookie', buildClearShopifyOAuthStateCookie())
    return new Response(
      JSON.stringify({
        ok: false,
        error: 'Invalid or expired Shopify OAuth state cookie',
      }),
      { status: 401, headers },
    )
  }

  if (!code) {
    return buildSettingsRedirect(url.origin, {
      store: 'error',
      reason: 'missing_code',
    })
  }

  let shop: string
  try {
    shop = normalizeShopifyShopDomain(rawShop)
  } catch {
    return buildSettingsRedirect(url.origin, {
      store: 'error',
      reason: 'invalid_shop',
    })
  }

  if (shop !== verifiedState.shop) {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    headers.append('Set-Cookie', buildClearShopifyOAuthStateCookie())
    return new Response(
      JSON.stringify({
        ok: false,
        error: 'Shopify shop domain does not match OAuth state',
      }),
      { status: 401, headers },
    )
  }

  try {
    // 3. Exchange authorization code for permanent Admin API access token
    const { accessToken } = await exchangeShopifyOAuthCode(shop, code)

    // 4. Encrypt & save connection, auto-import active products, register webhooks
    await completeShopifyOAuthConnection(
      database,
      verifiedState.creatorId,
      shop,
      accessToken,
    )

    // 5. Redirect back to Studio Settings
    return buildSettingsRedirect(url.origin, { store: 'connected' })
  } catch (err) {
    console.error('[loomi/shopify-callback] OAuth completion failed:', err)
    const reason =
      err instanceof StoreSyncError ? err.code.toLowerCase() : 'oauth_failed'
    return buildSettingsRedirect(url.origin, {
      store: 'error',
      reason,
    })
  }
}

export const Route = createFileRoute('/api/store/shopify-callback')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleShopifyCallbackGet(request, db)
      },
    },
  },
})
