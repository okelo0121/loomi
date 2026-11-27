import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@/db'
import { ledger_entries } from '@/db/schema'
import { SEED_IDS, seedDatabase } from '@/db/seed'
import {
  convertUsdCentsToKes,
  DEFAULT_FX_KES_PER_USD,
  deriveDefaultUsdCents,
} from '@/lib/business-rules'
import {
  handleAuthGoogleGet,
  handleAuthGooglePost,
} from '@/routes/api/auth.google'
import { handleAuthOtpPost } from '@/routes/api/auth.otp'
import {
  handleAuthSessionDelete,
  handleAuthSessionGet,
} from '@/routes/api/auth.session'
import {
  handleDevSmsOutboxDelete,
  handleDevSmsOutboxGet,
} from '@/routes/api/dev.sms-outbox'
import {
  handleStudioProductsGet,
  handleStudioProductsPost,
} from '@/routes/api/studio.products'
import {
  handleStudioProfileGet,
  handleStudioProfilePost,
} from '@/routes/api/studio.profile'
import { handleStudioUploadUrlPost } from '@/routes/api/studio.upload-url'
import { handleStudioVideosPost } from '@/routes/api/studio.videos'
import { handleStudioWalletGet } from '@/routes/api/studio.wallet'
import { handleStudioWithdrawPost } from '@/routes/api/studio.withdraw'
import { Route as MockStreamRoute } from '@/routes/api/uploads.mock-stream.$uid'
import {
  acquireWithdrawalLock,
  clearAuthOtps,
  clearWithdrawalStores,
  normalizeCreatorLoginPhone,
  releaseWithdrawalLock,
  setAuthOtp,
  verifyAuthOtp,
} from '@/server/auth'
import { queryLookbookByHandle } from '@/server/lookbook.server'
import { clearSmsOutbox } from '@/server/providers/sms-outbox'
import { RESERVED_HANDLES } from '@/server/studio.server'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearAuthOtps()
  clearWithdrawalStores()
  clearSmsOutbox()
  vi.restoreAllMocks()
  delete process.env.AT_USERNAME
  delete process.env.AT_API_KEY
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  delete process.env.GOOGLE_REDIRECT_URI
  process.env.NODE_ENV = 'test'

  while (cleanups.length > 0) {
    const close = cleanups.pop()
    if (close) await close()
  }
})

function extractCookieValue(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy()
  return setCookieHeader!.split(';')[0]
}

