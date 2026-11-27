import '@tanstack/react-start/server-only'
import { timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Redis as UpstashRedis } from '@upstash/redis'
import type Redis from 'ioredis'
import { getEnv } from '@/lib/env'
import { getUpstashRedis } from '@/lib/redis'

export type ClockFn = () => number

export interface TryReserveStockUnitInput {
  productId: string
  reservationId: string
  availablePgStock: number
  ttlSec?: number
  nowMs?: number
}

export interface TryReserveStockUnitResult {
  acquired: boolean
  activeLocks: number
  availableAfterReserve: number
}

export interface LockStore {
  acquireStockLock(
    productId: string,
    reservationId: string,
    ttlSec?: number,
    nowMs?: number,
  ): Promise<boolean>
  countActiveStockLocks(productId: string, nowMs?: number): Promise<number>
  releaseStockLock(productId: string, reservationId: string): Promise<boolean>
  tryReserveStockUnit(
    input: TryReserveStockUnitInput,
  ): Promise<TryReserveStockUnitResult>
  getIdempotency<T>(
    scope: string,
    key: string,
    nowMs?: number,
  ): Promise<T | null>
  setIdempotency<T>(
    scope: string,
    key: string,
    payload: T,
    ttlSec?: number,
    nowMs?: number,
  ): Promise<void>
  acquireIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
    ttlSec?: number,
    nowMs?: number,
  ): Promise<boolean>
  releaseIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
  ): Promise<boolean>
  setOtp(
    phone: string,
    code: string,
    ttlSec?: number,
    nowMs?: number,
  ): Promise<void>
  verifyOtp(phone: string, code: string, nowMs?: number): Promise<boolean>
}

interface StockLockEntry {
  productId: string
  reservationId: string
  expiresAt: number
}

interface KvEntry {
  value: string
  expiresAt: number
}

function stockLockKey(productId: string, reservationId: string): string {
  return `loomi:lock:{${productId}}:${reservationId}`
}

function stockLockSetKey(productId: string): string {
  return `loomi:lockset:{${productId}}`
}

function idempotencyKey(scope: string, key: string): string {
  return `loomi:idemp:${scope}:${key}`
}

function idempotencyInFlightKey(scope: string, key: string): string {
  return `loomi:idemp:inflight:${scope}:${key}`
}

