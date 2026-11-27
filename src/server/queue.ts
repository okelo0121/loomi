import '@tanstack/react-start/server-only'
import { createRequire } from 'node:module'
import type { Queue, Worker } from 'bullmq'
import type Redis from 'ioredis'
import type { LoomiDb } from '@/db'
import { getEnv } from '@/lib/env'
import { processEscrowRelease } from '@/server/escrow-processor'

export const ESCROW_QUEUE_NAME = 'loomi-escrow'

export interface EscrowJobPayload {
  orderId: string
}

export type EscrowJobStatus = 'scheduled' | 'completed' | 'cancelled' | 'failed'

export interface EscrowJobRecord {
  jobId: string
  orderId: string
  status: EscrowJobStatus
  runAt: number
  error?: string
}

function buildEscrowJobId(orderId: string): string {
  return `escrow-${orderId}`
}

interface MemoryJobInternal extends EscrowJobRecord {
  timer?: ReturnType<typeof setTimeout>
}

class MemoryEscrowQueue {
  private readonly jobs = new Map<string, MemoryJobInternal>()

  async schedule(
    orderId: string,
    delayMs: number,
    opts?: { db?: LoomiDb },
  ): Promise<{ jobId: string; mode: 'memory'; delayMs: number }> {
    const jobId = buildEscrowJobId(orderId)
    const existing = this.jobs.get(orderId)
    if (existing?.timer) {
      clearTimeout(existing.timer)
    }

    const safeDelay = Math.max(0, Math.floor(delayMs))
    const record: MemoryJobInternal = {
      jobId,
      orderId,
      status: 'scheduled',
      runAt: Date.now() + safeDelay,
    }

    const timer = setTimeout(() => {
      const current = this.jobs.get(orderId)
      if (!current || current.status !== 'scheduled') {
        return
      }
      void processEscrowRelease(orderId, { db: opts?.db })
        .then(() => {
          const latest = this.jobs.get(orderId)
          if (latest && latest.status === 'scheduled') {
            latest.status = 'completed'
            latest.timer = undefined
          }
        })
        .catch((err) => {
          const latest = this.jobs.get(orderId)
          if (latest && latest.status === 'scheduled') {
            latest.status = 'failed'
            latest.error = err instanceof Error ? err.message : String(err)
            latest.timer = undefined
          }
        })
    }, safeDelay)

    timer.unref?.()
    record.timer = timer
    this.jobs.set(orderId, record)

    return {
      jobId,
      mode: 'memory',
      delayMs: safeDelay,
    }
  }

  async cancel(orderId: string): Promise<boolean> {
    const existing = this.jobs.get(orderId)
    if (!existing) return false
    if (existing.timer) {
      clearTimeout(existing.timer)
      existing.timer = undefined
    }
    if (existing.status === 'scheduled') {
      existing.status = 'cancelled'
      return true
    }
    return false
  }

  getState(orderId: string): EscrowJobRecord | null {
    const record = this.jobs.get(orderId)
    if (!record) return null
    return {
      jobId: record.jobId,
      orderId: record.orderId,
      status: record.status,
      runAt: record.runAt,
      ...(record.error ? { error: record.error } : {}),
    }
  }

  clear(): void {
    for (const record of this.jobs.values()) {
      if (record.timer) {
        clearTimeout(record.timer)
      }
    }
    this.jobs.clear()
  }
}

const memoryQueue = new MemoryEscrowQueue()

interface BullMqRuntime {
  redisUrl: string
  queueConnection: Redis
  workerConnection: Redis
  queue: Queue<EscrowJobPayload>
  worker: Worker<EscrowJobPayload>
}

let bullRuntime: BullMqRuntime | null = null

function getBullMqRuntime(): BullMqRuntime | null {
  const env = getEnv()
  if (!env.REDIS_URL) {
    return null
  }

  if (bullRuntime && bullRuntime.redisUrl === env.REDIS_URL) {
    return bullRuntime
  }

  if (bullRuntime) {
    void closeEscrowQueue()
  }

  const req = createRequire(import.meta.url)
  const ioRedisMod = req('ioredis') as
    | { default?: new (...args: unknown[]) => Redis }
    | (new (...args: unknown[]) => Redis)
  const IoRedisCtor =
    typeof ioRedisMod === 'function' ? ioRedisMod : ioRedisMod.default!
  const bullmqMod = req('bullmq') as {
    Queue: new (...args: unknown[]) => Queue<EscrowJobPayload>
    Worker: new (...args: unknown[]) => Worker<EscrowJobPayload>
  }

  const queueConnection = new IoRedisCtor(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  })
  const workerConnection = new IoRedisCtor(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  })

  const queue = new bullmqMod.Queue(ESCROW_QUEUE_NAME, {
    connection: queueConnection,
  })

  const worker = new bullmqMod.Worker(
    ESCROW_QUEUE_NAME,
    async (job: { data: EscrowJobPayload }) => {
      await processEscrowRelease(job.data.orderId)
    },
    {
      connection: workerConnection,
    },
  )

  bullRuntime = {
    redisUrl: env.REDIS_URL,
    queueConnection,
    workerConnection,
    queue,
    worker,
  }

  return bullRuntime
}

export async function scheduleEscrowRelease(
  orderId: string,
  delayMs: number = getEnv().ESCROW_RELEASE_DELAY_MS,
  opts?: { db?: LoomiDb },
): Promise<{ jobId: string; mode: 'bullmq' | 'memory'; delayMs: number }> {
  const runtime = getBullMqRuntime()
  if (runtime) {
    const jobId = buildEscrowJobId(orderId)
    const safeDelay = Math.max(0, Math.floor(delayMs))
    const existing = await runtime.queue.getJob(jobId)
    if (existing) {
      await existing.remove().catch(() => {})
    }
    await runtime.queue.add(
      'release-escrow',
      { orderId },
      {
        jobId,
        delay: safeDelay,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    )
    return {
      jobId,
      mode: 'bullmq',
      delayMs: safeDelay,
    }
  }

  return memoryQueue.schedule(orderId, delayMs, opts)
}

export async function cancelEscrowRelease(orderId: string): Promise<boolean> {
  const runtime = getBullMqRuntime()
  if (runtime) {
    const jobId = buildEscrowJobId(orderId)
    const existing = await runtime.queue.getJob(jobId)
    if (!existing) {
      return false
    }
    await existing.remove().catch(() => {})
    return true
  }

  return memoryQueue.cancel(orderId)
}

export function getEscrowJobState(orderId: string): EscrowJobRecord | null {
  return memoryQueue.getState(orderId)
}

export function clearMemoryEscrowQueue(): void {
  memoryQueue.clear()
}

export async function closeEscrowQueue(): Promise<void> {
  if (!bullRuntime) return
  const current = bullRuntime
  bullRuntime = null
  await current.worker.close().catch(() => {})
  await current.queue.close().catch(() => {})
  await current.workerConnection.quit().catch(() => {})
  await current.queueConnection.quit().catch(() => {})
}
