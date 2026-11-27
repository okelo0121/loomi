import { createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import { orders } from '@/db/schema'
import { getCurrencyForRail } from '@/lib/business-rules'
import { getEnv } from '@/lib/env'
import { isPaymentSimulatorEnabled } from '@/server/checkout.server'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'

export async function handleOrderStatusGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  const url = new URL(request.url)
  const orderRef = url.searchParams.get('ref')?.trim()

  if (!orderRef) {
    return Response.json(
      { ok: false, error: 'Missing required "ref" query parameter' },
      { status: 400 },
    )
  }

  const [order] = await database
    .select({
      ref_code: orders.ref_code,
      status: orders.status,
      tracking_token: orders.tracking_token,
      rail: orders.rail,
      item_total: orders.item_total,
      delivery_fee: orders.delivery_fee,
    })
    .from(orders)
    .where(eq(orders.ref_code, orderRef))
    .limit(1)

  if (!order) {
    return Response.json(
      { ok: false, error: 'Order not found' },
      { status: 404 },
    )
  }

  const env = getEnv()

  return Response.json({
    ok: true,
    orderRef: order.ref_code,
    status: order.status,
    trackingToken: order.tracking_token,
    rail: order.rail,
    itemTotal: order.item_total,
    deliveryFee: order.delivery_fee,
    grandTotal: order.item_total + order.delivery_fee,
    currency: getCurrencyForRail(order.rail),
    payeeName: 'LOOMI ESCROW',
    canSimulate: isPaymentSimulatorEnabled(env),
  })
}

export const Route = createFileRoute('/api/orders/status')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleOrderStatusGet(request, db)
      },
    },
  },
})