function otpKey(phone: string): string {
  return `loomi:otp:${phone.trim()}`
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

export class MemoryLockStore implements LockStore {
  private readonly locks = new Map<string, StockLockEntry>()
  private readonly kv = new Map<string, KvEntry>()
  private readonly clock: ClockFn

  constructor(opts?: { now?: ClockFn }) {
    this.clock = opts?.now ?? Date.now
  }

  private getNow(nowMs?: number): number {
    return nowMs ?? this.clock()
  }

  private pruneProductLocks(productId: string, now: number): number {
    let active = 0
    for (const [key, entry] of this.locks.entries()) {
      if (entry.productId !== productId) continue
      if (now >= entry.expiresAt) {
        this.locks.delete(key)
      } else {
        active += 1
      }
    }
    return active
  }

  acquireStockLockSync(
    productId: string,
    reservationId: string,
    ttlSec: number = getEnv().STOCK_RESERVATION_TTL_SEC,
    nowMs?: number,
  ): boolean {
    const now = this.getNow(nowMs)
    const key = stockLockKey(productId, reservationId)
    const existing = this.locks.get(key)
    if (existing && now < existing.expiresAt) {
      return false
    }

    this.locks.set(key, {
      productId,
      reservationId,
      expiresAt: now + ttlSec * 1000,
    })
    return true
  }

  countActiveStockLocksSync(productId: string, nowMs?: number): number {
    const now = this.getNow(nowMs)
    return this.pruneProductLocks(productId, now)
  }

  releaseStockLockSync(productId: string, reservationId: string): boolean {
    const key = stockLockKey(productId, reservationId)
    return this.locks.delete(key)
  }

  tryReserveStockUnitSync(
    input: TryReserveStockUnitInput,
  ): TryReserveStockUnitResult {
    const now = this.getNow(input.nowMs)
    const ttlSec = input.ttlSec ?? getEnv().STOCK_RESERVATION_TTL_SEC
    const activeLocks = this.pruneProductLocks(input.productId, now)
    const key = stockLockKey(input.productId, input.reservationId)

    if (this.locks.has(key)) {
      return {
        acquired: false,
        activeLocks,
        availableAfterReserve: Math.max(
          0,
          input.availablePgStock - activeLocks,
        ),
      }
    }

    if (input.availablePgStock - activeLocks < 1) {
      return {
        acquired: false,
        activeLocks,
        availableAfterReserve: 0,
      }
    }

    this.locks.set(key, {
      productId: input.productId,
      reservationId: input.reservationId,
      expiresAt: now + ttlSec * 1000,
    })

    const nextActive = activeLocks + 1
    return {
      acquired: true,
      activeLocks: nextActive,
      availableAfterReserve: Math.max(0, input.availablePgStock - nextActive),
    }
  }

  async acquireStockLock(
    productId: string,
    reservationId: string,
    ttlSec: number = getEnv().STOCK_RESERVATION_TTL_SEC,
    nowMs?: number,
  ): Promise<boolean> {
    return this.acquireStockLockSync(productId, reservationId, ttlSec, nowMs)
  }

  async countActiveStockLocks(
    productId: string,
    nowMs?: number,
  ): Promise<number> {
    return this.countActiveStockLocksSync(productId, nowMs)
  }

  async releaseStockLock(
    productId: string,
    reservationId: string,
  ): Promise<boolean> {
    return this.releaseStockLockSync(productId, reservationId)
  }

  async tryReserveStockUnit(
    input: TryReserveStockUnitInput,
  ): Promise<TryReserveStockUnitResult> {
    return this.tryReserveStockUnitSync(input)
  }

  async getIdempotency<T>(
    scope: string,
    key: string,
    nowMs?: number,
  ): Promise<T | null> {
    const now = this.getNow(nowMs)
    const fullKey = idempotencyKey(scope, key)
    const entry = this.kv.get(fullKey)
    if (!entry) return null
    if (now >= entry.expiresAt) {
      this.kv.delete(fullKey)
      return null
    }
    return JSON.parse(entry.value) as T
  }

  async setIdempotency<T>(
    scope: string,
    key: string,
    payload: T,
    ttlSec: number = getEnv().CHECKOUT_IDEMPOTENCY_TTL_SEC,
    nowMs?: number,
  ): Promise<void> {
    const now = this.getNow(nowMs)
    const fullKey = idempotencyKey(scope, key)
    this.kv.set(fullKey, {
      value: JSON.stringify(payload),
      expiresAt: now + ttlSec * 1000,
    })
  }

  async acquireIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
    ttlSec: number = 30,
    nowMs?: number,
  ): Promise<boolean> {
    const now = this.getNow(nowMs)
    const fullKey = idempotencyInFlightKey(scope, key)
    const existing = this.kv.get(fullKey)
    if (existing && now < existing.expiresAt) {
      return false
    }
    this.kv.set(fullKey, {
      value: token,
      expiresAt: now + ttlSec * 1000,
    })
    return true
  }

  async releaseIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
  ): Promise<boolean> {
    const fullKey = idempotencyInFlightKey(scope, key)
    const existing = this.kv.get(fullKey)
    if (!existing || existing.value !== token) {
      return false
    }
    this.kv.delete(fullKey)
    return true
  }

  async setOtp(
    phone: string,
    code: string,
    ttlSec: number = 300,
    nowMs?: number,
  ): Promise<void> {
    const now = this.getNow(nowMs)
    const fullKey = otpKey(phone)
    this.kv.set(fullKey, {
      value: code.trim(),
      expiresAt: now + ttlSec * 1000,
    })
  }

  async verifyOtp(
    phone: string,
    code: string,
    nowMs?: number,
  ): Promise<boolean> {
    const now = this.getNow(nowMs)
    const fullKey = otpKey(phone)
    const existing = this.kv.get(fullKey)
    if (!existing) return false
    if (now >= existing.expiresAt) {
      this.kv.delete(fullKey)
      return false
    }
    if (!constantTimeStringEqual(code.trim(), existing.value)) {
      return false
    }
    this.kv.delete(fullKey)
    return true
  }

  clear(): void {
    this.locks.clear()
    this.kv.clear()
  }
}

const LUA_TRY_RESERVE_STOCK_UNIT = `
local setKey = KEYS[1]
local lockKey = KEYS[2]
local reservationId = ARGV[1]
local availableStock = tonumber(ARGV[2])
local nowMs = tonumber(ARGV[3])
local ttlMs = tonumber(ARGV[4])
local expiresAt = nowMs + ttlMs

redis.call('ZREMRANGEBYSCORE', setKey, '-inf', nowMs)
local active = redis.call('ZCARD', setKey)

if redis.call('EXISTS', lockKey) == 1 then
  return {0, active}
end

if (availableStock - active) < 1 then
  return {0, active}
end

redis.call('SET', lockKey, reservationId, 'PX', ttlMs, 'NX')
redis.call('ZADD', setKey, expiresAt, reservationId)
redis.call('PEXPIRE', setKey, math.max(ttlMs + 60000, 60000))
return {1, active + 1}
`

