import { createFileRoute } from '@tanstack/react-router'
import { count, sql } from 'drizzle-orm'
import { db, getActiveDbMode } from '@/db'
import { creators, orders, products, videos } from '@/db/schema'
import { getEnv } from '@/lib/env'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: async () => {
        try {
          await ensureSeededRuntimeDb()
          await db.execute(sql`SELECT 1`)

          const [creatorCount, productCount, videoCount, orderCount] =
            await Promise.all([
              db.select({ total: count() }).from(creators),
              db.select({ total: count() }).from(products),
              db.select({ total: count() }).from(videos),
              db.select({ total: count() }).from(orders),
            ])

          const env = getEnv()

          return Response.json({
            ok: true,
            db: {
              mode: getActiveDbMode(),
              pooled: Boolean(env.DATABASE_URL?.includes('-pooler')),
              branch: env.NEON_BRANCH ?? null,
            },
            storage: {
              mode: env.providers.storage,
              bucket: env.S3_BUCKET ?? null,
              region: env.S3_REGION,
            },
            auth: {
              googleOAuth: env.providers.googleOAuth,
            },
            payments: {
              mode: env.providers.paystack
                ? 'paystack'
                : env.providers.intasend
                  ? 'intasend'
                  : 'mock',
              platformFeePercent: env.LOOMI_PLATFORM_FEE_PERCENT,
            },
            sms: {
              mode: env.providers.mobilesasa
                ? 'mobilesasa'
                : env.providers.africasTalking
                  ? 'africas_talking'
                  : 'mock',
              senderId: env.providers.mobilesasa
                ? env.MOBILESASA_SENDER_ID
                : env.AT_SENDER_ID,
            },
            counts: {
              creators: Number(creatorCount[0]?.total ?? 0),
              products: Number(productCount[0]?.total ?? 0),
              videos: Number(videoCount[0]?.total ?? 0),
              orders: Number(orderCount[0]?.total ?? 0),
            },
          })
        } catch (err) {
          return Response.json(
            {
              ok: false,
              error:
                err instanceof Error ? err.message : 'Database health check failed',
            },
            { status: 500 },
          )
        }
      },
    },
  },
})
