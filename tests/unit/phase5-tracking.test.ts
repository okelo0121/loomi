import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@/db'
import { ledger_entries, orders } from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import { getEnv } from '@/lib/env'
import { handleCheckoutPost } from '@/routes/api/checkout'
import { handleDevSimulatePaymentPost } from '@/routes/api/dev.simulate-payment'
import { handleOrderConfirmPost } from '@/routes/api/orders.$token.confirm'
import { handleOrderDisputePost } from '@/routes/api/orders.$token.dispute'
import { handleTrackOtpPost } from '@/routes/api/track.otp'
import { handleIssuePhotoUploadPost } from '@/routes/api/uploads.issue-photo'
import { handleIssuePhotoServeGet } from '@/routes/api/uploads.issues.$filename'
import { handleCourierWebhookPost } from '@/routes/api/webhooks.courier'
import { processEscrowRelease } from '@/server/escrow-processor'
import { signCourierWebhookPayload } from '@/server/providers/courier'
import { clearSmsOutbox, getSmsOutbox } from '@/server/providers/sms-outbox'
import {
  getLocalIssueUploadsDir,
  isSafeIssueFilename,
  MAX_ISSUE_IMAGE_BYTES,
  readLocalIssuePhoto,
  resolveRenderableIssuePhotoUrl,
  uploadIssuePhoto,
} from '@/server/providers/storage'
import {
  clearMemoryEscrowQueue,
  getEscrowJobState,
  scheduleEscrowRelease,
} from '@/server/queue'
import { clearMemoryLockStore, createMemoryLockStore } from '@/server/redis'
import {
  listOrdersByBuyerPhone,
  maskBuyerPhone,
  queryOrderTrackingByToken,
} from '@/server/tracking.server'

const cleanups: Array<() => Promise<void>> = []
const uploadedFilenames: string[] = []

afterEach(async () => {
  clearMemoryLockStore()
  clearMemoryEscrowQueue()
  clearSmsOutbox()
  vi.restoreAllMocks()

  const uploadsDir = getLocalIssueUploadsDir()
  while (uploadedFilenames.length > 0) {
    const filename = uploadedFilenames.pop()
    if (filename && isSafeIssueFilename(filename)) {
      rmSync(path.resolve(uploadsDir, filename), { force: true })
    }
  }

  delete process.env.S3_BUCKET
  delete process.env.S3_ENDPOINT
  delete process.env.S3_REGION
  delete process.env.S3_ACCESS_KEY_ID
  delete process.env.S3_SECRET_ACCESS_KEY
  delete process.env.S3_PUBLIC_BASE_URL
  delete process.env.AT_USERNAME
  delete process.env.AT_API_KEY
  delete process.env.AT_SENDER_ID
  delete process.env.ESCROW_RELEASE_DELAY_MS
  delete process.env.COURIER_WEBHOOK_SECRET
  delete process.env.PUBLIC_BASE_URL
  delete process.env.INTASEND_PUBLISHABLE_KEY
  delete process.env.INTASEND_SECRET_KEY
  process.env.NODE_ENV = 'test'

  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

function multipartFileRequest(
  fieldName: string,
  file: File | string,
  url = 'http://localhost:3000/api/uploads/issue-photo',
): Request {
  const formData = new FormData()
  formData.append(fieldName, file)
  return new Request(url, {
    method: 'POST',
    body: formData,
  })
}

async function createPaidOrderViaCheckout(
  db: Awaited<ReturnType<typeof createTestDb>>['db'],
  opts?: { buyerPhone?: string; rail?: 'mpesa_kes' | 'card_usd'; deliveryMethod?: 'pickup_mtaani' | 'same_day_rider' | 'dhl_diaspora'; idempotencyKey?: string },
) {
  const store = createMemoryLockStore()
  const checkoutRes = await handleCheckoutPost(
    jsonRequest('http://localhost:3000/api/checkout', 'POST', {
      productId: SEED_IDS.products.maasaiDenimJacket,
      selectedSize: 'M',
      deliveryMethod: opts?.deliveryMethod ?? 'pickup_mtaani',
      rail: opts?.rail ?? 'mpesa_kes',
      buyerPhone: opts?.buyerPhone ?? '0712345678',
      buyerLocation: 'Westlands Sarit Locker',
      idempotencyKey: opts?.idempotencyKey ?? `idem-p5-${Date.now()}-${Math.random()}`,
      stylistId: SEED_IDS.creators.amara,
      videoId: SEED_IDS.videos.amaraLook1,
    }),
    db,
    store,
  )
  expect(checkoutRes.status).toBe(201)
  const checkoutJson = (await checkoutRes.json()) as {
    orderRef: string
    trackingToken: string
  }

  const simRes = await handleDevSimulatePaymentPost(
    jsonRequest('http://localhost:3000/api/dev/simulate-payment', 'POST', {
      orderRef: checkoutJson.orderRef,
      state: 'COMPLETE',
    }),
    db,
    store,
  )
  expect(simRes.status).toBe(200)

  const [orderRow] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.ref_code, checkoutJson.orderRef))
    .limit(1)
  expect(orderRow).toBeDefined()

  return {
    orderId: orderRow!.id,
    orderRef: checkoutJson.orderRef,
    trackingToken: checkoutJson.trackingToken,
  }
}

