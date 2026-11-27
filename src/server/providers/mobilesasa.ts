import '@tanstack/react-start/server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv } from '@/lib/env'
import { sendSms as sendAfricasTalkingSms } from './africas-talking'
import { appendSmsOutbox, type SmsOutboxEntry } from './sms-outbox'

export const MOBILESASA_SEND_ENDPOINT =
  'https://api.mobilesasa.com/v1/send/message'

export type MobileSasaDeliveryStatus = 'Delivered' | 'Failed' | 'Undelivered'

export interface MobileSasaMessageRecord {
  messageId: string
  phone: string
  senderId: string
  message: string
  responseCode: string
  queuedAt: string
  deliveryStatus?: MobileSasaDeliveryStatus
  deliveredAt?: string
  failureReason?: string
}

export interface SendSmsInput {
  to: string
  message: string
}

export interface SendSmsResult {
  ok: true
  mode: 'mobilesasa' | 'africas_talking' | 'mock'
  to: string
  message: string
  senderId: string
  messageId?: string
  responseCode?: string
  outboxEntry?: SmsOutboxEntry
  providerResponse?: unknown
}

export class MobileSasaError extends Error {
  readonly status: number
  readonly responseCode: string
  readonly providerResponse?: unknown

  constructor(
    status: number,
    responseCode: string,
    message: string,
    providerResponse?: unknown,
  ) {
    super(message)
    this.name = 'MobileSasaError'
    this.status = status
    this.responseCode = responseCode
    this.providerResponse = providerResponse
  }
}

const MAX_MESSAGE_RECORDS = 500
const messageRecords = new Map<string, MobileSasaMessageRecord>()

function recordSentMessage(record: MobileSasaMessageRecord): void {
  messageRecords.set(record.messageId, record)
  if (messageRecords.size > MAX_MESSAGE_RECORDS) {
    const oldestKey = messageRecords.keys().next().value
    if (oldestKey) {
      messageRecords.delete(oldestKey)
    }
  }
}

export function getMobileSasaMessageRecord(
  messageId: string,
): MobileSasaMessageRecord | null {
  const rec = messageRecords.get(messageId.trim())
  return rec ? { ...rec } : null
}

export function recordMobileSasaDeliveryReport(input: {
  messageId: string
  status: MobileSasaDeliveryStatus
  phone?: string
  deliveredAt?: string
  failureReason?: string
}): { matched: boolean; record: MobileSasaMessageRecord } {
  const id = input.messageId.trim()
  const existing = messageRecords.get(id)
  const timestamp = input.deliveredAt ?? new Date().toISOString()

  if (existing) {
    const updated: MobileSasaMessageRecord = {
      ...existing,
      deliveryStatus: input.status,
      deliveredAt: timestamp,
      ...(input.failureReason ? { failureReason: input.failureReason } : {}),
    }
    messageRecords.set(id, updated)
    return { matched: true, record: { ...updated } }
  }

  const created: MobileSasaMessageRecord = {
    messageId: id,
    phone: input.phone?.trim() ?? '',
    senderId: getEnv().MOBILESASA_SENDER_ID,
    message: '',
    responseCode: '0200',
    queuedAt: timestamp,
    deliveryStatus: input.status,
    deliveredAt: timestamp,
    ...(input.failureReason ? { failureReason: input.failureReason } : {}),
  }
  recordSentMessage(created)
  return { matched: false, record: { ...created } }
}

export function clearMobileSasaRecords(): void {
  messageRecords.clear()
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function signMobileSasaWebhookPayload(
  rawBody: string,
  secretOverride?: string,
): string {
  loadLocalEnvFiles()
  const secret = secretOverride ?? getEnv().MOBILESASA_WEBHOOK_SECRET ?? ''
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
}

export function verifyMobileSasaWebhook(
  request: Request,
  rawBody: string,
): boolean {
  loadLocalEnvFiles()
  const secret = getEnv().MOBILESASA_WEBHOOK_SECRET
  if (!secret) {
    return false
  }

  const secretHeader = request.headers.get('x-mobilesasa-secret')?.trim()
  const signatureHeader = request.headers.get('x-mobilesasa-signature')?.trim()

  if (!secretHeader && !signatureHeader) {
    return false
  }

  if (secretHeader && !safeEqual(secretHeader, secret)) {
    return false
  }

  if (signatureHeader) {
    const cleanedSig = signatureHeader.replace(/^sha256=/i, '').trim()
    const expectedHmacHex = signMobileSasaWebhookPayload(rawBody, secret)
    const expectedHmacBase64 = createHmac('sha256', secret)
      .update(rawBody, 'utf8')
      .digest('base64')

    const matchesHmac =
      safeEqual(cleanedSig.toLowerCase(), expectedHmacHex.toLowerCase()) ||
      safeEqual(cleanedSig, expectedHmacBase64)
    const matchesDirectSecret = safeEqual(cleanedSig, secret)

    if (!matchesHmac && !matchesDirectSecret) {
      return false
    }
  }

  return true
}

function extractResponseCode(
  parsed: Record<string, unknown> | null,
  httpStatus: number,
): string {
  const raw =
    parsed?.responseCode ?? parsed?.response_code ?? parsed?.code ?? undefined
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim()
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw).padStart(4, '0')
  }
  return httpStatus >= 200 && httpStatus < 300 ? '0200' : String(httpStatus)
}