const LUA_ACQUIRE_STOCK_LOCK = `
local setKey = KEYS[1]
local lockKey = KEYS[2]
local reservationId = ARGV[1]
local nowMs = tonumber(ARGV[2])
local ttlMs = tonumber(ARGV[3])
local expiresAt = nowMs + ttlMs

redis.call('ZREMRANGEBYSCORE', setKey, '-inf', nowMs)
local ok = redis.call('SET', lockKey, reservationId, 'PX', ttlMs, 'NX')
if not ok then
  return 0
end
redis.call('ZADD', setKey, expiresAt, reservationId)
redis.call('PEXPIRE', setKey, math.max(ttlMs + 60000, 60000))
return 1
`

const LUA_COUNT_ACTIVE_LOCKS = `
local setKey = KEYS[1]
local nowMs = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', setKey, '-inf', nowMs)
return redis.call('ZCARD', setKey)
`

const LUA_RELEASE_STOCK_LOCK = `
local setKey = KEYS[1]
local lockKey = KEYS[2]
local reservationId = ARGV[1]
local removed = redis.call('DEL', lockKey)
redis.call('ZREM', setKey, reservationId)
return removed
`

const LUA_RELEASE_IF_VALUE_MATCHES = `
local key = KEYS[1]
local token = ARGV[1]
if redis.call('GET', key) == token then
  return redis.call('DEL', key)
end
return 0
`

export class RedisLockStore implements LockStore {
  private readonly client: Redis

  constructor(client: Redis) {
    this.client = client
  }

  async acquireStockLock(
    productId: string,
    reservationId: string,
    ttlSec: number = getEnv().STOCK_RESERVATION_TTL_SEC,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    const ttlMs = ttlSec * 1000
    const res = await this.client.eval(
      LUA_ACQUIRE_STOCK_LOCK,
      2,
      stockLockSetKey(productId),
      stockLockKey(productId, reservationId),
      reservationId,
      String(nowMs),
      String(ttlMs),
    )
    return Number(res) === 1
  }

  async countActiveStockLocks(
    productId: string,
    nowMs: number = Date.now(),
  ): Promise<number> {
    const res = await this.client.eval(
      LUA_COUNT_ACTIVE_LOCKS,
      1,
      stockLockSetKey(productId),
      String(nowMs),
    )
    return Number(res) || 0
  }

  async releaseStockLock(
    productId: string,
    reservationId: string,
  ): Promise<boolean> {
    const res = await this.client.eval(
      LUA_RELEASE_STOCK_LOCK,
      2,
      stockLockSetKey(productId),
      stockLockKey(productId, reservationId),
      reservationId,
    )
    return Number(res) > 0
  }

  async tryReserveStockUnit(
    input: TryReserveStockUnitInput,
  ): Promise<TryReserveStockUnitResult> {
    const nowMs = input.nowMs ?? Date.now()
    const ttlSec = input.ttlSec ?? getEnv().STOCK_RESERVATION_TTL_SEC
    const ttlMs = ttlSec * 1000
    const res = (await this.client.eval(
      LUA_TRY_RESERVE_STOCK_UNIT,
      2,
      stockLockSetKey(input.productId),
      stockLockKey(input.productId, input.reservationId),
      input.reservationId,
      String(input.availablePgStock),
      String(nowMs),
      String(ttlMs),
    )) as [number, number]

    const acquired = Number(res?.[0]) === 1
    const activeLocks = Number(res?.[1]) || 0
    return {
      acquired,
      activeLocks,
      availableAfterReserve: Math.max(0, input.availablePgStock - activeLocks),
    }
  }

  async getIdempotency<T>(scope: string, key: string): Promise<T | null> {
    const raw = await this.client.get(idempotencyKey(scope, key))
    if (!raw) return null
    return JSON.parse(raw) as T
  }

  async setIdempotency<T>(
    scope: string,
    key: string,
    payload: T,
    ttlSec: number = getEnv().CHECKOUT_IDEMPOTENCY_TTL_SEC,
  ): Promise<void> {
    await this.client.set(
      idempotencyKey(scope, key),
      JSON.stringify(payload),
      'EX',
      ttlSec,
    )
  }

