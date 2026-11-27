import { createFileRoute } from '@tanstack/react-router'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import { getEnv } from '@/lib/env'
import {
  EscrowTransitionError,
  processReturnedToSeller,
} from '@/server/escrow-processor'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { verifyCourierWebhook } from '@/server/providers/courier'
import { sendSms } from '@/server/providers/mobilesasa'
import { scheduleEscrowRelease } from '@/server/queue'
import { getLockStore, type LockStore } from '@/server/redis'

const CourierWebhookSchema = z
  .object({
    event: z.enum(['DISPATCHED', 'DELIVERED', 'RETURNED_TO_SELLER']),
    orderRef: z.string().trim().min(1).optional(),
    orderId: z.string().uuid().optional(),
    missedPickup: z.boolean().optional().default(false),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((data) => Boolean(data.orderRef || data.orderId), {
    message: 'Either orderRef or orderId is required',
  })

export async function handleCourierWebhookPost(
  request: Request,
  database: LoomiDb = db,
  lockStore: LockStore = getLockStore(),
): Promise<Response> {
  const rawBody = await request.text()
  if (!verifyCourierWebhook(request, rawBody)) {
    return Response.json(
      { ok: false, error: 'Invalid courier webhook signature or secret' },
      { status: 401 },
    )
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON webhook payload' },
      { status: 400 },
    )
  }

  const parsed = CourierWebhookSchema.safeParse(parsedJson)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? 'Invalid courier webhook payload',
      },
      { status: 400 },
    )
  }

  const { event, orderId, orderRef, missedPickup, reason } = parsed.data

  const [order] = await database
    .select()
    .from(orders)
    .where(orderId ? eq(orders.id, orderId) : eq(orders.ref_code, orderRef!))
    .limit(1)

  if (!order) {
    return Response.json(
      { ok: false, error: 'Order not found' },
      { status: 404 },
    )
  }

  try {
    if (event === 'DISPATCHED') {
      if (
        order.status === 'DISPATCHED' ||
        order.status === 'DELIVERED' ||
        order.status === 'RELEASED'
      ) {
        return Response.json({
          ok: true,
          idempotent: true,
          orderRef: order.ref_code,
          status: order.status,
        })
      }

      if (
        order.status !== 'PAID_IN_ESCROW' &&
        order.status !== 'SETTLED_INSTANT'
      ) {
        return Response.json(
          {
            ok: false,
            error: `Cannot mark DISPATCHED from status ${order.status}`,
            code: 'INVALID_ORDER_STATE',
          },
          { status: 409 },
        )
      }

      const [updated] = await database
        .update(orders)
        .set({ status: 'DISPATCHED' })
        .where(
          and(
            eq(orders.id, order.id),
            inArray(orders.status, ['PAID_IN_ESCROW', 'SETTLED_INSTANT']),
          ),
        )
        .returning()

      if (updated) {
        const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
        const trackingUrl = `${baseUrl}/t/${updated.tracking_token}`
        await sendSms({
          to: updated.buyer_phone,
          message: `Loomi order ${updated.ref_code} has been dispatched. Track your parcel: ${trackingUrl}`,
        }).catch((err) => {
          console.error('[loomi/courier] Failed to send DISPATCHED SMS:', err)
        })
      }

      return Response.json({
        ok: true,
        idempotent: !updated,
        orderRef: order.ref_code,
        status: updated?.status ?? order.status,
      })
    }

    if (event === 'DELIVERED') {
      if (order.status === 'DELIVERED' || order.status === 'RELEASED') {
        return Response.json({
          ok: true,
          idempotent: true,
          orderRef: order.ref_code,
          status: order.status,
        })
      }

      if (
        order.status !== 'PAID_IN_ESCROW' &&
        order.status !== 'SETTLED_INSTANT' &&
        order.status !== 'DISPATCHED'
      ) {
        return Response.json(
          {
            ok: false,
            error: `Cannot mark DELIVERED from status ${order.status}`,
            code: 'INVALID_ORDER_STATE',
          },
          { status: 409 },
        )
      }

      const deliveredAt = new Date()
      const [updated] = await database
        .update(orders)
        .set({ status: 'DELIVERED', delivered_at: deliveredAt })
        .where(
          and(
            eq(orders.id, order.id),
            inArray(orders.status, [
              'PAID_IN_ESCROW',
              'SETTLED_INSTANT',
              'DISPATCHED',
            ]),
          ),
        )
        .returning()

      if (!updated) {
        const [latest] = await database
          .select()
          .from(orders)
          .where(eq(orders.id, order.id))
          .limit(1)
        return Response.json({
          ok: true,
          idempotent: true,
          orderRef: order.ref_code,
          status: latest?.status ?? order.status,
        })
      }

      const delayMs = getEnv().ESCROW_RELEASE_DELAY_MS
      const scheduled = await scheduleEscrowRelease(updated.id, delayMs, {
        db: database,
      })

      const baseUrl = getEnv().PUBLIC_BASE_URL.replace(/\/+$/, '')
      const trackingUrl = `${baseUrl}/t/${updated.tracking_token}`
      await sendSms({
        to: updated.buyer_phone,
        message: `Loomi order ${updated.ref_code} has been delivered. Confirm receipt or report an issue within 48h: ${trackingUrl}`,
      }).catch((err) => {
        console.error('[loomi/courier] Failed to send DELIVERED SMS:', err)
      })

      return Response.json({
        ok: true,
        idempotent: false,
        orderRef: updated.ref_code,
        status: updated.status,
        escrowJobId: scheduled.jobId,
        delayMs: scheduled.delayMs,
      })
    }

    const returned = await processReturnedToSeller(order.id, {
      missedPickup,
      reason,
      db: database,
      lockStore,
    })

    return Response.json({
      ...returned,
      orderRef: order.ref_code,
    })
  } catch (err) {
    if (err instanceof EscrowTransitionError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Failed to process courier webhook',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/webhooks/courier')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleCourierWebhookPost(request, db)
      },
    },
  },
})
