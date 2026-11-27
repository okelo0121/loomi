import { randomInt } from 'node:crypto'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { getEnv } from '@/lib/env'
import {
  buildSessionCookie,
  findOrCreateCreatorByPhone,
  normalizeCreatorLoginPhone,
  setAuthOtp,
  verifyAuthOtp,
} from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { MobileSasaError, sendOtpSms } from '@/server/providers/mobilesasa'

const OtpSendSchema = z.object({
  action: z.literal('send'),
  phone: z.string().min(1, 'Phone number is required'),
})

const OtpVerifySchema = z.object({
  action: z.literal('verify'),
  phone: z.string().min(1, 'Phone number is required'),
  code: z.string().min(4, 'OTP code is required'),
})

const OtpRequestSchema = z.discriminatedUnion('action', [
  OtpSendSchema,
  OtpVerifySchema,
])

export async function handleAuthOtpPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return Response.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 },
    )
  }

  const parsed = OtpRequestSchema.safeParse(rawBody)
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

  const env = getEnv()

  if (parsed.data.action === 'send') {
    const code = String(randomInt(100000, 1000000))
    setAuthOtp(normalizedPhone, code, 300)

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

    const payload: Record<string, unknown> = {
      ok: true,
      phone: normalizedPhone,
      mode: smsResult.mode,
      expiresInSec: 300,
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

  const verified = verifyAuthOtp(normalizedPhone, parsed.data.code)
  if (!verified) {
    return Response.json(
      { ok: false, error: 'Invalid or expired OTP code' },
      { status: 401 },
    )
  }

  const { creator, isHandleClaimed } = await findOrCreateCreatorByPhone(
    database,
    normalizedPhone,
  )

  const cookie = buildSessionCookie({
    creatorId: creator.id,
    handle: creator.handle,
  })

  return Response.json(
    {
      ok: true,
      creator,
      isHandleClaimed,
    },
    {
      headers: {
        'Set-Cookie': cookie,
      },
    },
  )
}

export const Route = createFileRoute('/api/auth/otp')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleAuthOtpPost(request, db)
      },
    },
  },
})
