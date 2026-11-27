import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@/db'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import { handleAuthOtpPost } from '@/routes/api/auth.otp'
import { handleTrackOtpPost } from '@/routes/api/track.otp'
import { handleCourierWebhookPost } from '@/routes/api/webhooks.courier'
import { handleMobileSasaWebhookPost } from '@/routes/api/webhooks.mobilesasa'
import { clearAuthOtps } from '@/server/auth'
import { signCourierWebhookPayload } from '@/server/providers/courier'
import {
  clearMobileSasaRecords,
  getMobileSasaMessageRecord,
  MOBILESASA_SEND_ENDPOINT,
  MobileSasaError,
  sendSms,
  signMobileSasaWebhookPayload,
} from '@/server/providers/mobilesasa'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'
import { clearMemoryEscrowQueue } from '@/server/queue'
import { clearMemoryLockStore } from '@/server/redis'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearAuthOtps()
  clearSmsOutbox()
  clearMobileSasaRecords()
  clearMemoryLockStore()
  clearMemoryEscrowQueue()
  vi.restoreAllMocks()

  delete process.env.MOBILESASA_TOKEN
  delete process.env.MOBILESASA_SENDER_ID
  delete process.env.MOBILESASA_WEBHOOK_SECRET
  delete process.env.AT_USERNAME
  delete process.env.AT_API_KEY
  process.env.NODE_ENV = 'test'

  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