describe('Phase 5 (R1): Issue photo upload, validation, local serve & S3 SigV4', () => {
  it('uploads valid JPEG, PNG, and WEBP files to local disk and serves exact bytes', async () => {
    const cases = [
      { type: 'image/jpeg', name: 'seam-tear.jpg', ext: '.jpg', payload: 'jpeg-bytes-123' },
      { type: 'image/png', name: 'stain.png', ext: '.png', payload: 'png-bytes-456' },
      { type: 'image/webp', name: 'zip.webp', ext: '.webp', payload: 'webp-bytes-789' },
    ] as const

    for (const c of cases) {
      const file = new File([c.payload], c.name, { type: c.type })
      const res = await handleIssuePhotoUploadPost(
        multipartFileRequest('file', file),
      )
      expect(res.status).toBe(201)

      const json = (await res.json()) as {
        ok: boolean
        url: string
        filename: string
        contentType: string
        sizeBytes: number
        mode: string
      }

      expect(json.ok).toBe(true)
      expect(json.mode).toBe('local')
      expect(json.contentType).toBe(c.type)
      expect(json.filename.endsWith(c.ext)).toBe(true)
      expect(json.url).toBe(`/api/uploads/issues/${json.filename}`)
      expect(json.sizeBytes).toBe(c.payload.length)
      uploadedFilenames.push(json.filename)

      const diskPath = path.resolve(getLocalIssueUploadsDir(), json.filename)
      expect(existsSync(diskPath)).toBe(true)

      const serveRes = await handleIssuePhotoServeGet(json.filename)
      expect(serveRes.status).toBe(200)
      expect(serveRes.headers.get('Content-Type')).toBe(c.type)
      expect(serveRes.headers.get('Cache-Control')).toContain('immutable')
      expect(serveRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(await serveRes.text()).toBe(c.payload)
    }

    // Also supports fallback form field name "photo"
    const photoFile = new File(['photo-fallback-bytes'], 'damage.png', {
      type: 'image/png',
    })
    const photoRes = await handleIssuePhotoUploadPost(
      multipartFileRequest('photo', photoFile),
    )
    expect(photoRes.status).toBe(201)
    const photoJson = (await photoRes.json()) as { filename: string }
    uploadedFilenames.push(photoJson.filename)
  })

  it('rejects non-multipart, missing file, empty file, invalid MIME, and >5 MB payloads with 400', async () => {
    const nonMultipartRes = await handleIssuePhotoUploadPost(
      jsonRequest('http://localhost:3000/api/uploads/issue-photo', 'POST', {
        file: 'abc',
      }),
    )
    expect(nonMultipartRes.status).toBe(400)

    const missingFileRes = await handleIssuePhotoUploadPost(
      multipartFileRequest('other', new File(['x'], 'x.png', { type: 'image/png' })),
    )
    expect(missingFileRes.status).toBe(400)

    const stringFieldRes = await handleIssuePhotoUploadPost(
      multipartFileRequest('file', 'not-a-file'),
    )
    expect(stringFieldRes.status).toBe(400)

    const emptyFileRes = await handleIssuePhotoUploadPost(
      multipartFileRequest('file', new File([], 'empty.png', { type: 'image/png' })),
    )
    expect(emptyFileRes.status).toBe(400)

    for (const mime of ['text/plain', 'application/pdf', 'image/svg+xml']) {
      const badMimeRes = await handleIssuePhotoUploadPost(
        multipartFileRequest('file', new File(['bad'], 'bad.file', { type: mime })),
      )
      expect(badMimeRes.status).toBe(400)
    }

    const oversizedBytes = new Uint8Array(MAX_ISSUE_IMAGE_BYTES + 1)
    const oversizedRes = await handleIssuePhotoUploadPost(
      multipartFileRequest(
        'file',
        new File([oversizedBytes], 'huge.jpg', { type: 'image/jpeg' }),
      ),
    )
    expect(oversizedRes.status).toBe(400)
  })

  it('blocks path-traversal filenames with 400 and returns 404 when valid filename is missing', async () => {
    for (const bad of [
      '',
      '.',
      '..',
      '../secret.jpg',
      '..\\secret.jpg',
      'sub/file.jpg',
      'sub%2ffile.jpg',
      'bad.txt',
    ]) {
      const res = await handleIssuePhotoServeGet(bad)
      expect(res.status).toBe(400)
    }

    await expect(readLocalIssuePhoto('../escape.png')).rejects.toMatchObject({
      status: 400,
    })

    const missingRes = await handleIssuePhotoServeGet('nonexistent-issue-photo.png')
    expect(missingRes.status).toBe(404)
  })

  it('signs and PUTs issue photos via AWS SigV4 when S3_BUCKET and S3_ENDPOINT are configured, falling back to local when unset', async () => {
    process.env.S3_BUCKET = 'loomi-disputes'
    process.env.S3_ENDPOINT = 'https://r2.example.com/'
    process.env.S3_REGION = 'auto'
    process.env.S3_ACCESS_KEY_ID = 'AKIAEXAMPLEKEY'
    process.env.S3_SECRET_ACCESS_KEY = 'secret-example-key'
    process.env.S3_PUBLIC_BASE_URL = 'https://cdn.loomi.shop/'

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }))

    const res = await uploadIssuePhoto({
      bytes: new TextEncoder().encode('s3-image-bytes'),
      contentType: 'image/webp; charset=utf-8',
    })

    expect(res.mode).toBe('s3')
    expect(res.contentType).toBe('image/webp')
    expect(res.url).toBe(`https://cdn.loomi.shop/${res.key}`)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const [reqUrl, reqInit] = fetchSpy.mock.calls[0]!
    expect(String(reqUrl)).toBe(
      `https://r2.example.com/loomi-disputes/${res.key}`,
    )
    expect(reqInit?.method).toBe('PUT')
    const headers = reqInit?.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('image/webp')
    expect(headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/)
    expect(headers['x-amz-content-sha256']).toMatch(/^[a-f0-9]{64}$/)
    expect(headers.Authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEKEY/')
    expect(headers.Authorization).toContain(
      'SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date',
    )

    // Without S3_PUBLIC_BASE_URL, uploadIssuePhoto exposes private object URL + renderable proxy serveUrl
    delete process.env.S3_PUBLIC_BASE_URL
    const resNoCdn = await uploadIssuePhoto({
      bytes: new TextEncoder().encode('s3-image-bytes-2'),
      contentType: 'image/png',
    })
    expect(resNoCdn.url).toBe(
      `https://r2.example.com/loomi-disputes/${resNoCdn.key}`,
    )
    expect(resNoCdn.serveUrl).toBe(`/api/uploads/issues/${resNoCdn.filename}`)
    expect(resolveRenderableIssuePhotoUrl(resNoCdn.url)).toBe(
      `/api/uploads/issues/${resNoCdn.filename}`,
    )

    // HTTP upload returns renderable proxy URL and HTTP GET proxies via AWS SigV4 GET from R2
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 200 }))
    const httpUploadRes = await handleIssuePhotoUploadPost(
      multipartFileRequest(
        'file',
        new File(['private-r2-png'], 'r2-proof.png', { type: 'image/png' }),
      ),
    )
    expect(httpUploadRes.status).toBe(201)
    const httpUploadJson = (await httpUploadRes.json()) as {
      ok: boolean
      url: string
      filename: string
      mode: string
    }
    expect(httpUploadJson.mode).toBe('s3')
    expect(httpUploadJson.url).toBe(`/api/uploads/issues/${httpUploadJson.filename}`)

    fetchSpy.mockResolvedValueOnce(
      new Response(new TextEncoder().encode('private-r2-png'), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    )
    const serveR2Res = await handleIssuePhotoServeGet(httpUploadJson.filename)
    expect(serveR2Res.status).toBe(200)
    expect(serveR2Res.headers.get('Content-Type')).toBe('image/png')
    expect(await serveR2Res.text()).toBe('private-r2-png')
    const [getUrl, getInit] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1]!
    expect(String(getUrl)).toBe(
      `https://r2.example.com/loomi-disputes/issues/${httpUploadJson.filename}`,
    )
    expect(getInit?.method).toBe('GET')
    const getHeaders = getInit?.headers as Record<string, string>
    expect(getHeaders.Authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEKEY/')
    expect(getHeaders.Authorization).toContain(
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date',
    )

    // Non-2xx S3 failure throws descriptive error
    fetchSpy.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
    await expect(
      uploadIssuePhoto({
        bytes: new TextEncoder().encode('fail'),
        contentType: 'image/jpeg',
      }),
    ).rejects.toThrow('403')

    // Missing S3_ENDPOINT when S3_REGION='auto' falls back to local disk
    delete process.env.S3_ENDPOINT
    const localFallback = await uploadIssuePhoto({
      bytes: new TextEncoder().encode('local-fallback'),
      contentType: 'image/jpeg',
      envOverride: getEnv(),
    })
    expect(localFallback.mode).toBe('local')
    uploadedFilenames.push(localFallback.filename)
  })
})

