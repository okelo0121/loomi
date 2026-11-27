import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import {
  buildClearGoogleOAuthStateCookie,
  buildGoogleAuthUrl,
  buildSessionCookie,
  createGoogleOAuthState,
  exchangeGoogleCodeForEmail,
  findOrCreateCreatorByEmail,
  verifyGoogleOAuthState,
} from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

const MockGoogleSignInSchema = z.object({
  email: z.string().email('Valid email address is required'),
  name: z.string().optional(),
})

function buildAuthErrorRedirect(
  origin: string,
  errorCode: string,
  opts?: { handle?: string; redirect?: string },
): Response {
  const target = new URL('/auth', origin)
  target.searchParams.set('error', errorCode)
  if (opts?.handle) {
    target.searchParams.set('handle', opts.handle)
  }
  if (opts?.redirect) {
    target.searchParams.set('redirect', opts.redirect)
  }

  const headers = new Headers()
  headers.set('Location', target.toString())
  headers.append('Set-Cookie', buildClearGoogleOAuthStateCookie())
  return new Response(null, { status: 302, headers })
}

export async function handleAuthGoogleGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  loadLocalEnvFiles()
  const env = getEnv()
  const url = new URL(request.url)
  const start = url.searchParams.get('start')
  const code = url.searchParams.get('code')
  const oauthError = url.searchParams.get('error')
  const stateParam = url.searchParams.get('state')

  if (start === '1') {
    if (!env.providers.googleOAuth) {
      return Response.json(
        {
          ok: false,
          error:
            'Google OAuth is in local simulator mode. Submit email via POST /api/auth/google.',
        },
        { status: 400 },
      )
    }

    const { state, cookie } = createGoogleOAuthState({
      handle: url.searchParams.get('handle'),
      redirect: url.searchParams.get('redirect'),
    })
    const authUrl = buildGoogleAuthUrl(state)

    const headers = new Headers()
    headers.set('Location', authUrl)
    headers.append('Set-Cookie', cookie)
    return new Response(null, { status: 302, headers })
  }

  if (oauthError) {
    const verifiedState = verifyGoogleOAuthState(stateParam, request)
    return buildAuthErrorRedirect(
      url.origin,
      oauthError === 'access_denied' ? 'google_cancelled' : 'google_failed',
      verifiedState
        ? { handle: verifiedState.handle, redirect: verifiedState.redirect }
        : undefined,
    )
  }

  if (code) {
    if (!env.providers.googleOAuth) {
      return Response.json(
        { ok: false, error: 'Google OAuth credentials are not configured' },
        { status: 400 },
      )
    }

    const verifiedState = verifyGoogleOAuthState(stateParam, request)
    if (!verifiedState) {
      return buildAuthErrorRedirect(url.origin, 'invalid_state')
    }

    try {
      const { email, picture } = await exchangeGoogleCodeForEmail(code)
      const { creator, isHandleClaimed } = await findOrCreateCreatorByEmail(
        database,
        email,
        { avatarUrl: picture },
      )
      const sessionCookie = buildSessionCookie({
        creatorId: creator.id,
        handle: creator.handle,
      })

      let destinationPath = '/studio'
      if (verifiedState.handle && !isHandleClaimed) {
        destinationPath = `/studio/settings?handle=${encodeURIComponent(verifiedState.handle)}`
      } else if (!isHandleClaimed) {
        destinationPath = '/studio/settings'
      } else if (verifiedState.redirect) {
        destinationPath = verifiedState.redirect
      }

      const redirectTarget = new URL(destinationPath, url.origin).toString()
      const headers = new Headers()
      headers.set('Location', redirectTarget)
      headers.append('Set-Cookie', sessionCookie)
      headers.append('Set-Cookie', buildClearGoogleOAuthStateCookie())

      return new Response(null, { status: 302, headers })
    } catch {
      return buildAuthErrorRedirect(url.origin, 'google_failed', {
        handle: verifiedState.handle,
        redirect: verifiedState.redirect,
      })
    }
  }

  return Response.json(
    { ok: false, error: 'Missing start=1 or code query parameter' },
    { status: 400 },
  )
}

export async function handleAuthGooglePost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  loadLocalEnvFiles()
  const env = getEnv()
  if (env.NODE_ENV === 'production') {
    return Response.json(
      {
        ok: false,
        error: 'Mock Google sign-in is disabled in production',
      },
      { status: 403 },
    )
  }

  if (env.providers.googleOAuth) {
    return Response.json(
      {
        ok: false,
        error:
          'Google OAuth is configured in live mode; redirect to GET /api/auth/google?start=1',
      },
      { status: 400 },
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 },
    )
  }

  const parsed = MockGoogleSignInSchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Valid email is required',
      },
      { status: 400 },
    )
  }

  const { creator, isHandleClaimed } = await findOrCreateCreatorByEmail(
    database,
    parsed.data.email,
  )

  const cookie = buildSessionCookie({
    creatorId: creator.id,
    handle: creator.handle,
  })

  return Response.json(
    {
      ok: true,
      mode: 'mock',
      creator,
      isHandleClaimed,
    },
    {
      headers: {
        'Set-Cookie': cookie,
      },
    },
  )
}

export const Route = createFileRoute('/api/auth/google')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleAuthGoogleGet(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleAuthGooglePost(request, db)
      },
    },
  },
})
