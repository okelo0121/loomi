import fs from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import pg from 'pg'
import { getEnv, isTestEnv } from '@/lib/env'
import { loadLocalEnvFiles } from './load-env'
import * as schema from './schema'

export type LoomiDb = PgDatabase<PgQueryResultHKT, typeof schema>

interface DbSingleton {
  db: LoomiDb
  mode: 'postgres' | 'pglite'
  pool?: pg.Pool
  pglite?: PGlite
}

let singleton: DbSingleton | null = null

export function createDbFromPglite(client: PGlite): LoomiDb {
  return drizzlePglite(client, { schema }) as unknown as LoomiDb
}

export async function createTestDb(): Promise<{
  db: LoomiDb
  client: PGlite
  close: () => Promise<void>
}> {
  const client = new PGlite()
  await client.waitReady
  const instance = createDbFromPglite(client)
  return {
    db: instance,
    client,
    close: async () => {
      await client.close()
    },
  }
}

function initSingleton(): DbSingleton {
  loadLocalEnvFiles()
  const env = getEnv()

  if (env.providers.db === 'postgres' && env.DATABASE_URL) {
    // Long-running Nitro/Node server: use node-postgres Pool against Neon's pooled DATABASE_URL.
    const pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    })

    // Prevent unhandled errors when Neon scale-to-zero closes an idle backend connection.
    pool.on('error', (err) => {
      console.error('[loomi/db] Idle Postgres pool client error:', err.message)
    })

    const instance = drizzlePg(pool, { schema }) as unknown as LoomiDb
    return { db: instance, mode: 'postgres', pool }
  }

  const useMemory =
    isTestEnv() || env.DATABASE_URL === 'pglite://memory'

  let pglite: PGlite
  if (useMemory) {
    pglite = new PGlite()
  } else {
    const dataDir = path.resolve(process.cwd(), '.data', 'pglite')
    fs.mkdirSync(dataDir, { recursive: true })
    pglite = new PGlite(dataDir)
  }

  const instance = createDbFromPglite(pglite)
  return { db: instance, mode: 'pglite', pglite }
}

export function getDb(): LoomiDb {
  if (!singleton) {
    singleton = initSingleton()
  }
  return singleton.db
}

export function getActiveDbMode(): 'postgres' | 'pglite' {
  if (!singleton) {
    singleton = initSingleton()
  }
  return singleton.mode
}

export async function closeDb(): Promise<void> {
  if (!singleton) return
  const current = singleton
  singleton = null
  if (current.pool) {
    await current.pool.end()
  }
  if (current.pglite) {
    await current.pglite.close()
  }
}

export const db: LoomiDb = new Proxy({} as LoomiDb, {
  get(_target, prop, receiver) {
    const instance = getDb()
    const value = Reflect.get(instance as object, prop, receiver)
    if (typeof value === 'function') {
      return value.bind(instance)
    }
    return value
  },
})