describe('Phase 5 (I-05): POST /api/orders/:token/confirm', () => {
  it('cancels the 48h escrow timer and immediately promotes ledger splits on buyer confirmation', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.ESCROW_RELEASE_DELAY_MS = '60000'
    const created = await createPaidOrderViaCheckout(db, {
      idempotencyKey: 'idem-confirm-flow-1',
    })

    // Courier marks order DELIVERED -> schedules 48h (60s in test) timer
    const webhookPayload = JSON.stringify({
      event: 'DELIVERED',
      orderRef: created.orderRef,
    })
    const deliverRes = await handleCourierWebhookPost(
      new Request('http://localhost:3000/api/webhooks/courier', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-courier-signature': signCourierWebhookPayload(webhookPayload),
        },
        body: webhookPayload,
      }),
      db,
    )
    expect(deliverRes.status).toBe(200)
    expect(getEscrowJobState(created.orderId)?.status).toBe('scheduled')

    // Buyer clicks "Confirm Received" -> cancels timer + releases splits immediately
    const confirmRes = await handleOrderConfirmPost(created.trackingToken, db)
    expect(confirmRes.status).toBe(200)
    const confirmJson = (await confirmRes.json()) as {
      ok: boolean
      orderId: string
      orderRef: string
      trackingToken: string
      status: string
      released: boolean
      idempotent: boolean
    }
    expect(confirmJson.ok).toBe(true)
    expect(confirmJson.orderId).toBe(created.orderId)
    expect(confirmJson.status).toBe('RELEASED')
    expect(confirmJson.released).toBe(true)
    expect(confirmJson.idempotent).toBe(false)
    expect(getEscrowJobState(created.orderId)?.status).toBe('cancelled')

    const entries = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, created.orderId))
    expect(entries.length).toBeGreaterThanOrEqual(4)
    for (const entry of entries) {
      if (entry.entry_type === 'ESCROW_HOLD') {
        expect(entry.status).toBe('PAID_OUT')
      } else {
        expect(entry.status).toBe('AVAILABLE')
      }
    }

    // Replaying confirm is idempotent (200)
    const replayRes = await handleOrderConfirmPost(created.trackingToken, db)
    expect(replayRes.status).toBe(200)
    const replayJson = (await replayRes.json()) as typeof confirmJson
    expect(replayJson.released).toBe(false)
    expect(replayJson.idempotent).toBe(true)
  })

  it('allows immediate confirmation from PAID_IN_ESCROW and DISPATCHED, is idempotent on RELEASED, and rejects blocked states with 409', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // PAID_IN_ESCROW seeded order
    const escrowRes = await handleOrderConfirmPost('trk-demo-escrow-100001', db)
    expect(escrowRes.status).toBe(200)
    expect((await escrowRes.json()).status).toBe('RELEASED')

    // DISPATCHED order
    await db
      .update(orders)
      .set({ status: 'DISPATCHED' })
      .where(eq(orders.id, SEED_IDS.orders.deliveredOrder))
    const dispatchedRes = await handleOrderConfirmPost(
      'trk-demo-delivered-100002',
      db,
    )
    expect(dispatchedRes.status).toBe(200)
    expect((await dispatchedRes.json()).status).toBe('RELEASED')

    // Already RELEASED seeded order
    const releasedRes = await handleOrderConfirmPost(
      'trk-demo-released-100003',
      db,
    )
    expect(releasedRes.status).toBe(200)
    const releasedJson = (await releasedRes.json()) as {
      released: boolean
      idempotent: boolean
    }
    expect(releasedJson.released).toBe(false)
    expect(releasedJson.idempotent).toBe(true)

    // Blocked states -> 409
    for (const blockedStatus of [
      'DISPUTED',
      'RETURNED_TO_SELLER',
      'REFUNDED',
      'PENDING_PAY',
    ] as const) {
      await db
        .update(orders)
        .set({ status: blockedStatus })
        .where(eq(orders.id, SEED_IDS.orders.deliveredOrder))

      const blockedRes = await handleOrderConfirmPost(
        'trk-demo-delivered-100002',
        db,
      )
      expect(blockedRes.status).toBe(409)
    }

    expect((await handleOrderConfirmPost('unknown-token', db)).status).toBe(404)
    expect((await handleOrderConfirmPost('   ', db)).status).toBe(400)
  })
})