  async acquireIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
    ttlSec: number = 30,
  ): Promise<boolean> {
    const res = await this.client.set(
      idempotencyInFlightKey(scope, key),
      token,
      'EX',
      ttlSec,
      'NX',
    )
    return res === 'OK'
  }

  async releaseIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
  ): Promise<boolean> {
    const res = await this.client.eval(
      LUA_RELEASE_IF_VALUE_MATCHES,
      1,
      idempotencyInFlightKey(scope, key),
      token,
    )
    return Number(res) > 0
  }

  async setOtp(
    phone: string,
    code: string,
    ttlSec: number = 300,
  ): Promise<void> {
    await this.client.set(otpKey(phone), code.trim(), 'EX', ttlSec)
  }

  async verifyOtp(phone: string, code: string): Promise<boolean> {
    const fullKey = otpKey(phone)
    const stored = await this.client.get(fullKey)
    if (!stored) return false
    if (!constantTimeStringEqual(code.trim(), stored)) {
      return false
    }
    await this.client.del(fullKey)
    return true
  }
}

export class UpstashLockStore implements LockStore {
  private readonly client: UpstashRedis

  constructor(client: UpstashRedis) {
    this.client = client
  }

  async acquireStockLock(
    productId: string,
    reservationId: string,
    ttlSec: number = getEnv().STOCK_RESERVATION_TTL_SEC,
    nowMs: number = Date.now(),
  ): Promise<boolean> {
    const ttlMs = ttlSec * 1000
    const res = await this.client.eval<unknown[], number>(
      LUA_ACQUIRE_STOCK_LOCK,
      [stockLockSetKey(productId), stockLockKey(productId, reservationId)],
      [reservationId, String(nowMs), String(ttlMs)],
    )
    return Number(res) === 1
  }

  async countActiveStockLocks(
    productId: string,
    nowMs: number = Date.now(),
  ): Promise<number> {
    const res = await this.client.eval<unknown[], number>(
      LUA_COUNT_ACTIVE_LOCKS,
      [stockLockSetKey(productId)],
      [String(nowMs)],
    )
    return Number(res) || 0
  }

  async releaseStockLock(
    productId: string,
    reservationId: string,
  ): Promise<boolean> {
    const res = await this.client.eval<unknown[], number>(
      LUA_RELEASE_STOCK_LOCK,
      [stockLockSetKey(productId), stockLockKey(productId, reservationId)],
      [reservationId],
    )
    return Number(res) > 0
  }

  async tryReserveStockUnit(
    input: TryReserveStockUnitInput,
  ): Promise<TryReserveStockUnitResult> {
    const nowMs = input.nowMs ?? Date.now()
    const ttlSec = input.ttlSec ?? getEnv().STOCK_RESERVATION_TTL_SEC
    const ttlMs = ttlSec * 1000
    const res = await this.client.eval<unknown[], [number, number]>(
      LUA_TRY_RESERVE_STOCK_UNIT,
      [
        stockLockSetKey(input.productId),
        stockLockKey(input.productId, input.reservationId),
      ],
      [
        input.reservationId,
        String(input.availablePgStock),
        String(nowMs),
        String(ttlMs),
      ],
    )

    const acquired = Number(res?.[0]) === 1
    const activeLocks = Number(res?.[1]) || 0
    return {
      acquired,
      activeLocks,
      availableAfterReserve: Math.max(0, input.availablePgStock - activeLocks),
    }
  }

  async getIdempotency<T>(scope: string, key: string): Promise<T | null> {
    const value = await this.client.get<T>(idempotencyKey(scope, key))
    return value ?? null
  }

  async setIdempotency<T>(
    scope: string,
    key: string,
    payload: T,
    ttlSec: number = getEnv().CHECKOUT_IDEMPOTENCY_TTL_SEC,
  ): Promise<void> {
    await this.client.set(idempotencyKey(scope, key), payload, { ex: ttlSec })
  }

  async acquireIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
    ttlSec: number = 30,
  ): Promise<boolean> {
    const res = await this.client.set(idempotencyInFlightKey(scope, key), token, {
      ex: ttlSec,
      nx: true,
    })
    return res === 'OK'
  }

  async releaseIdempotencyInFlight(
    scope: string,
    key: string,
    token: string,
  ): Promise<boolean> {
    const res = await this.client.eval<unknown[], number>(
      LUA_RELEASE_IF_VALUE_MATCHES,
      [idempotencyInFlightKey(scope, key)],
      [token],
    )
    return Number(res) > 0
  }

  async setOtp(
    phone: string,
    code: string,
    ttlSec: number = 300,
  ): Promise<void> {
    await this.client.set(otpKey(phone), { code: code.trim() }, { ex: ttlSec })
  }

  async verifyOtp(phone: string, code: string): Promise<boolean> {
    const fullKey = otpKey(phone)
    const stored = await this.client.get<{ code?: string } | string | number>(
      fullKey,
    )
    if (stored === null || stored === undefined) return false
    const storedCode =
      typeof stored === 'object' &&
      'code' in stored &&
      typeof stored.code === 'string'
        ? stored.code
        : String(stored)
    if (!constantTimeStringEqual(code.trim(), storedCode)) {
      return false
    }
    await this.client.del(fullKey)
    return true
  }
}

