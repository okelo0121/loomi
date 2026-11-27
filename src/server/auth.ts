import '@tanstack/react-start/server-only'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import { creators, type Creator, type Currency } from '@/db/schema'
import {
  normalizeE164Phone,
  normalizeKenyanMsisdn,
} from '@/lib/business-rules'
import { getEnv } from '@/lib/env'

export const SESSION_COOKIE_NAME = 'loomi_session'
export const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60 // 7 days
export const GOOGLE_OAUTH_STATE_COOKIE_NAME = 'loomi_google_oauth_state'
export const GOOGLE_OAUTH_STATE_MAX_AGE_SEC = 10 * 60 // 10 minutes

export const ALLOWED_AUTH_REDIRECTS = new Set([
  '/studio',
  '/studio/upload',
  '/studio/settings',
])

export interface GoogleOAuthStatePayload {
  nonce: string
  handle?: string
  redirect?: string
  exp: number
}

export interface SessionPayload {
  creatorId: string
  handle: string
  exp: number
}

export interface AuthenticatedCreatorSession {
  creator: Creator
  session: SessionPayload
  isHandleClaimed: boolean
}

export class UnauthorizedError extends Error {
  readonly status = 401

  constructor(message = 'Authentication required') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

export function isTemporaryHandle(handle: string): boolean {
  return handle.startsWith('pending_')
}

export function normalizeCreatorLoginPhone(rawPhone: string): string {
  const trimmed = rawPhone.trim()
  if (!trimmed) {
    throw new Error('Phone number is required')
  }

  try {
    return normalizeKenyanMsisdn(trimmed)
  } catch {
    return normalizeE164Phone(trimmed)
  }
}

function signDigest(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url')
}

export function signSessionToken(
  payload: { creatorId: string; handle: string },
  nowMs: number = Date.now(),
): string {
  const env = getEnv()
  const fullPayload: SessionPayload = {
    creatorId: payload.creatorId,
    handle: payload.handle,
    exp: nowMs + SESSION_MAX_AGE_SEC * 1000,
  }
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString(
    'base64url',
  )
  const signature = signDigest(encodedPayload, env.SESSION_SECRET)
  return `${encodedPayload}.${signature}`
}

export function verifySessionToken(
  token: string,
  nowMs: number = Date.now(),
): SessionPayload | null {
  const trimmed = token.trim()
  if (!trimmed) return null

  const parts = trimmed.split('.')
  if (parts.length !== 2) return null

  const [encodedPayload, providedSig] = parts
  if (!encodedPayload || !providedSig) return null

  const env = getEnv()
  const expectedSig = signDigest(encodedPayload, env.SESSION_SECRET)

  const providedBuf = Buffer.from(providedSig, 'utf8')
  const expectedBuf = Buffer.from(expectedSig, 'utf8')
  if (providedBuf.length !== expectedBuf.length) {
    return null
  }
  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    return null
  }