describe('Phase 5 (I-06): POST /api/orders/:token/dispute & 48h escrow block', () => {
  it('requires uploaded photo and valid reason, marks DISPUTED, cancels 48h timer, and blocks escrow release', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Schedule 48h timer on delivered seeded order
    await scheduleEscrowRelease(SEED_IDS.orders.deliveredOrder, 60_000, { db })
    expect(getEscrowJobState(SEED_IDS.orders.deliveredOrder)?.status).toBe(
      'scheduled',
    )

    // Reject missing/empty/invalid disputePhotoUrl and missing/short reason with 400
    const badPayloads = [
      { reason: 'Item seam torn' },
      { disputePhotoUrl: '', reason: 'Item seam torn' },
      { disputePhotoUrl: 'none', reason: 'Item seam torn' },
      { disputePhotoUrl: '/api/uploads/issues/../evil.png', reason: 'Item seam torn' },
      { disputePhotoUrl: 'https://cdn.loomi.shop/issues/a.jpg', reason: 'no' },
    ]
    for (const payload of badPayloads) {
      const badRes = await handleOrderDisputePost(
        jsonRequest(
          'http://localhost:3000/api/orders/trk-demo-delivered-100002/dispute',
          'POST',
          payload,
        ),
        'trk-demo-delivered-100002',
        db,
      )
      expect(badRes.status).toBe(400)
    }

    // Upload real issue photo first
    const uploadRes = await handleIssuePhotoUploadPost(
      multipartFileRequest(
        'file',
        new File(['torn-hem-bytes'], 'torn-hem.jpg', { type: 'image/jpeg' }),
      ),
    )
    expect(uploadRes.status).toBe(201)
    const uploadJson = (await uploadRes.json()) as {
      url: string
      filename: string
    }
    uploadedFilenames.push(uploadJson.filename)

    // Submit dispute
    const disputeRes = await handleOrderDisputePost(
      jsonRequest(
        'http://localhost:3000/api/orders/trk-demo-delivered-100002/dispute',
        'POST',
        {
          disputePhotoUrl: uploadJson.url,
          reason: 'Hem stitching came undone on arrival',
        },
      ),
      'trk-demo-delivered-100002',
      db,
    )
    expect(disputeRes.status).toBe(200)
    const disputeJson = (await disputeRes.json()) as {
      ok: boolean
      idempotent: boolean
      status: string
      disputePhotoUrl: string
      disputeReason: string
    }
    expect(disputeJson.ok).toBe(true)
    expect(disputeJson.idempotent).toBe(false)
    expect(disputeJson.status).toBe('DISPUTED')
    expect(disputeJson.disputePhotoUrl).toBe(uploadJson.url)
    expect(disputeJson.disputeReason).toBe(
      'Hem stitching came undone on arrival',
    )

    // 48h job is cancelled
    expect(getEscrowJobState(SEED_IDS.orders.deliveredOrder)?.status).toBe(
      'cancelled',
    )

    // Database persisted dispute columns
    const [persisted] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, SEED_IDS.orders.deliveredOrder))
      .limit(1)
    expect(persisted?.status).toBe('DISPUTED')
    expect(persisted?.dispute_photo_url).toBe(uploadJson.url)
    expect(persisted?.dispute_reason).toBe(
      'Hem stitching came undone on arrival',
    )

    // Even if auto-release runs, DISPUTED order is skipped and splits stay PENDING
    const autoReleaseRes = await processEscrowRelease(
      SEED_IDS.orders.deliveredOrder,
      { db },
    )
    expect(autoReleaseRes.released).toBe(false)
    expect(autoReleaseRes.skipped).toBe(true)
    expect(autoReleaseRes.status).toBe('DISPUTED')

    const splitRows = await db
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.order_id, SEED_IDS.orders.deliveredOrder))
    for (const entry of splitRows) {
      expect(entry.status).toBe('PENDING')
    }

    // Confirming a disputed order is blocked (409)
    expect(
      (await handleOrderConfirmPost('trk-demo-delivered-100002', db)).status,
    ).toBe(409)

    // Replaying dispute is idempotent (200)
    const replayRes = await handleOrderDisputePost(
      jsonRequest(
        'http://localhost:3000/api/orders/trk-demo-delivered-100002/dispute',
        'POST',
        {
          disputePhotoUrl: uploadJson.url,
          reason: 'Hem stitching came undone on arrival',
        },
      ),
      'trk-demo-delivered-100002',
      db,
    )
    expect(replayRes.status).toBe(200)
    expect((await replayRes.json()).idempotent).toBe(true)
  })

  it('rejects disputes on RELEASED, RETURNED_TO_SELLER, REFUNDED, PENDING_PAY with 409 and unknown token with 404', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    for (const status of [
      'RELEASED',
      'RETURNED_TO_SELLER',
      'REFUNDED',
      'PENDING_PAY',
    ] as const) {
      await db
        .update(orders)
        .set({ status })
        .where(eq(orders.id, SEED_IDS.orders.releasedDiasporaOrder))

      const res = await handleOrderDisputePost(
        jsonRequest(
          'http://localhost:3000/api/orders/trk-demo-released-100003/dispute',
          'POST',
          {
            disputePhotoUrl: 'https://cdn.loomi.shop/issues/test.png',
            reason: 'Wrong item arrived',
          },
        ),
        'trk-demo-released-100003',
        db,
      )
      expect(res.status).toBe(409)
    }

    const notFoundRes = await handleOrderDisputePost(
      jsonRequest(
        'http://localhost:3000/api/orders/does-not-exist/dispute',
        'POST',
        {
          disputePhotoUrl: 'https://cdn.loomi.shop/issues/test.png',
          reason: 'Wrong item arrived',
        },
      ),
      'does-not-exist',
      db,
    )
    expect(notFoundRes.status).toBe(404)
  })
})

