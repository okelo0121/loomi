import { createFileRoute } from '@tanstack/react-router'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'

function getSmsProviderMode(env: ReturnType<typeof getEnv>) {
  if (env.providers.mobilesasa) return 'mobilesasa' as const
  if (env.providers.africasTalking) return 'africas_talking' as const
  return 'mock' as const
}

export function handleDevSmsOutboxGet(request: Request): Response {
  loadLocalEnvFiles()
  const env = getEnv()
  const hasLiveSms = env.providers.mobilesasa || env.providers.africasTalking
  if (env.NODE_ENV === 'production' && hasLiveSms) {
    return Response.json(
      { ok: false, error: 'SMS outbox inspection is disabled in production' },
      { status: 403 },
    )
  }

  const url = new URL(request.url)
  const to = url.searchParams.get('to') ?? undefined
  const entries = getSmsOutbox({ to })

  return Response.json({
    ok: true,
    mode: getSmsProviderMode(env),
    count: entries.length,
    entries,
  })
}

export function handleDevSmsOutboxDelete(): Response {
  loadLocalEnvFiles()
  const env = getEnv()
  const hasLiveSms = env.providers.mobilesasa || env.providers.africasTalking
  if (env.NODE_ENV === 'production' && hasLiveSms) {
    return Response.json(
      { ok: false, error: 'SMS outbox inspection is disabled in production' },
      { status: 403 },
    )
  }

  clearSmsOutbox()
  return Response.json({ ok: true, cleared: true })
}

export const Route = createFileRoute('/api/dev/sms-outbox')({
  server: {
    handlers: {
      GET: async ({ request }) => handleDevSmsOutboxGet(request),
      DELETE: async () => handleDevSmsOutboxDelete(),
    },
  },
})
