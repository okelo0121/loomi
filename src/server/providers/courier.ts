import '@tanstack/react-start/server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getEnv } from '@/lib/env'

function constantTimeCompareStrings(a: string, b: string): boolean {
  if (!a || !b) return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

export function signCourierWebhookPayload(
  rawBody: string,
  secret: string = getEnv().COURIER_WEBHOOK_SECRET,
): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
}

export function verifyCourierWebhook(
  request: Request,
  rawBody: string,
): boolean {
  const secret = getEnv().COURIER_WEBHOOK_SECRET
  if (!secret || secret.length === 0) {
    return false
  }

  const signatureHeader = request.headers.get('x-courier-signature')
  if (signatureHeader !== null) {
    const cleaned = signatureHeader
      .trim()
      .replace(/^sha256=/i, '')
      .toLowerCase()
    if (!/^[a-f0-9]{64}$/.test(cleaned)) {
      return false
    }
    const expectedHex = signCourierWebhookPayload(rawBody, secret).toLowerCase()
    return constantTimeCompareStrings(cleaned, expectedHex)
  }

  const secretHeader = request.headers.get('x-courier-secret')
  if (secretHeader !== null) {
    return constantTimeCompareStrings(secretHeader.trim(), secret)
  }

  const authHeader = request.headers.get('authorization')
  if (authHeader !== null) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (!match?.[1]) {
      return false
    }
    return constantTimeCompareStrings(match[1].trim(), secret)
  }

  return false
}
