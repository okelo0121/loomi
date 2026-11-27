import { randomInt } from 'node:crypto'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { getEnv } from '@/lib/env'
import { normalizeCreatorLoginPhone } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { MobileSasaError, sendOtpSms } from '@/server/providers/mobilesasa'
import { getLockStore, type LockStore } from '@/server/redis'
import { listOrdersByBuyerPhone } from '@/server/tracking.server'

export const TRACK_OTP_TTL_SEC = 300

const TrackOtpSendSchema = z.object({
  action: z.literal('send'),
  phone: z.string().min(1, 'Phone number is required'),
})

const TrackOtpVerifySchema = z.object({
  action: z.literal('verify'),
  phone: z.string().min(1, 'Phone number is required'),
  code: z.string().trim().min(4, 'OTP code is required').max(12),
})

const TrackOtpRequestSchema = z.discriminatedUnion('action', [
  TrackOtpSendSchema,
  TrackOtpVerifySchema,
])

export interface HandleTrackOtpOptions {
  lockStore?: LockStore
  nowMs?: number
}

function isLockStore(
  value: LockStore | HandleTrackOtpOptions | undefined,
): value is LockStore {
  return (
    value !== undefined &&
    'setOtp' in value &&
    typeof value.setOtp === 'function'
  )
}

export async function handleTrackOtpPost(
  request: Request,
  database: LoomiDb = db,
  lockStoreOrOpts?: LockStore | HandleTrackOtpOptions,
  nowMsOverride?: number,
): Promise<Response> {
  const lockStore = isLockStore(lockStoreOrOpts)
    ? lockStoreOrOpts
    : (lockStoreOrOpts?.lockStore ?? getLockStore())

  const nowMs = isLockStore(lockStoreOrOpts)
    ? nowMsOverride
    : (lockStoreOrOpts?.nowMs ?? nowMsOverride)

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 },
    )
  }

  const parsed = TrackOtpRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid OTP request',
      },
      { status: 400 },
    )
  }

  let normalizedPhone: string
  try {
    normalizedPhone = normalizeCreatorLoginPhone(parsed.data.phone)
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid phone number',
      },
      { status: 400 },
    )
  }

  const otpKey = `track:${normalizedPhone}`

  if (parsed.data.action === 'send') {
    const code = String(randomInt(100000, 1000000))
    await lockStore.setOtp(otpKey, code, TRACK_OTP_TTL_SEC, nowMs)

    let smsResult
    try {
      smsResult = await sendOtpSms(normalizedPhone, code)
    } catch (err) {
      if (err instanceof MobileSasaError) {
        return Response.json(
          {
            ok: false,
            error: err.message,
            code: err.responseCode,
          },
          { status: err.status },
        )
      }
      return Response.json(
        {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Failed to send verification code',
        },
        { status: 502 },
      )
    }

    const env = getEnv()
    const payload: Record<string, unknown> = {
      ok: true,
      phone: normalizedPhone,
      mode: smsResult.mode,
      expiresInSec: TRACK_OTP_TTL_SEC,
    }
    if (smsResult.messageId) {
      payload.messageId = smsResult.messageId
    }

    if (
      !env.providers.mobilesasa &&
      !env.providers.africasTalking &&
      env.NODE_ENV !== 'production'
    ) {
      payload.devOtp = code
    }

    return Response.json(payload)
  }

  const verified = await lockStore.verifyOtp(otpKey, parsed.data.code, nowMs)
  if (!verified) {
    return Response.json(
      { ok: false, error: 'Invalid or expired OTP code' },
      { status: 401 },
    )
  }

  const { orders } = await listOrdersByBuyerPhone(database, normalizedPhone)

  return Response.json({
    ok: true,
    phone: normalizedPhone,
    count: orders.length,
    orders,
  })
}

export const Route = createFileRoute('/api/track/otp')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleTrackOtpPost(request, db)
      },
    },
  },
})