  try {
    const raw = Buffer.from(encodedPayload, 'base64url').toString('utf8')
    const parsed = JSON.parse(raw) as Partial<SessionPayload>
    if (
      typeof parsed.creatorId !== 'string' ||
      typeof parsed.handle !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (nowMs >= parsed.exp) {
      return null
    }
    return {
      creatorId: parsed.creatorId,
      handle: parsed.handle,
      exp: parsed.exp,
    }
  } catch {
    return null
  }
}

export function buildSessionCookie(payload: {
  creatorId: string
  handle: string
}): string {
  const env = getEnv()
  const token = signSessionToken(payload)
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ]
  if (
    env.NODE_ENV === 'production' &&
    env.PUBLIC_BASE_URL.startsWith('https://')
  ) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`
}

export function parseCookieHeader(
  cookieHeader: string | null,
  name: string,
): string | null {
  if (!cookieHeader) return null
  const pairs = cookieHeader.split(';')
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=')
    if (eqIndex === -1) continue
    const key = pair.slice(0, eqIndex).trim()
    if (key === name) {
      const val = pair.slice(eqIndex + 1).trim()
      try {
        return decodeURIComponent(val)
      } catch {
        return null
      }
    }
  }
  return null
}

export function parseSessionFromRequest(
  request: Request,
  nowMs: number = Date.now(),
): SessionPayload | null {
  const cookieHeader = request.headers.get('cookie')
  const rawToken = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME)
  if (!rawToken) return null
  return verifySessionToken(rawToken, nowMs)
}

// --- In-memory TTL OTP store (injectable clock; Phase 4 can unify with redis.ts) ---

interface OtpRecord {
  code: string
  expiresAt: number
}

const otpStore = new Map<string, OtpRecord>()

export function setAuthOtp(
  phone: string,
  code: string,
  ttlSec: number = 300,
  nowMs: number = Date.now(),
): void {
  otpStore.set(phone, {
    code: code.trim(),
    expiresAt: nowMs + ttlSec * 1000,
  })
}

export function verifyAuthOtp(
  phone: string,
  code: string,
  nowMs: number = Date.now(),
): boolean {
  const record = otpStore.get(phone)
  if (!record) return false

  if (nowMs >= record.expiresAt) {
    otpStore.delete(phone)
    return false
  }

  const provided = Buffer.from(code.trim(), 'utf8')
  const expected = Buffer.from(record.code, 'utf8')
  if (provided.length !== expected.length) {
    return false
  }

  if (!timingSafeEqual(provided, expected)) {
    return false
  }

  // Single-use deletion upon successful verification
  otpStore.delete(phone)
  return true
}

export function clearAuthOtps(): void {
  otpStore.clear()
}

// --- In-memory withdrawal lock & idempotency store ---

interface LockRecord {
  token: string
  expiresAt: number
}

interface IdempotencyRecord<T = unknown> {
  value: T
  expiresAt: number
}

const withdrawalLocks = new Map<string, LockRecord>()
const withdrawalIdempotencyStore = new Map<string, IdempotencyRecord>()

function buildWithdrawLockKey(creatorId: string, currency: Currency): string {
  return `loomi:withdraw:${creatorId}:${currency}`
}

function buildWithdrawIdempotencyLockKey(
  creatorId: string,
  idempotencyKey: string,
): string {
  return `loomi:withdraw:idemp:${creatorId}:${idempotencyKey}`
}

function acquireNamedWithdrawalLock(
  key: string,
  token: string,
  ttlSec: number = 30,
  nowMs: number = Date.now(),
): boolean {
  const existing = withdrawalLocks.get(key)
  if (existing && nowMs < existing.expiresAt) {
    return false
  }

  withdrawalLocks.set(key, {
    token,
    expiresAt: nowMs + ttlSec * 1000,
  })
  return true
}

function releaseNamedWithdrawalLock(key: string, token: string): boolean {
  const existing = withdrawalLocks.get(key)
  if (!existing || existing.token !== token) {
    return false
  }
  withdrawalLocks.delete(key)
  return true
}

export function acquireWithdrawalLock(
  creatorId: string,
  currency: Currency,
  token: string,
  ttlSec: number = 30,
  nowMs: number = Date.now(),
): boolean {
  return acquireNamedWithdrawalLock(
    buildWithdrawLockKey(creatorId, currency),
    token,
    ttlSec,
    nowMs,
  )
}

export function releaseWithdrawalLock(
  creatorId: string,
  currency: Currency,
  token: string,
): boolean {
  return releaseNamedWithdrawalLock(
    buildWithdrawLockKey(creatorId, currency),
    token,
  )
}

export function acquireWithdrawalIdempotencyLock(
  creatorId: string,
  idempotencyKey: string,
  token: string,
  ttlSec: number = 30,
  nowMs: number = Date.now(),
): boolean {
  return acquireNamedWithdrawalLock(
    buildWithdrawIdempotencyLockKey(creatorId, idempotencyKey),
    token,
    ttlSec,
    nowMs,
  )
}

export function releaseWithdrawalIdempotencyLock(
  creatorId: string,
  idempotencyKey: string,
  token: string,
): boolean {
  return releaseNamedWithdrawalLock(
    buildWithdrawIdempotencyLockKey(creatorId, idempotencyKey),
    token,
  )
}

export function getWithdrawalIdempotency<T>(
  key: string,
  nowMs: number = Date.now(),
): T | null {
  const record = withdrawalIdempotencyStore.get(key)
  if (!record) return null
  if (nowMs >= record.expiresAt) {
    withdrawalIdempotencyStore.delete(key)
    return null
  }
  return record.value as T
}

export function setWithdrawalIdempotency<T>(
  key: string,
  value: T,
  ttlSec: number = 900,
  nowMs: number = Date.now(),
): void {
  withdrawalIdempotencyStore.set(key, {
    value,
    expiresAt: nowMs + ttlSec * 1000,
  })
}

export function clearWithdrawalStores(): void {
  withdrawalLocks.clear()
  withdrawalIdempotencyStore.clear()
}

// --- Google OAuth Helpers ---

export function sanitizeAuthHandle(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const clean = raw.trim().replace(/^@+/, '').toLowerCase()
  if (!clean || !/^[a-z0-9_]{1,30}$/.test(clean)) return undefined
  return clean
}

export function sanitizeAuthRedirect(raw?: string | null): string | undefined {
  if (!raw) return undefined
  const clean = raw.trim()
  return ALLOWED_AUTH_REDIRECTS.has(clean) ? clean : undefined
}

export function createGoogleOAuthState(
  options?: { handle?: string | null; redirect?: string | null },
  nowMs: number = Date.now(),
): { state: string; nonce: string; cookie: string } {
  const env = getEnv()
  const nonce = randomBytes(16).toString('base64url')
  const payload: GoogleOAuthStatePayload = {
    nonce,
    ...(sanitizeAuthHandle(options?.handle)
      ? { handle: sanitizeAuthHandle(options?.handle) }
      : {}),
    ...(sanitizeAuthRedirect(options?.redirect)
      ? { redirect: sanitizeAuthRedirect(options?.redirect) }
      : {}),
    exp: nowMs + GOOGLE_OAUTH_STATE_MAX_AGE_SEC * 1000,
  }
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  )
  const signature = signDigest(encodedPayload, env.SESSION_SECRET)
  const state = `${encodedPayload}.${signature}`

  const cookieParts = [
    `${GOOGLE_OAUTH_STATE_COOKIE_NAME}=${nonce}`,
    'HttpOnly',
    'Path=/api/auth/google',
    'SameSite=Lax',
    `Max-Age=${GOOGLE_OAUTH_STATE_MAX_AGE_SEC}`,
  ]
  if (
    env.NODE_ENV === 'production' &&
    env.PUBLIC_BASE_URL.startsWith('https://')
  ) {
    cookieParts.push('Secure')
  }

  return {
    state,
    nonce,
    cookie: cookieParts.join('; '),
  }
}

export function buildClearGoogleOAuthStateCookie(): string {
  return `${GOOGLE_OAUTH_STATE_COOKIE_NAME}=; HttpOnly; Path=/api/auth/google; SameSite=Lax; Max-Age=0`
}

export function verifyGoogleOAuthState(
  stateToken: string | null,
  request: Request,
  nowMs: number = Date.now(),
): GoogleOAuthStatePayload | null {
  if (!stateToken) return null
  const trimmed = stateToken.trim()
  const parts = trimmed.split('.')
  if (parts.length !== 2) return null

  const [encodedPayload, providedSig] = parts
  if (!encodedPayload || !providedSig) return null

  const env = getEnv()
  const expectedSig = signDigest(encodedPayload, env.SESSION_SECRET)
  const providedBuf = Buffer.from(providedSig, 'utf8')
  const expectedBuf = Buffer.from(expectedSig, 'utf8')
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null
  }

  let parsed: Partial<GoogleOAuthStatePayload>
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<GoogleOAuthStatePayload>
  } catch {
    return null
  }

  if (
    typeof parsed.nonce !== 'string' ||
    typeof parsed.exp !== 'number' ||
    nowMs >= parsed.exp
  ) {
    return null
  }

  const cookieNonce = parseCookieHeader(
    request.headers.get('cookie'),
    GOOGLE_OAUTH_STATE_COOKIE_NAME,
  )
  if (!cookieNonce) return null

  const cookieBuf = Buffer.from(cookieNonce, 'utf8')
  const stateNonceBuf = Buffer.from(parsed.nonce, 'utf8')
  if (
    cookieBuf.length !== stateNonceBuf.length ||
    !timingSafeEqual(cookieBuf, stateNonceBuf)
  ) {
    return null
  }

  return {
    nonce: parsed.nonce,
    handle: sanitizeAuthHandle(parsed.handle),
    redirect: sanitizeAuthRedirect(parsed.redirect),
    exp: parsed.exp,
  }
}

export function buildGoogleAuthUrl(state?: string): string {
  const env = getEnv()
  if (!env.GOOGLE_CLIENT_ID) {
    throw new Error('GOOGLE_CLIENT_ID is not configured')
  }

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'online',
    prompt: 'select_account',
  })

  if (state) {
    params.set('state', state)
  }

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

export async function exchangeGoogleCodeForEmail(
  code: string,
): Promise<{ email: string; name?: string; picture?: string }> {
  const env = getEnv()
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error('Google OAuth credentials are not configured')
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code',
    }).toString(),
  })

  if (!tokenRes.ok) {
    const errText = await tokenRes.text()
    throw new Error(`Google token exchange failed (${tokenRes.status}): ${errText}`)
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string }
  if (!tokenJson.access_token) {
    throw new Error('Google token response did not include access_token')
  }

  const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  })

  if (!userRes.ok) {
    const errText = await userRes.text()
    throw new Error(`Google userinfo request failed (${userRes.status}): ${errText}`)
  }

  const userJson = (await userRes.json()) as {
    email?: string
    verified_email?: boolean
    name?: string
    picture?: string
  }

  if (!userJson.email) {
    throw new Error('Google userinfo response did not include email')
  }

  if (userJson.verified_email === false) {
    throw new Error('Google account email is not verified')
  }

  return {
    email: userJson.email.trim().toLowerCase(),
    name: userJson.name?.trim(),
    picture:
      typeof userJson.picture === 'string' &&
      userJson.picture.startsWith('https://')
        ? userJson.picture
        : undefined,
  }
}

// --- Creator lookup / provisioning ---

function generateTempHandle(): string {
  return `pending_${randomBytes(6).toString('hex')}`
}

export async function findOrCreateCreatorByPhone(
  database: LoomiDb,
  rawPhone: string,
): Promise<{ creator: Creator; isHandleClaimed: boolean }> {
  const normalizedPhone = normalizeCreatorLoginPhone(rawPhone)

  const [existing] = await database
    .select()
    .from(creators)
    .where(eq(creators.phone, normalizedPhone))
    .limit(1)

  if (existing) {
    return {
      creator: existing,
      isHandleClaimed: !isTemporaryHandle(existing.handle),
    }
  }

  const defaultMpesaDest = /^254[17]\d{8}$/.test(normalizedPhone)
    ? normalizedPhone
    : null

  const [created] = await database
    .insert(creators)
    .values({
      handle: generateTempHandle(),
      phone: normalizedPhone,
      role: 'brand',
      payout_method: 'mpesa',
      payout_destination: defaultMpesaDest,
    })
    .returning()

  return {
    creator: created,
    isHandleClaimed: false,
  }
}

export async function findOrCreateCreatorByEmail(
  database: LoomiDb,
  rawEmail: string,
  options?: { avatarUrl?: string | null },
): Promise<{ creator: Creator; isHandleClaimed: boolean }> {
  const email = rawEmail.trim().toLowerCase()
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('A valid email address is required')
  }

  const [existing] = await database
    .select()
    .from(creators)
    .where(eq(creators.email, email))
    .limit(1)

  if (existing) {
    if (!existing.avatar_url && options?.avatarUrl) {
      const [updated] = await database
        .update(creators)
        .set({ avatar_url: options.avatarUrl })
        .where(eq(creators.id, existing.id))
        .returning()
      if (updated) {
        return {
          creator: updated,
          isHandleClaimed: !isTemporaryHandle(updated.handle),
        }
      }
    }
    return {
      creator: existing,
      isHandleClaimed: !isTemporaryHandle(existing.handle),
    }
  }

  const [created] = await database
    .insert(creators)
    .values({
      handle: generateTempHandle(),
      email,
      role: 'brand',
      payout_method: 'mpesa',
      avatar_url: options?.avatarUrl ?? null,
    })
    .returning()

  return {
    creator: created,
    isHandleClaimed: false,
  }
}

export async function getCreatorSession(
  request: Request,
  database: LoomiDb = db,
): Promise<AuthenticatedCreatorSession | null> {
  const session = parseSessionFromRequest(request)
  if (!session) return null

  const [creator] = await database
    .select()
    .from(creators)
    .where(eq(creators.id, session.creatorId))
    .limit(1)

  if (!creator) {
    return null
  }

  return {
    creator,
    session,
    isHandleClaimed: !isTemporaryHandle(creator.handle),
  }
}

export async function requireCreatorSession(
  request: Request,
  database: LoomiDb = db,
): Promise<AuthenticatedCreatorSession> {
  const resolved = await getCreatorSession(request, database)
  if (!resolved) {
    throw new UnauthorizedError('Creator session required')
  }
  return resolved
}
