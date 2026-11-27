import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { db } from '@/db'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { getCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export interface AuthSessionStatus {
  authenticated: boolean
  isHandleClaimed: boolean
  googleOAuthEnabled: boolean
}

export const getAuthSessionStatusFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<AuthSessionStatus> => {
    loadLocalEnvFiles()
    await ensureSeededRuntimeDb()
    const env = getEnv()
    const request = getRequest()
    const session = request ? await getCreatorSession(request, db) : null
    return {
      authenticated: Boolean(session),
      isHandleClaimed: Boolean(session?.isHandleClaimed),
      googleOAuthEnabled: env.providers.googleOAuth,
    }
  },
)
