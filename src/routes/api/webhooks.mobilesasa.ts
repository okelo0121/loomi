import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  recordMobileSasaDeliveryReport,
  verifyMobileSasaWebhook,
  type MobileSasaDeliveryStatus,
} from '@/server/providers/mobilesasa'

const MobileSasaDlrSchema = z.object({
  messageId: z.string().trim().min(1).optional(),
  message_id: z.string().trim().min(1).optional(),
  id: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  deliveryStatus: z.string().trim().min(1).optional(),
  delivery_status: z.string().trim().min(1).optional(),
  phone: z.string().trim().optional(),
  recipient: z.string().trim().optional(),
  timeDelivered: z.string().trim().optional(),
  timestamp: z.string().trim().optional(),
  failureReason: z.string().trim().optional(),
  reason: z.string().trim().optional(),
})

function normalizeDeliveryStatus(
  raw: string | undefined,
): MobileSasaDeliveryStatus | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase()
  if (lower === 'delivered' || lower === 'success' || lower === 'delivrd') {
    return 'Delivered'
  }
  if (
    lower === 'failed' ||
    lower === 'rejected' ||
    lower === 'expired' ||
    lower === 'error'
  ) {
    return 'Failed'
  }
  if (lower === 'undelivered' || lower === 'undeliv' || lower === 'absent') {
    return 'Undelivered'
  }
  return null
}

export async function handleMobileSasaWebhookPost(
  request: Request,
): Promise<Response> {
  const rawBody = await request.text()

  if (!verifyMobileSasaWebhook(request, rawBody)) {
    return Response.json(
      { ok: false, error: 'Invalid MobileSasa webhook secret or signature' },
      { status: 401 },
    )
  }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(rawBody)
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON delivery report payload' },
      { status: 400 },
    )
  }

  const parsed = MobileSasaDlrSchema.safeParse(rawJson)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ??
          'Invalid MobileSasa delivery report payload',
      },
      { status: 400 },
    )
  }

  const messageId =
    parsed.data.messageId ?? parsed.data.message_id ?? parsed.data.id
  if (!messageId) {
    return Response.json(
      { ok: false, error: 'Missing messageId in delivery report' },
      { status: 400 },
    )
  }

  const normalizedStatus = normalizeDeliveryStatus(
    parsed.data.status ??
      parsed.data.deliveryStatus ??
      parsed.data.delivery_status,
  )
  if (!normalizedStatus) {
    return Response.json(
      {
        ok: false,
        error:
          'Invalid delivery status. Expected Delivered, Failed, or Undelivered.',
      },
      { status: 400 },
    )
  }

  const { matched, record } = recordMobileSasaDeliveryReport({
    messageId,
    status: normalizedStatus,
    phone: parsed.data.phone ?? parsed.data.recipient,
    deliveredAt: parsed.data.timeDelivered ?? parsed.data.timestamp,
    failureReason: parsed.data.failureReason ?? parsed.data.reason,
  })

  console.info(
    `[loomi/mobilesasa] DLR messageId=${record.messageId} status=${normalizedStatus} matched=${matched}${record.failureReason ? ` reason=${record.failureReason}` : ''}`,
  )

  return Response.json({
    ok: true,
    messageId: record.messageId,
    status: normalizedStatus,
    matched,
    deliveredAt: record.deliveredAt,
  })
}

export const Route = createFileRoute('/api/webhooks/mobilesasa')({
  server: {
    handlers: {
      POST: async ({ request }) => handleMobileSasaWebhookPost(request),
    },
  },
})