function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  cookie?: string,
): Request {
  const headers: Record<string, string> = {}
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (cookie) {
    headers.Cookie = cookie
  }
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

describe('Phase 3: Phone OTP, Africa Talking outbox & Google auth', () => {
  it('sends OTP to outbox, normalizes seeded phone formats (07 / +254 / 254), and verifies single-use OTP', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    expect(normalizeCreatorLoginPhone('0733345603')).toBe('254733345603')
    expect(normalizeCreatorLoginPhone('+254733345603')).toBe('254733345603')
    expect(normalizeCreatorLoginPhone('254733345603')).toBe('254733345603')
    expect(normalizeCreatorLoginPhone('+447700900123')).toBe('+447700900123')

    // Send OTP for @amara using 07... local Kenyan format
    const sendRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'send',
        phone: '0733345603',
      }),
      db,
    )
    expect(sendRes.status).toBe(200)
    const sendJson = (await sendRes.json()) as {
      ok: boolean
      phone: string
      devOtp: string
    }
    expect(sendJson.ok).toBe(true)
    expect(sendJson.phone).toBe('254733345603')
    expect(sendJson.devOtp).toMatch(/^\d{6}$/)

    // Inspect /api/dev/sms-outbox
    const outboxRes = handleDevSmsOutboxGet(
      new Request('http://localhost:3000/api/dev/sms-outbox?to=254733345603'),
    )
    expect(outboxRes.status).toBe(200)
    const outboxJson = (await outboxRes.json()) as {
      count: number
      entries: Array<{ to: string; message: string }>
    }
    expect(outboxJson.count).toBe(1)
    expect(outboxJson.entries[0].to).toBe('254733345603')
    expect(outboxJson.entries[0].message).toContain(sendJson.devOtp)

    // Wrong OTP fails with 401
    const wrongVerifyRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '+254733345603',
        code: '000000',
      }),
      db,
    )
    expect(wrongVerifyRes.status).toBe(401)

    // Correct OTP succeeds and matches seeded @amara
    const verifyRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '+254733345603',
        code: sendJson.devOtp,
      }),
      db,
    )
    expect(verifyRes.status).toBe(200)
    const cookie = extractCookieValue(verifyRes.headers.get('set-cookie'))
    expect(cookie).toContain('loomi_session=')

    const verifyJson = (await verifyRes.json()) as {
      ok: boolean
      isHandleClaimed: boolean
      creator: { id: string; handle: string }
    }
    expect(verifyJson.ok).toBe(true)
    expect(verifyJson.isHandleClaimed).toBe(true)
    expect(verifyJson.creator.id).toBe(SEED_IDS.creators.amara)
    expect(verifyJson.creator.handle).toBe('amara')

    // Single-use OTP: second verify attempt with same code fails
    const replayRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '254733345603',
        code: sendJson.devOtp,
      }),
      db,
    )
    expect(replayRes.status).toBe(401)

    // Expired OTP rejection with injectable clock
    setAuthOtp('254711111111', '654321', 300, 1_000_000)
    expect(verifyAuthOtp('254711111111', '654321', 1_000_000 + 301_000)).toBe(
      false,
    )

    // Clear outbox and verify 403 in production with live AT credentials
    const clearRes = handleDevSmsOutboxDelete()
    expect(clearRes.status).toBe(200)

    process.env.NODE_ENV = 'production'
    process.env.AT_USERNAME = 'sandbox'
    process.env.AT_API_KEY = 'live-key'
    const prodOutboxRes = handleDevSmsOutboxGet(
      new Request('http://localhost:3000/api/dev/sms-outbox'),
    )
    expect(prodOutboxRes.status).toBe(403)
  })

  it('creates pending_ creator via Google mock sign-in, validates session cookie, and blocks pending_ lookbooks', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    const googleRes = await handleAuthGooglePost(
      jsonRequest('http://localhost:3000/api/auth/google', 'POST', {
        email: 'newcreator@loomi.shop',
        name: 'New Creator',
      }),
      db,
    )
    expect(googleRes.status).toBe(200)
    const cookie = extractCookieValue(googleRes.headers.get('set-cookie'))
    const googleJson = (await googleRes.json()) as {
      ok: boolean
      isHandleClaimed: boolean
      creator: { id: string; handle: string; email: string }
    }
    expect(googleJson.ok).toBe(true)
    expect(googleJson.isHandleClaimed).toBe(false)
    expect(googleJson.creator.handle).toMatch(/^pending_[a-f0-9]+$/)
    expect(googleJson.creator.email).toBe('newcreator@loomi.shop')

    // Unclaimed temporary handle must return null in queryLookbookByHandle (404)
    const pendingLookbook = await queryLookbookByHandle(
      db,
      googleJson.creator.handle,
    )
    expect(pendingLookbook).toBeNull()

    // Session GET returns authenticated creator
    const sessionRes = await handleAuthSessionGet(
      jsonRequest(
        'http://localhost:3000/api/auth/session',
        'GET',
        undefined,
        cookie,
      ),
      db,
    )
    const sessionJson = (await sessionRes.json()) as {
      authenticated: boolean
      isHandleClaimed: boolean
      creator: { id: string } | null
    }
    expect(sessionJson.authenticated).toBe(true)
    expect(sessionJson.isHandleClaimed).toBe(false)
    expect(sessionJson.creator?.id).toBe(googleJson.creator.id)

    // Tampered cookie is rejected
    const tamperedRes = await handleStudioProfileGet(
      jsonRequest(
        'http://localhost:3000/api/studio/profile',
        'GET',
        undefined,
        `${cookie}tampered`,
      ),
      db,
    )
    expect(tamperedRes.status).toBe(401)

    // Malformed percent-encoded cookie does not throw URIError:
    // GET /api/auth/session -> 200 unauthenticated; Studio endpoints -> 401 (never 500)
    const malformedCookie = 'loomi_session=%ZZ'
    const malformedSessionRes = await handleAuthSessionGet(
      jsonRequest(
        'http://localhost:3000/api/auth/session',
        'GET',
        undefined,
        malformedCookie,
      ),
      db,
    )
    expect(malformedSessionRes.status).toBe(200)
    const malformedSessionJson = (await malformedSessionRes.json()) as {
      authenticated: boolean
      creator: unknown
      isHandleClaimed: boolean
    }
    expect(malformedSessionJson.authenticated).toBe(false)
    expect(malformedSessionJson.creator).toBeNull()
    expect(malformedSessionJson.isHandleClaimed).toBe(false)

    const malformedStudioResponses = await Promise.all([
      handleStudioProfileGet(
        jsonRequest(
          'http://localhost:3000/api/studio/profile',
          'GET',
          undefined,
          malformedCookie,
        ),
        db,
      ),
      handleStudioProfilePost(
        jsonRequest(
          'http://localhost:3000/api/studio/profile',
          'POST',
          { handle: 'valid_handle' },
          malformedCookie,
        ),
        db,
      ),
      handleStudioUploadUrlPost(
        jsonRequest(
          'http://localhost:3000/api/studio/upload-url',
          'POST',
          {},
          malformedCookie,
        ),
        db,
      ),
      handleStudioProductsGet(
        jsonRequest(
          'http://localhost:3000/api/studio/products',
          'GET',
          undefined,
          malformedCookie,
        ),
        db,
      ),
      handleStudioProductsPost(
        jsonRequest(
          'http://localhost:3000/api/studio/products',
          'POST',
          { title: 'Test Item', price_kes: 1500 },
          malformedCookie,
        ),
        db,
      ),
      handleStudioVideosPost(
        jsonRequest(
          'http://localhost:3000/api/studio/videos',
          'POST',
          { stream_uid: 'uid', hls_url: 'https://example.com/a.m3u8', tags: [] },
          malformedCookie,
        ),
        db,
      ),
      handleStudioWalletGet(
        jsonRequest(
          'http://localhost:3000/api/studio/wallet',
          'GET',
          undefined,
          malformedCookie,
        ),
        db,
      ),
      handleStudioWithdrawPost(
        jsonRequest(
          'http://localhost:3000/api/studio/withdraw',
          'POST',
          { amount: 500, currency: 'KES', idempotencyKey: 'bad-cookie' },
          malformedCookie,
        ),
        db,
      ),
    ])
    for (const res of malformedStudioResponses) {
      expect(res.status).toBe(401)
    }

    // Session DELETE clears cookie
    const deleteRes = handleAuthSessionDelete()
    expect(deleteRes.status).toBe(200)
    expect(deleteRes.headers.get('set-cookie')).toContain('Max-Age=0')

    // Mock Google POST sign-in is blocked with 403 in production
    process.env.NODE_ENV = 'production'
    const prodGoogleRes = await handleAuthGooglePost(
      jsonRequest('http://localhost:3000/api/auth/google', 'POST', {
        email: 'blocked@loomi.shop',
      }),
      db,
    )
    expect(prodGoogleRes.status).toBe(403)
  })

  it('runs live Google OAuth 2.0 with CSRF state cookie, exchanges code, hydrates avatar, and preserves handle/redirect', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:3000/api/auth/google'

    // 1. Start OAuth flow with ?handle=nairobi_new
    const startRes = await handleAuthGoogleGet(
      new Request(
        'http://localhost:3000/api/auth/google?start=1&handle=nairobi_new&redirect=/studio/upload',
      ),
      db,
    )
    expect(startRes.status).toBe(302)
    const location = startRes.headers.get('location')
    expect(location).toBeTruthy()
    const googleAuthUrl = new URL(location!)
    expect(googleAuthUrl.origin).toBe('https://accounts.google.com')
    expect(googleAuthUrl.searchParams.get('client_id')).toBe(
      'test-client.apps.googleusercontent.com',
    )
    expect(googleAuthUrl.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3000/api/auth/google',
    )
    const state = googleAuthUrl.searchParams.get('state')
    expect(state).toBeTruthy()
    const stateCookie = extractCookieValue(startRes.headers.get('set-cookie'))
    expect(stateCookie).toContain('loomi_google_oauth_state=')

    // 2. Callback without matching state cookie is rejected cleanly -> /auth?error=invalid_state
    const missingCookieRes = await handleAuthGoogleGet(
      new Request(
        `http://localhost:3000/api/auth/google?code=auth-code-123&state=${encodeURIComponent(state!)}`,
      ),
      db,
    )
    expect(missingCookieRes.status).toBe(302)
    expect(missingCookieRes.headers.get('location')).toContain(
      '/auth?error=invalid_state',
    )

    // 3. Valid callback exchanges code, creates creator with avatar, and redirects to /studio/settings?handle=nairobi_new
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'google-access-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: 'google.creator@loomi.shop',
            verified_email: true,
            name: 'Google Creator',
            picture: 'https://lh3.googleusercontent.com/avatar.jpg',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )

    const callbackRes = await handleAuthGoogleGet(
      new Request(
        `http://localhost:3000/api/auth/google?code=auth-code-123&state=${encodeURIComponent(state!)}`,
        { headers: { Cookie: stateCookie } },
      ),
      db,
    )
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(callbackRes.status).toBe(302)
    expect(callbackRes.headers.get('location')).toBe(
      'http://localhost:3000/studio/settings?handle=nairobi_new',
    )
    const setCookies = callbackRes.headers.getSetCookie
      ? callbackRes.headers.getSetCookie()
      : [callbackRes.headers.get('set-cookie') ?? '']
    const sessionCookie = setCookies.find((c) => c.startsWith('loomi_session='))
    expect(sessionCookie).toBeTruthy()
    const sessionRes = await handleAuthSessionGet(
      jsonRequest(
        'http://localhost:3000/api/auth/session',
        'GET',
        undefined,
        sessionCookie!.split(';')[0],
      ),
      db,
    )
    const sessionJson = (await sessionRes.json()) as {
      authenticated: boolean
      creator: { email: string; avatar_url: string | null }
      providers: { googleOAuth: boolean }
    }
    expect(sessionJson.authenticated).toBe(true)
    expect(sessionJson.providers.googleOAuth).toBe(true)
    expect(sessionJson.creator.email).toBe('google.creator@loomi.shop')
    expect(sessionJson.creator.avatar_url).toBe(
      'https://lh3.googleusercontent.com/avatar.jpg',
    )

    // 4. Existing claimed creator (@amara) redirects directly to requested /studio/upload
    const startClaimedRes = await handleAuthGoogleGet(
      new Request(
        'http://localhost:3000/api/auth/google?start=1&redirect=/studio/upload',
      ),
      db,
    )
    const claimedState = new URL(
      startClaimedRes.headers.get('location')!,
    ).searchParams.get('state')!
    const claimedStateCookie = extractCookieValue(
      startClaimedRes.headers.get('set-cookie'),
    )
    fetchSpy
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'google-access-token-2' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: 'amara@loomi.shop',
            verified_email: true,
          }),
          { status: 200 },
        ),
      )

    const claimedCallbackRes = await handleAuthGoogleGet(
      new Request(
        `http://localhost:3000/api/auth/google?code=auth-code-amara&state=${encodeURIComponent(claimedState)}`,
        { headers: { Cookie: claimedStateCookie } },
      ),
      db,
    )
    expect(claimedCallbackRes.status).toBe(302)
    expect(claimedCallbackRes.headers.get('location')).toBe(
      'http://localhost:3000/studio/upload',
    )

    // 5. User cancel redirects to /auth?error=google_cancelled
    const cancelRes = await handleAuthGoogleGet(
      new Request(
        `http://localhost:3000/api/auth/google?error=access_denied&state=${encodeURIComponent(claimedState)}`,
        { headers: { Cookie: claimedStateCookie } },
      ),
      db,
    )
    expect(cancelRes.status).toBe(302)
    expect(cancelRes.headers.get('location')).toBe(
      'http://localhost:3000/auth?error=google_cancelled&redirect=%2Fstudio%2Fupload',
    )
  })
})

