import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { db } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { getCreatorSession, parseSessionFromRequest } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export interface AuthSessionStatus {
  authenticated: boolean
  isHandleClaimed: boolean
  googleOAuthEnabled: boolean
}

export const getAuthSessionStatusFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<AuthSessionStatus> => {
    loadLocalEnvFiles()
    const env = getEnv()
    const request = getRequest()

    // Fast path: if there is no valid signed session cookie, skip DB work completely
    // so `/` and `/auth` render immediately without requiring a database roundtrip.
    const parsedSession = request ? parseSessionFromRequest(request) : null
    if (!parsedSession) {
      return {
        authenticated: false,
        isHandleClaimed: false,
        googleOAuthEnabled: env.providers.googleOAuth,
      }
    }

    await ensureSeededRuntimeDb()
    const session = request ? await getCreatorSession(request, db) : null
    return {
      authenticated: Boolean(session),
      isHandleClaimed: Boolean(session?.isHandleClaimed),
      googleOAuthEnabled: env.providers.googleOAuth,
    }
  },
)