describe('MobileSasa SMS Provider & Delivery Report Webhook', () => {
  it('sends SMS via MobileSasa Bearer API, records messageId on 0200, and handles 0402/0409/0422 cleanly', async () => {
    process.env.MOBILESASA_TOKEN = 'ms-live-token-123'
    process.env.MOBILESASA_SENDER_ID = 'LOOMI'

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: true,
            responseCode: '0200',
            message: 'Message accepted for processing',
            messageId: 'ms-msg-001',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    const result = await sendSms({
      to: '254712345678',
      message: 'Your Loomi verification code is 654321.',
    })

    expect(result.mode).toBe('mobilesasa')
    expect(result.messageId).toBe('ms-msg-001')
    expect(result.responseCode).toBe('0200')
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toBe(MOBILESASA_SEND_ENDPOINT)
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer ms-live-token-123',
    )
    expect(JSON.parse(String(init?.body))).toEqual({
      senderID: 'LOOMI',
      phone: '254712345678',
      message: 'Your Loomi verification code is 654321.',
    })

    const stored = getMobileSasaMessageRecord('ms-msg-001')
    expect(stored?.phone).toBe('254712345678')
    expect(stored?.responseCode).toBe('0200')

    // 0402 low balance
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: false,
          responseCode: '0402',
          message: 'Insufficient units',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await expect(
      sendSms({ to: '254712345678', message: 'Low balance test' }),
    ).rejects.toMatchObject({
      name: 'MobileSasaError',
      status: 402,
      responseCode: '0402',
    } satisfies Partial<MobileSasaError>)

    // 0409 duplicate blocked
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: false,
          responseCode: '0409',
          message: 'Duplicate message',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await expect(
      sendSms({ to: '254712345678', message: 'Duplicate test' }),
    ).rejects.toMatchObject({
      status: 409,
      responseCode: '0409',
    })

    // 0422 invalid phone
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: false,
          responseCode: '0422',
          message: 'Invalid phone number',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    await expect(
      sendSms({ to: 'bad-phone', message: 'Invalid phone test' }),
    ).rejects.toMatchObject({
      status: 422,
      responseCode: '0422',
    })
  })

  it('routes /api/auth/otp, /api/track/otp, and /api/webhooks/courier through MobileSasa and falls back to local outbox when unset', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Without MOBILESASA_TOKEN -> local outbox fallback
    const localRes = await sendSms({
      to: '254711000111',
      message: 'Local simulator message',
    })
    expect(localRes.mode).toBe('mock')
    expect(getSmsOutbox({ to: '254711000111' })).toHaveLength(1)

    // With MOBILESASA_TOKEN -> live MobileSasa & omits devOtp
    process.env.MOBILESASA_TOKEN = 'ms-live-token-xyz'
    process.env.MOBILESASA_SENDER_ID = 'LOOMI'

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        new Response(
          JSON.stringify({
            status: true,
            responseCode: '0200',
            message: 'Accepted',
            messageId: `ms-${Math.random().toString(16).slice(2, 8)}`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    const authOtpRes = await handleAuthOtpPost(
      new Request('http://localhost:3000/api/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', phone: '0733345603' }),
      }),
      db,
    )
    expect(authOtpRes.status).toBe(200)
    const authOtpJson = (await authOtpRes.json()) as {
      mode: string
      messageId?: string
      devOtp?: string
    }
    expect(authOtpJson.mode).toBe('mobilesasa')
    expect(authOtpJson.messageId).toBeTruthy()
    expect(authOtpJson.devOtp).toBeUndefined()

    const trackOtpRes = await handleTrackOtpPost(
      new Request('http://localhost:3000/api/track/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', phone: '0711000111' }),
      }),
      db,
    )
    expect(trackOtpRes.status).toBe(200)
    const trackOtpJson = (await trackOtpRes.json()) as {
      mode: string
      messageId?: string
      devOtp?: string
    }
    expect(trackOtpJson.mode).toBe('mobilesasa')
    expect(trackOtpJson.messageId).toBeTruthy()
    expect(trackOtpJson.devOtp).toBeUndefined()

    // Courier DISPATCHED webhook triggers tracking SMS via MobileSasa
    const dispatchBody = JSON.stringify({
      event: 'DISPATCHED',
      orderId: SEED_IDS.orders.escrowOrder,
    })
    const courierRes = await handleCourierWebhookPost(
      new Request('http://localhost:3000/api/webhooks/courier', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-courier-signature': signCourierWebhookPayload(dispatchBody),
        },
        body: dispatchBody,
      }),
      db,
    )
    expect(courierRes.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
  })

  it('verifies X-MobileSasa-Secret & X-MobileSasa-Signature on POST /api/webhooks/mobilesasa and logs DLR status', async () => {
    process.env.MOBILESASA_TOKEN = 'ms-live-token-dlr'
    process.env.MOBILESASA_SENDER_ID = 'LOOMI'
    process.env.MOBILESASA_WEBHOOK_SECRET = 'ms-webhook-secret-999'

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: true,
          responseCode: '0200',
          message: 'Accepted',
          messageId: 'ms-dlr-101',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await sendSms({
      to: '254712345678',
      message: 'Escrow tracking link',
    })

    const payload = JSON.stringify({
      messageId: 'ms-dlr-101',
      status: 'Delivered',
      phone: '254712345678',
    })

    // Missing headers -> 401
    const noHeaderRes = await handleMobileSasaWebhookPost(
      new Request('http://localhost:3000/api/webhooks/mobilesasa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      }),
    )
    expect(noHeaderRes.status).toBe(401)

    // Wrong secret -> 401
    const wrongSecretRes = await handleMobileSasaWebhookPost(
      new Request('http://localhost:3000/api/webhooks/mobilesasa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MobileSasa-Secret': 'wrong-secret',
        },
        body: payload,
      }),
    )
    expect(wrongSecretRes.status).toBe(401)

    // Wrong signature -> 401
    const wrongSigRes = await handleMobileSasaWebhookPost(
      new Request('http://localhost:3000/api/webhooks/mobilesasa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MobileSasa-Secret': 'ms-webhook-secret-999',
          'X-MobileSasa-Signature': 'deadbeef',
        },
        body: payload,
      }),
    )
    expect(wrongSigRes.status).toBe(401)

    // Valid secret + valid HMAC signature -> 200 & updates matching messageId
    const validSig = signMobileSasaWebhookPayload(
      payload,
      'ms-webhook-secret-999',
    )
    const okRes = await handleMobileSasaWebhookPost(
      new Request('http://localhost:3000/api/webhooks/mobilesasa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MobileSasa-Secret': 'ms-webhook-secret-999',
          'X-MobileSasa-Signature': validSig,
        },
        body: payload,
      }),
    )
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      ok: boolean
      messageId: string
      status: string
      matched: boolean
    }
    expect(okJson.ok).toBe(true)
    expect(okJson.messageId).toBe('ms-dlr-101')
    expect(okJson.status).toBe('Delivered')
    expect(okJson.matched).toBe(true)
    expect(getMobileSasaMessageRecord('ms-dlr-101')?.deliveryStatus).toBe(
      'Delivered',
    )

    // Also accepts Failed and Undelivered statuses
    for (const status of ['Failed', 'Undelivered'] as const) {
      const dlrBody = JSON.stringify({
        messageId: `ms-dlr-${status.toLowerCase()}`,
        status,
      })
      const res = await handleMobileSasaWebhookPost(
        new Request('http://localhost:3000/api/webhooks/mobilesasa', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-MobileSasa-Secret': 'ms-webhook-secret-999',
            'X-MobileSasa-Signature': signMobileSasaWebhookPayload(
              dlrBody,
              'ms-webhook-secret-999',
            ),
          },
          body: dlrBody,
        }),
      )
      expect(res.status).toBe(200)
      expect((await res.json()).status).toBe(status)
    }
  })
})
