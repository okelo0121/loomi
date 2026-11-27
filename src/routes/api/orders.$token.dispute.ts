import { createFileRoute } from '@tanstack/react-router'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { orders, type OrderStatus } from '@/db/schema'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { isSafeIssueFilename } from '@/server/providers/storage'
import { cancelEscrowRelease } from '@/server/queue'

const DISPUTABLE_ORDER_STATUSES: OrderStatus[] = [
  'PAID_IN_ESCROW',
  'SETTLED_INSTANT',
  'DISPATCHED',
  'DELIVERED',
]

function isValidDisputePhotoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  if (trimmed.startsWith('/api/uploads/issues/')) {
    const filename = trimmed.slice('/api/uploads/issues/'.length)
    return isSafeIssueFilename(filename)
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

const DisputeOrderSchema = z.object({
  disputePhotoUrl: z
    .string({ error: 'An uploaded issue photo is required' })
    .trim()
    .min(1, 'An uploaded issue photo is required')
    .max(2048)
    .refine(isValidDisputePhotoUrl, {
      message: 'disputePhotoUrl must be a valid uploaded issue photo URL',
    }),
  reason: z
    .string({ error: 'Please describe the issue' })
    .trim()
    .min(3, 'Please describe the issue (at least 3 characters)')
    .max(1000, 'Dispute reason must be 1000 characters or fewer'),
})

export async function handleOrderDisputePost(
  request: Request,
  token: string,
  database: LoomiDb = db,
): Promise<Response> {
  const cleanToken = token.trim()
  if (!cleanToken) {
    return Response.json(
      {
        ok: false,
        error: 'Tracking token is required',
        code: 'MISSING_TOKEN',
      },
      { status: 400 },
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      {
        ok: false,
        error: 'Invalid JSON request body',
        code: 'INVALID_JSON',
      },
      { status: 400 },
    )
  }

  const parsed = DisputeOrderSchema.safeParse(rawBody)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const isPhotoError = parsed.error.issues.some(
      (issue) => issue.path[0] === 'disputePhotoUrl',
    )
    return Response.json(
      {
        ok: false,
        error: firstIssue?.message ?? 'Invalid dispute payload',
        code: isPhotoError ? 'PHOTO_REQUIRED' : 'INVALID_DISPUTE_PAYLOAD',
      },
      { status: 400 },
    )
  }

  const [order] = await database
    .select()
    .from(orders)
    .where(eq(orders.tracking_token, cleanToken))
    .limit(1)

  if (!order) {
    return Response.json(
      {
        ok: false,
        error: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      },
      { status: 404 },
    )
  }

  if (order.status === 'DISPUTED') {
    await cancelEscrowRelease(order.id)
    return Response.json({
      ok: true,
      idempotent: true,
      orderId: order.id,
      orderRef: order.ref_code,
      trackingToken: order.tracking_token,
      status: 'DISPUTED' as OrderStatus,
      disputePhotoUrl: order.dispute_photo_url,
      disputeReason: order.dispute_reason,
    })
  }

  if (!DISPUTABLE_ORDER_STATUSES.includes(order.status)) {
    return Response.json(
      {
        ok: false,
        error: `Cannot dispute order in status ${order.status}`,
        code: 'INVALID_ORDER_STATE',
      },
      { status: 409 },
    )
  }

  const [updated] = await database
    .update(orders)
    .set({
      status: 'DISPUTED',
      dispute_photo_url: parsed.data.disputePhotoUrl,
      dispute_reason: parsed.data.reason,
    })
    .where(
      and(
        eq(orders.id, order.id),
        inArray(orders.status, DISPUTABLE_ORDER_STATUSES),
      ),
    )
    .returning()

  if (!updated) {
    const [latest] = await database
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .limit(1)

    if (latest?.status === 'DISPUTED') {
      await cancelEscrowRelease(order.id)
      return Response.json({
        ok: true,
        idempotent: true,
        orderId: latest.id,
        orderRef: latest.ref_code,
        trackingToken: latest.tracking_token,
        status: 'DISPUTED' as OrderStatus,
        disputePhotoUrl: latest.dispute_photo_url,
        disputeReason: latest.dispute_reason,
      })
    }

    return Response.json(
      {
        ok: false,
        error: `Cannot dispute order in status ${latest?.status ?? order.status}`,
        code: 'INVALID_ORDER_STATE',
      },
      { status: 409 },
    )
  }

  await cancelEscrowRelease(updated.id)

  return Response.json({
    ok: true,
    idempotent: false,
    orderId: updated.id,
    orderRef: updated.ref_code,
    trackingToken: updated.tracking_token,
    status: updated.status,
    disputePhotoUrl: updated.dispute_photo_url,
    disputeReason: updated.dispute_reason,
  })
}

export const Route = createFileRoute('/api/orders/$token/dispute')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        await ensureSeededRuntimeDb()
        return handleOrderDisputePost(request, params.token, db)
      },
    },
  },
})
