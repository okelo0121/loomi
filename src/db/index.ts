import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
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

function loadPgliteModules(): {
  PGlite: new (dataDir?: string) => PGlite
  drizzlePglite: (
    client: PGlite,
    config: { schema: typeof schema },
  ) => unknown
} {
  const req = createRequire(import.meta.url)
  // Dynamic specifier string keeps Rollup/Rolldown from hoisting @electric-sql/pglite
  // into the serverless production bundle where Neon Postgres is used.
  const pglitePkg = '@electric-sql/pglite'
  const drizzlePglitePkg = 'drizzle-orm/pglite'
  const pgliteMod = req(pglitePkg) as {
    PGlite: new (dataDir?: string) => PGlite
  }
  const drizzleMod = req(drizzlePglitePkg) as {
    drizzle: (client: PGlite, config: { schema: typeof schema }) => unknown
  }
  return {
    PGlite: pgliteMod.PGlite,
    drizzlePglite: drizzleMod.drizzle,
  }
}

export function createDbFromPglite(client: PGlite): LoomiDb {
  const { drizzlePglite } = loadPgliteModules()
  return drizzlePglite(client, { schema }) as unknown as LoomiDb
}

export async function createTestDb(): Promise<{
  db: LoomiDb
  client: PGlite
  close: () => Promise<void>
}> {
  const { PGlite: PGliteCtor } = loadPgliteModules()
  const client = new PGliteCtor()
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
    // Use node-postgres Pool against Neon's pooled DATABASE_URL.
    const pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: process.env.VERCEL ? 3 : 10,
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
    isTestEnv() ||
    env.DATABASE_URL === 'pglite://memory' ||
    Boolean(process.env.VERCEL)

  const { PGlite: PGliteCtor } = loadPgliteModules()
  let pglite: PGlite
  if (useMemory) {
    pglite = new PGliteCtor()
  } else {
    const dataDir = path.resolve(process.cwd(), '.data', 'pglite')
    fs.mkdirSync(dataDir, { recursive: true })
    pglite = new PGliteCtor(dataDir)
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