function extractMessageId(
  parsed: Record<string, unknown> | null,
): string | undefined {
  const raw =
    parsed?.messageId ??
    parsed?.message_id ??
    parsed?.id ??
    (parsed?.data && typeof parsed.data === 'object'
      ? (parsed.data as Record<string, unknown>).messageId
      : undefined)
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim()
  }
  return undefined
}

export async function sendSms(input: SendSmsInput): Promise<SendSmsResult> {
  const to = input.to.trim()
  const message = input.message.trim()
  if (!to) {
    throw new Error('SMS recipient "to" is required')
  }
  if (!message) {
    throw new Error('SMS "message" is required')
  }

  loadLocalEnvFiles()
  const env = getEnv()

  if (env.providers.mobilesasa && env.MOBILESASA_TOKEN) {
    const senderID = env.MOBILESASA_SENDER_ID
    const response = await fetch(MOBILESASA_SEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.MOBILESASA_TOKEN}`,
      },
      body: JSON.stringify({
        senderID,
        phone: to,
        message,
      }),
    })

    const rawText = await response.text()
    let parsed: Record<string, unknown> | null = null
    try {
      const json = JSON.parse(rawText)
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>
      }
    } catch {
      parsed = null
    }

    const responseCode = extractResponseCode(parsed, response.status)
    const providerMessage =
      typeof parsed?.message === 'string' && parsed.message.trim().length > 0
        ? parsed.message.trim()
        : rawText || `HTTP ${response.status}`

    if (responseCode === '0402') {
      throw new MobileSasaError(
        402,
        '0402',
        `MobileSasa low SMS balance (0402): ${providerMessage}`,
        parsed ?? rawText,
      )
    }

    if (responseCode === '0409') {
      throw new MobileSasaError(
        409,
        '0409',
        `MobileSasa duplicate SMS blocked (0409): ${providerMessage}`,
        parsed ?? rawText,
      )
    }

    if (responseCode === '0422') {
      throw new MobileSasaError(
        422,
        '0422',
        `MobileSasa invalid recipient phone (0422): ${providerMessage}`,
        parsed ?? rawText,
      )
    }

    if (!response.ok || (responseCode !== '0200' && parsed?.status === false)) {
      throw new MobileSasaError(
        response.ok ? 502 : response.status,
        responseCode,
        `MobileSasa SMS failed (${responseCode}): ${providerMessage}`,
        parsed ?? rawText,
      )
    }

    const messageId = extractMessageId(parsed)
    if (messageId) {
      recordSentMessage({
        messageId,
        phone: to,
        senderId: senderID,
        message,
        responseCode,
        queuedAt: new Date().toISOString(),
      })
    }

    return {
      ok: true,
      mode: 'mobilesasa',
      to,
      message,
      senderId: senderID,
      messageId,
      responseCode,
      providerResponse: parsed ?? rawText,
    }
  }

  if (env.providers.africasTalking && env.AT_USERNAME && env.AT_API_KEY) {
    return sendAfricasTalkingSms({ to, message })
  }

  const outboxEntry = appendSmsOutbox({
    to,
    message,
    senderId: env.MOBILESASA_SENDER_ID || env.AT_SENDER_ID,
    mode: 'mock',
  })

  return {
    ok: true,
    mode: 'mock',
    to,
    message,
    senderId: env.MOBILESASA_SENDER_ID || env.AT_SENDER_ID,
    outboxEntry,
  }
}

export async function sendOtpSms(
  phone: string,
  code: string,
): Promise<SendSmsResult> {
  const cleanCode = code.trim()
  if (!cleanCode) {
    throw new Error('OTP code is required')
  }

  return sendSms({
    to: phone,
    message: `Your Loomi verification code is ${cleanCode}. It expires in 5 minutes.`,
  })
}
