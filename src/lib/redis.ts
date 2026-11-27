import { Redis } from '@upstash/redis'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'

let upstashSingleton: Redis | null = null
let upstashSignature: string | null = null

function getOrCreateUpstashClient(allowUnconfigured: boolean): Redis | null {
  loadLocalEnvFiles()
  const env = getEnv()

  if (!env.providers.upstashRedis) {
    if (!allowUnconfigured) {
      return null
    }
    return Redis.fromEnv()
  }

  const signature = `${env.UPSTASH_REDIS_REST_URL}|${env.UPSTASH_REDIS_REST_TOKEN}`
  if (!upstashSingleton || upstashSignature !== signature) {
    upstashSingleton = new Redis({
      url: env.UPSTASH_REDIS_REST_URL!,
      token: env.UPSTASH_REDIS_REST_TOKEN!,
    })
    upstashSignature = signature
  }
  return upstashSingleton
}

/**
 * Returns the shared Upstash Redis client when `UPSTASH_REDIS_REST_URL` and
 * `UPSTASH_REDIS_REST_TOKEN` are configured, or `null` otherwise (e.g. in
 * isolated unit tests that use in-memory stores).
 */
export function getUpstashRedis(): Redis | null {
  return getOrCreateUpstashClient(false)
}

/**
 * Shared Upstash Redis REST client (`Redis.fromEnv()` semantics).
 *
 * Lazily initialized on first command so importing this module in unit tests
 * without Upstash env vars does not emit missing-env warnings.
 */
export const redis: Redis = new Proxy({} as Redis, {
  get(_target, prop, receiver) {
    const client = getOrCreateUpstashClient(true)!
    const value = Reflect.get(client, prop, receiver)
    return typeof value === 'function' ? value.bind(client) : value
  },
})