describe('Phase 5 (I-09): Guest tracking queries & POST /api/track/otp', () => {
  it('queries tracking details by token, masks buyer phone, and returns null for unknown tokens', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    expect(maskBuyerPhone('254711000111')).toBe('2547•••••111')
    expect(maskBuyerPhone('+447700900123')).toBe('+447•••••123')
    expect(maskBuyerPhone('12345')).toBe('••••')

    const data = await queryOrderTrackingByToken(db, 'trk-demo-escrow-100001')
    expect(data).not.toBeNull()
    expect(data!.order.refCode).toBe('LM-100001')
    expect(data!.order.status).toBe('PAID_IN_ESCROW')
    expect(data!.order.currency).toBe('KES')
    expect(data!.order.grandTotal).toBe(4700)
    expect(data!.order.maskedBuyerPhone).toBe('2547•••••111')
    expect(typeof data!.order.createdAt).toBe('string')
    expect(data!.product?.title).toBe('Maasai Shuka Panel Denim Jacket')
    expect(data!.brand?.handle).toBe('kawangware_studio')
    expect(data!.stylist?.handle).toBe('amara')

    expect(await queryOrderTrackingByToken(db, 'missing-token')).toBeNull()
    expect(await queryOrderTrackingByToken(db, '   ')).toBeNull()
  })

  it('sends 6-digit OTP via Africa’s Talking outbox, verifies single-use OTP, enforces TTL, and returns matching /t/:token links', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Bad inputs -> 400
    const badJsonRes = await handleTrackOtpPost(
      new Request('http://localhost:3000/api/track/otp', {
        method: 'POST',
        body: '{invalid',
      }),
      db,
    )
    expect(badJsonRes.status).toBe(400)

    const badPhoneRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'send',
        phone: '123',
      }),
      db,
    )
    expect(badPhoneRes.status).toBe(400)

    // Send OTP for local Kenyan number 0711000111 (matches seeded LM-100001 with 254711000111)
    let fakeNow = 1_700_000_000_000
    const store = createMemoryLockStore({ now: () => fakeNow })

    const sendRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'send',
        phone: '0711000111',
      }),
      db,
      store,
      fakeNow,
    )
    expect(sendRes.status).toBe(200)
    const sendJson = (await sendRes.json()) as {
      ok: boolean
      phone: string
      mode: string
      expiresInSec: number
      devOtp: string
    }
    expect(sendJson.ok).toBe(true)
    expect(sendJson.phone).toBe('254711000111')
    expect(sendJson.mode).toBe('mock')
    expect(sendJson.expiresInSec).toBe(300)
    expect(sendJson.devOtp).toMatch(/^\d{6}$/)

    const outbox = getSmsOutbox({ to: '254711000111' })
    expect(outbox).toHaveLength(1)
    expect(outbox[0]!.message).toContain(sendJson.devOtp)

    // Wrong OTP -> 401
    const wrongRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'verify',
        phone: '0711000111',
        code: '000000',
      }),
      db,
      store,
      fakeNow,
    )
    expect(wrongRes.status).toBe(401)

    // Also create a card_usd order with '+254711000111' to verify dual-rail Kenyan matching
    await createPaidOrderViaCheckout(db, {
      buyerPhone: '+254711000111',
      rail: 'card_usd',
      deliveryMethod: 'dhl_diaspora',
      idempotencyKey: 'idem-kenya-card-match',
    })

    // Verify valid OTP using +254711000111 formatting -> returns both LM-100001 and the new card_usd order
    const verifyRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'verify',
        phone: '+254711000111',
        code: sendJson.devOtp,
      }),
      db,
      store,
      fakeNow,
    )
    expect(verifyRes.status).toBe(200)
    const verifyJson = (await verifyRes.json()) as {
      ok: boolean
      phone: string
      count: number
      orders: Array<{
        refCode: string
        trackingToken: string
        trackingUrl: string
        rail: string
      }>
    }
    expect(verifyJson.ok).toBe(true)
    expect(verifyJson.phone).toBe('254711000111')
    expect(verifyJson.count).toBe(2)
    expect(
      verifyJson.orders.some(
        (o) =>
          o.refCode === 'LM-100001' &&
          o.trackingUrl === '/t/trk-demo-escrow-100001',
      ),
    ).toBe(true)
    expect(verifyJson.orders.some((o) => o.rail === 'card_usd')).toBe(true)

    // Replay same OTP -> 401 (single-use)
    const replayRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'verify',
        phone: '0711000111',
        code: sendJson.devOtp,
      }),
      db,
      store,
      fakeNow,
    )
    expect(replayRes.status).toBe(401)

    // TTL expiry after 300s -> 401
    const sendExpireRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'send',
        phone: '0711000111',
      }),
      db,
      store,
      fakeNow,
    )
    const expireOtp = ((await sendExpireRes.json()) as { devOtp: string }).devOtp
    fakeNow += 300_000
    const expiredVerifyRes = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'verify',
        phone: '0711000111',
        code: expireOtp,
      }),
      db,
      store,
      fakeNow,
    )
    expect(expiredVerifyRes.status).toBe(401)

    // International E.164 lookup (+447700900123 -> LM-100003) & empty phone lookup
    const intlList = await listOrdersByBuyerPhone(db, '+447700900123')
    expect(intlList.orders).toHaveLength(1)
    expect(intlList.orders[0]!.refCode).toBe('LM-100003')
    expect(intlList.orders[0]!.currency).toBe('USD')
    expect(intlList.orders[0]!.grandTotal).toBe(7000)

    const emptyList = await listOrdersByBuyerPhone(db, '0799888777')
    expect(emptyList.orders).toEqual([])
  })

  it('uses Africa’s Talking HTTP endpoint and omits devOtp when AT credentials are configured', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.AT_USERNAME = 'loomi_live'
    process.env.AT_API_KEY = 'at_secret_key'
    process.env.AT_SENDER_ID = 'LOOMI'

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ SMSMessageData: { Recipients: [] } }), {
          status: 201,
        }),
      )

    const store = createMemoryLockStore()
    const res = await handleTrackOtpPost(
      jsonRequest('http://localhost:3000/api/track/otp', 'POST', {
        action: 'send',
        phone: '0711000111',
      }),
      db,
      store,
    )
    expect(res.status).toBe(200)
    const json = (await res.json()) as Record<string, unknown>
    expect(json.ok).toBe(true)
    expect(json.mode).toBe('africas_talking')
    expect(json.devOtp).toBeUndefined()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toBe('https://api.africastalking.com/version1/messaging')
    expect(init?.method).toBe('POST')
  })
})