let redisClientSingleton: Redis | null = null
let redisClientUrl: string | null = null
const defaultMemoryStore = new MemoryLockStore()

export function createMemoryLockStore(opts?: {
  now?: ClockFn
}): MemoryLockStore {
  return new MemoryLockStore(opts)
}

export function getRedisClient(): Redis | null {
  const env = getEnv()
  if (!env.REDIS_URL) {
    return null
  }
  if (!redisClientSingleton || redisClientUrl !== env.REDIS_URL) {
    if (redisClientSingleton) {
      redisClientSingleton.disconnect()
    }
    const req = createRequire(import.meta.url)
    const mod = req('ioredis') as { default?: new (...args: unknown[]) => Redis } | (new (...args: unknown[]) => Redis)
    const IoRedisCtor = typeof mod === 'function' ? mod : mod.default!
    redisClientSingleton = new IoRedisCtor(env.REDIS_URL, {
      maxRetriesPerRequest: null,
    })
    redisClientUrl = env.REDIS_URL
  }
  return redisClientSingleton
}

export async function closeRedisClient(): Promise<void> {
  if (redisClientSingleton) {
    await redisClientSingleton.quit()
    redisClientSingleton = null
    redisClientUrl = null
  }
}

export function getLockStore(): LockStore {
  const upstash = getUpstashRedis()
  if (upstash) {
    return new UpstashLockStore(upstash)
  }
  const client = getRedisClient()
  if (client) {
    return new RedisLockStore(client)
  }
  return defaultMemoryStore
}

export function clearMemoryLockStore(): void {
  defaultMemoryStore.clear()
}

export async function acquireStockLock(
  productId: string,
  reservationId: string,
  ttlSec: number = getEnv().STOCK_RESERVATION_TTL_SEC,
  nowMs?: number,
): Promise<boolean> {
  return getLockStore().acquireStockLock(
    productId,
    reservationId,
    ttlSec,
    nowMs,
  )
}

export async function countActiveStockLocks(
  productId: string,
  nowMs?: number,
): Promise<number> {
  return getLockStore().countActiveStockLocks(productId, nowMs)
}

export async function releaseStockLock(
  productId: string,
  reservationId: string,
): Promise<boolean> {
  return getLockStore().releaseStockLock(productId, reservationId)
}

export async function tryReserveStockUnit(
  input: TryReserveStockUnitInput,
): Promise<TryReserveStockUnitResult> {
  return getLockStore().tryReserveStockUnit(input)
}

export async function getIdempotency<T>(
  scope: string,
  key: string,
  nowMs?: number,
): Promise<T | null> {
  return getLockStore().getIdempotency<T>(scope, key, nowMs)
}

export async function setIdempotency<T>(
  scope: string,
  key: string,
  payload: T,
  ttlSec: number = getEnv().CHECKOUT_IDEMPOTENCY_TTL_SEC,
  nowMs?: number,
): Promise<void> {
  return getLockStore().setIdempotency<T>(scope, key, payload, ttlSec, nowMs)
}

export async function acquireIdempotencyInFlight(
  scope: string,
  key: string,
  token: string,
  ttlSec: number = 30,
  nowMs?: number,
): Promise<boolean> {
  return getLockStore().acquireIdempotencyInFlight(
    scope,
    key,
    token,
    ttlSec,
    nowMs,
  )
}

export async function releaseIdempotencyInFlight(
  scope: string,
  key: string,
  token: string,
): Promise<boolean> {
  return getLockStore().releaseIdempotencyInFlight(scope, key, token)
}

export async function setOtp(
  phone: string,
  code: string,
  ttlSec: number = 300,
  nowMs?: number,
): Promise<void> {
  return getLockStore().setOtp(phone, code, ttlSec, nowMs)
}

export async function verifyOtp(
  phone: string,
  code: string,
  nowMs?: number,
): Promise<boolean> {
  return getLockStore().verifyOtp(phone, code, nowMs)
}