describe('Phase 3: Profile handle claim, reserved names & payout validation', () => {
  it('enforces @handle uniqueness (409), reserved names (400), pending_ rejection (400), and payout destination validation (400)', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Sign in new creator via Google mock
    const loginRes = await handleAuthGooglePost(
      jsonRequest('http://localhost:3000/api/auth/google', 'POST', {
        email: 'brand_owner@loomi.shop',
      }),
      db,
    )
    const cookie = extractCookieValue(loginRes.headers.get('set-cookie'))

    // Reject duplicate handle ('@Amara' -> 'amara') with 409
    const dupRes = await handleStudioProfilePost(
      jsonRequest(
        'http://localhost:3000/api/studio/profile',
        'POST',
        { handle: '@Amara' },
        cookie,
      ),
      db,
    )
    expect(dupRes.status).toBe(409)

    // Reject all reserved names
    for (const reserved of RESERVED_HANDLES) {
      const res = await handleStudioProfilePost(
        jsonRequest(
          'http://localhost:3000/api/studio/profile',
          'POST',
          { handle: reserved },
          cookie,
        ),
        db,
      )
      expect(res.status).toBe(400)
    }

    // Reject pending_* handle
    const pendingRes = await handleStudioProfilePost(
      jsonRequest(
        'http://localhost:3000/api/studio/profile',
        'POST',
        { handle: 'pending_custom123' },
        cookie,
      ),
      db,
    )
    expect(pendingRes.status).toBe(400)

    // Reject invalid payout destination
    const badPayoutRes = await handleStudioProfilePost(
      jsonRequest(
        'http://localhost:3000/api/studio/profile',
        'POST',
        {
          handle: 'lamu_atelier',
          payout_method: 'mpesa',
          payout_destination: 'not-a-phone',
        },
        cookie,
      ),
      db,
    )
    expect(badPayoutRes.status).toBe(400)

    // Valid claim + M-Pesa normalization
    const okRes = await handleStudioProfilePost(
      jsonRequest(
        'http://localhost:3000/api/studio/profile',
        'POST',
        {
          handle: '@Lamu_Atelier',
          role: 'both',
          payout_method: 'mpesa',
          payout_destination: '0712999888',
          pickup_locker_id: 'PM-WESTLANDS-04',
          fit_note: 'Relaxed coastal linen fits.',
        },
        cookie,
      ),
      db,
    )
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as {
      ok: boolean
      isHandleClaimed: boolean
      creator: {
        handle: string
        role: string
        payout_destination: string
        pickup_locker_id: string
      }
    }
    expect(okJson.ok).toBe(true)
    expect(okJson.isHandleClaimed).toBe(true)
    expect(okJson.creator.handle).toBe('lamu_atelier')
    expect(okJson.creator.role).toBe('both')
    expect(okJson.creator.payout_destination).toBe('254712999888')
    expect(okJson.creator.pickup_locker_id).toBe('PM-WESTLANDS-04')
  })
})

