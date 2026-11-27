import { createFileRoute } from '@tanstack/react-router'
import { db, type LoomiDb } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { buildClearSessionCookie, getCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export async function handleAuthSessionGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  loadLocalEnvFiles()
  const env = getEnv()
  const session = await getCreatorSession(request, database)

  if (!session) {
    return Response.json({
      authenticated: false,
      creator: null,
      isHandleClaimed: false,
      providers: {
        googleOAuth: env.providers.googleOAuth,
        africasTalking: env.providers.africasTalking,
      },
    })
  }

  return Response.json({
    authenticated: true,
    creator: session.creator,
    isHandleClaimed: session.isHandleClaimed,
    providers: {
      googleOAuth: env.providers.googleOAuth,
      africasTalking: env.providers.africasTalking,
    },
  })
}

export function handleAuthSessionDelete(): Response {
  return Response.json(
    { ok: true, authenticated: false },
    {
      headers: {
        'Set-Cookie': buildClearSessionCookie(),
      },
    },
  )
}

export const Route = createFileRoute('/api/auth/session')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleAuthSessionGet(request, db)
      },
      DELETE: async () => handleAuthSessionDelete(),
    },
  },
})