describe('Phase 3: Tagging Studio — CF Stream upload, SKU FX & allow_stylist_tagging enforcement', () => {
  it('issues mock CF upload URL, accepts PUT/POST/GET on mock stream, derives USD FX, and enforces allow_stylist_tagging', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Authenticate as @amara (stylist)
    setAuthOtp('254733345603', '112233')
    const amaraLogin = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '0733345603',
        code: '112233',
      }),
      db,
    )
    const amaraCookie = extractCookieValue(amaraLogin.headers.get('set-cookie'))

    // 1. Request upload URL & upload via mock-stream handler
    const uploadUrlRes = await handleStudioUploadUrlPost(
      jsonRequest(
        'http://localhost:3000/api/studio/upload-url',
        'POST',
        { maxDurationSeconds: 120 },
        amaraCookie,
      ),
      db,
    )
    expect(uploadUrlRes.status).toBe(200)
    const uploadUrlJson = (await uploadUrlRes.json()) as {
      ok: boolean
      uid: string
      uploadURL: string
      hlsUrl: string
      mode: string
    }
    expect(uploadUrlJson.mode).toBe('mock')
    expect(uploadUrlJson.uploadURL).toBe(
      `/api/uploads/mock-stream/${uploadUrlJson.uid}`,
    )

    const mockHandlers = MockStreamRoute.options.server!.handlers! as {
      PUT: (ctx: {
        request: Request
        params: { uid: string }
      }) => Promise<Response>
      GET: (ctx: { params: { uid: string } }) => Promise<Response>
    }
    const putRes = await mockHandlers.PUT({
      request: new Request(`http://localhost:3000${uploadUrlJson.uploadURL}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'video/mp4' },
        body: new Uint8Array([1, 2, 3, 4]),
      }),
      params: { uid: uploadUrlJson.uid },
    })
    expect(putRes.status).toBe(200)
    const getRes = await mockHandlers.GET({
      params: { uid: uploadUrlJson.uid },
    })
    const getJson = (await getRes.json()) as {
      uploaded: boolean
      hlsUrl: string
      mp4Url: string
    }
    expect(getJson.uploaded).toBe(true)
    expect(getJson.hlsUrl).toContain('.m3u8')

    // 2. Create own SKU omitting price_usd -> auto-derives via deriveDefaultUsdCents at FX 130
    const createSkuRes = await handleStudioProductsPost(
      jsonRequest(
        'http://localhost:3000/api/studio/products',
        'POST',
        {
          title: 'Amara Curated Belt',
          price_kes: 3000,
          stock_count: 4,
          allow_stylist_tagging: true,
          stylist_commission_pct: 15,
        },
        amaraCookie,
      ),
      db,
    )
    expect(createSkuRes.status).toBe(201)
    const createSkuJson = (await createSkuRes.json()) as {
      ok: boolean
      product: { id: string; price_usd: number; slug: string }
    }
    expect(createSkuJson.product.price_usd).toBe(
      deriveDefaultUsdCents(3000, DEFAULT_FX_KES_PER_USD),
    )
    expect(createSkuJson.product.price_usd).toBe(2400)

    // Invalid stylist_commission_pct (> 30) fails with 400
    const badCommRes = await handleStudioProductsPost(
      jsonRequest(
        'http://localhost:3000/api/studio/products',
        'POST',
        {
          title: 'Too High Commission',
          price_kes: 2000,
          stylist_commission_pct: 35,
        },
        amaraCookie,
      ),
      db,
    )
    expect(badCommRes.status).toBe(400)

    // 3. GET /api/studio/products hides partner SKU with allow_stylist_tagging = false from @amara
    const listRes = await handleStudioProductsGet(
      jsonRequest(
        'http://localhost:3000/api/studio/products?scope=partner',
        'GET',
        undefined,
        amaraCookie,
      ),
      db,
    )
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as {
      products: Array<{ slug: string; allow_stylist_tagging: boolean }>
    }
    expect(listJson.products.some((p) => p.slug === 'zuri-vault-trench-coat')).toBe(
      false,
    )
    expect(listJson.products.some((p) => p.slug === 'zuri-kiondo-silk-slip')).toBe(
      true,
    )

    // 4. @amara CANNOT tag zuri-vault-trench-coat (allow_stylist_tagging = false) -> 403 Forbidden
    const forbiddenTagRes = await handleStudioVideosPost(
      jsonRequest(
        'http://localhost:3000/api/studio/videos',
        'POST',
        {
          stream_uid: uploadUrlJson.uid,
          hls_url: uploadUrlJson.hlsUrl,
          caption: 'Trying forbidden partner SKU',
          tags: [
            { product_id: SEED_IDS.products.zuriVaultCoat, timestamp_sec: 1 },
          ],
        },
        amaraCookie,
      ),
      db,
    )
    expect(forbiddenTagRes.status).toBe(403)

    // 5. @amara CAN tag her own SKU + allow_stylist_tagging = true partner SKU
    const allowedTagRes = await handleStudioVideosPost(
      jsonRequest(
        'http://localhost:3000/api/studio/videos',
        'POST',
        {
          stream_uid: uploadUrlJson.uid,
          hls_url: uploadUrlJson.hlsUrl,
          caption: 'Styled Nairobi evening look',
          tags: [
            { product_id: createSkuJson.product.id, timestamp_sec: 1 },
            { product_id: SEED_IDS.products.zuriSilkSlip, timestamp_sec: 4 },
          ],
        },
        amaraCookie,
      ),
      db,
    )
    expect(allowedTagRes.status).toBe(201)

    // 6. Owner (@zuri_atelier) CAN tag their own zuri-vault-trench-coat even with allow_stylist_tagging = false
    setAuthOtp('254722345602', '998877')
    const zuriLogin = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '254722345602',
        code: '998877',
      }),
      db,
    )
    const zuriCookie = extractCookieValue(zuriLogin.headers.get('set-cookie'))
    const ownerTagRes = await handleStudioVideosPost(
      jsonRequest(
        'http://localhost:3000/api/studio/videos',
        'POST',
        {
          stream_uid: 'owner-stream-01',
          hls_url: uploadUrlJson.hlsUrl,
          caption: 'Direct from Zuri Atelier',
          tags: [
            { product_id: SEED_IDS.products.zuriVaultCoat, timestamp_sec: 2 },
          ],
        },
        zuriCookie,
      ),
      db,
    )
    expect(ownerTagRes.status).toBe(201)
  })
})

describe('Phase 3: Loomi Wallet — Pending Escrow vs Available Balance & Withdrawals', () => {
  it('separates KES and USD buckets, enforces withdrawal rules, FX conversion, idempotency, and concurrency lock', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    // Add cleared AVAILABLE KES (1200) and additional AVAILABLE USD (1000 cents) for @amara
    // Seed already gives @amara: KES PENDING = 540 + 780 = 1320; USD AVAILABLE = 420 cents
    await db.insert(ledger_entries).values([
      {
        order_id: SEED_IDS.orders.escrowOrder,
        recipient_id: SEED_IDS.creators.amara,
        entry_type: 'STYLIST_SPLIT',
        amount: 1200,
        currency: 'KES',
        status: 'AVAILABLE',
      },
      {
        order_id: SEED_IDS.orders.releasedDiasporaOrder,
        recipient_id: SEED_IDS.creators.amara,
        entry_type: 'STYLIST_SPLIT',
        amount: 1000,
        currency: 'USD',
        status: 'AVAILABLE',
      },
    ])

    // Sign in @amara (payout_method = 'mpesa', payout_destination = '254733345603')
    setAuthOtp('254733345603', '445566')
    const loginRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '0733345603',
        code: '445566',
      }),
      db,
    )
    const amaraCookie = extractCookieValue(loginRes.headers.get('set-cookie'))

    // Inspect separated KES vs USD balances
    const walletRes = await handleStudioWalletGet(
      jsonRequest(
        'http://localhost:3000/api/studio/wallet',
        'GET',
        undefined,
        amaraCookie,
      ),
      db,
    )
    expect(walletRes.status).toBe(200)
    const walletJson = (await walletRes.json()) as {
      balances: {
        KES: { pendingEscrow: number; availableBalance: number }
        USD: { pendingEscrow: number; availableBalance: number }
      }
    }
    expect(walletJson.balances.KES.pendingEscrow).toBe(1320)
    expect(walletJson.balances.KES.availableBalance).toBe(1200)
    expect(walletJson.balances.USD.pendingEscrow).toBe(0)
    expect(walletJson.balances.USD.availableBalance).toBe(1420)

    // Validation: KES < 500 rejected
    const belowMinKesRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 499, currency: 'KES', idempotencyKey: 'wd-kes-low' },
        amaraCookie,
      ),
      db,
    )
    expect(belowMinKesRes.status).toBe(400)

    // Validation: USD < 1000 cents rejected
    const belowMinUsdRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 900, currency: 'USD', idempotencyKey: 'wd-usd-low' },
        amaraCookie,
      ),
      db,
    )
    expect(belowMinUsdRes.status).toBe(400)

    // Validation: exceeding availableBalance rejected
    const overBalanceRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 2000, currency: 'KES', idempotencyKey: 'wd-kes-over' },
        amaraCookie,
      ),
      db,
    )
    expect(overBalanceRes.status).toBe(400)

    // Concurrency lock test: holding lock blocks concurrent KES withdrawal with 409
    expect(
      acquireWithdrawalLock(SEED_IDS.creators.amara, 'KES', 'external-holder'),
    ).toBe(true)
    const lockedRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 500, currency: 'KES', idempotencyKey: 'wd-kes-locked' },
        amaraCookie,
      ),
      db,
    )
    expect(lockedRes.status).toBe(409)
    expect(
      releaseWithdrawalLock(SEED_IDS.creators.amara, 'KES', 'external-holder'),
    ).toBe(true)

    // Valid USD withdrawal while payout_method is 'mpesa' converts USD -> KES via convertUsdCentsToKes
    const usdWithdrawRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 1200, currency: 'USD', idempotencyKey: 'wd-usd-1200' },
        amaraCookie,
      ),
      db,
    )
    expect(usdWithdrawRes.status).toBe(200)
    const usdWithdrawJson = (await usdWithdrawRes.json()) as {
      ok: boolean
      idempotentReplay: boolean
      payout: { dispatchedAmount: number; dispatchedCurrency: string }
      balances: {
        KES: { availableBalance: number }
        USD: { availableBalance: number; totalWithdrawn: number }
      }
    }
    expect(usdWithdrawJson.ok).toBe(true)
    expect(usdWithdrawJson.idempotentReplay).toBe(false)
    expect(usdWithdrawJson.payout.dispatchedCurrency).toBe('KES')
    expect(usdWithdrawJson.payout.dispatchedAmount).toBe(
      convertUsdCentsToKes(1200, DEFAULT_FX_KES_PER_USD),
    )
    expect(usdWithdrawJson.balances.USD.totalWithdrawn).toBe(1200)
    expect(usdWithdrawJson.balances.USD.availableBalance).toBe(220)
    expect(usdWithdrawJson.balances.KES.availableBalance).toBe(1200)

    // Idempotency replay returns cached result without double-debiting
    const replayWithdrawRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 1200, currency: 'USD', idempotencyKey: 'wd-usd-1200' },
        amaraCookie,
      ),
      db,
    )
    expect(replayWithdrawRes.status).toBe(200)
    const replayJson = (await replayWithdrawRes.json()) as {
      idempotentReplay: boolean
      balances: { USD: { availableBalance: number } }
    }
    expect(replayJson.idempotentReplay).toBe(true)
    expect(replayJson.balances.USD.availableBalance).toBe(220)

    // Reusing the same idempotencyKey with different amount or currency returns 409 Conflict
    const mismatchAmountRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 1300, currency: 'USD', idempotencyKey: 'wd-usd-1200' },
        amaraCookie,
      ),
      db,
    )
    expect(mismatchAmountRes.status).toBe(409)
    const mismatchAmountJson = (await mismatchAmountRes.json()) as {
      ok: boolean
      code?: string
    }
    expect(mismatchAmountJson.ok).toBe(false)
    expect(mismatchAmountJson.code).toBe('IDEMPOTENCY_CONFLICT')

    const mismatchCurrencyRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 1200, currency: 'KES', idempotencyKey: 'wd-usd-1200' },
        amaraCookie,
      ),
      db,
    )
    expect(mismatchCurrencyRes.status).toBe(409)
    const mismatchCurrencyJson = (await mismatchCurrencyRes.json()) as {
      ok: boolean
      code?: string
    }
    expect(mismatchCurrencyJson.ok).toBe(false)
    expect(mismatchCurrencyJson.code).toBe('IDEMPOTENCY_CONFLICT')

    // Confirm exactly 1 WITHDRAWAL row was persisted across replay + 409 conflict attempts
    const withdrawalRows = await db
      .select()
      .from(ledger_entries)
      .where(
        and(
          eq(ledger_entries.recipient_id, SEED_IDS.creators.amara),
          eq(ledger_entries.entry_type, 'WITHDRAWAL'),
        ),
      )
    expect(withdrawalRows).toHaveLength(1)
    expect(withdrawalRows[0].amount).toBe(1200)
    expect(withdrawalRows[0].currency).toBe('USD')

    // USDC creator cannot withdraw from KES bucket
    await db.insert(ledger_entries).values({
      order_id: SEED_IDS.orders.escrowOrder,
      recipient_id: SEED_IDS.creators.nairobiDrip,
      entry_type: 'STYLIST_SPLIT',
      amount: 1000,
      currency: 'KES',
      status: 'AVAILABLE',
    })
    setAuthOtp('254744345604', '778899')
    const dripLogin = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '254744345604',
        code: '778899',
      }),
      db,
    )
    const dripCookie = extractCookieValue(dripLogin.headers.get('set-cookie'))
    const usdcOnKesRes = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 500, currency: 'KES', idempotencyKey: 'wd-usdc-kes' },
        dripCookie,
      ),
      db,
    )
    expect(usdcOnKesRes.status).toBe(400)
  })

  it('rejects concurrent cross-currency withdrawals sharing an idempotencyKey and releases locks cleanly after 400 validation errors', async () => {
    const { db, close } = await createTestDb()
    cleanups.push(close)
    await seedDatabase(db)

    await db.insert(ledger_entries).values([
      {
        order_id: SEED_IDS.orders.escrowOrder,
        recipient_id: SEED_IDS.creators.amara,
        entry_type: 'STYLIST_SPLIT',
        amount: 1000,
        currency: 'KES',
        status: 'AVAILABLE',
      },
      {
        order_id: SEED_IDS.orders.releasedDiasporaOrder,
        recipient_id: SEED_IDS.creators.amara,
        entry_type: 'STYLIST_SPLIT',
        amount: 1000,
        currency: 'USD',
        status: 'AVAILABLE',
      },
    ])

    setAuthOtp('254733345603', '445566')
    const loginRes = await handleAuthOtpPost(
      jsonRequest('http://localhost:3000/api/auth/otp', 'POST', {
        action: 'verify',
        phone: '0733345603',
        code: '445566',
      }),
      db,
    )
    const amaraCookie = extractCookieValue(loginRes.headers.get('set-cookie'))

    // Concurrent cross-currency race sharing identical idempotencyKey
    const [resUsd, resKes] = await Promise.all([
      handleStudioWithdrawPost(
        jsonRequest(
          'http://localhost:3000/api/studio/withdraw',
          'POST',
          { amount: 1000, currency: 'USD', idempotencyKey: 'race-cross-curr-key' },
          amaraCookie,
        ),
        db,
      ),
      handleStudioWithdrawPost(
        jsonRequest(
          'http://localhost:3000/api/studio/withdraw',
          'POST',
          { amount: 500, currency: 'KES', idempotencyKey: 'race-cross-curr-key' },
          amaraCookie,
        ),
        db,
      ),
    ])

    const sortedStatuses = [resUsd.status, resKes.status].sort((a, b) => a - b)
    expect(sortedStatuses).toEqual([200, 409])

    const rejectedRes = resUsd.status === 409 ? resUsd : resKes
    const rejectedJson = (await rejectedRes.json()) as {
      ok: boolean
      code?: string
    }
    expect(rejectedJson.ok).toBe(false)
    expect(rejectedJson.code).toBe('IDEMPOTENCY_IN_FLIGHT')

    const withdrawalRowsAfterRace = await db
      .select()
      .from(ledger_entries)
      .where(
        and(
          eq(ledger_entries.recipient_id, SEED_IDS.creators.amara),
          eq(ledger_entries.entry_type, 'WITHDRAWAL'),
        ),
      )
    expect(withdrawalRowsAfterRace).toHaveLength(1)

    // Failed 400 validation inside transaction must release both locks and NOT poison the idempotencyKey
    const failedOverBalance = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 99999, currency: 'KES', idempotencyKey: 'wd-non-poisoned-key' },
        amaraCookie,
      ),
      db,
    )
    expect(failedOverBalance.status).toBe(400)

    const validRetrySameKey = await handleStudioWithdrawPost(
      jsonRequest(
        'http://localhost:3000/api/studio/withdraw',
        'POST',
        { amount: 500, currency: 'KES', idempotencyKey: 'wd-non-poisoned-key' },
        amaraCookie,
      ),
      db,
    )
    expect(validRetrySameKey.status).toBe(200)
  })
})
