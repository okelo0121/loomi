import '@tanstack/react-start/server-only'
import { getEnv } from '@/lib/env'
import { appendSmsOutbox, type SmsOutboxEntry } from './sms-outbox'

export interface SendSmsInput {
  to: string
  message: string
}

export interface SendSmsResult {
  ok: true
  mode: 'africas_talking' | 'mock'
  to: string
  message: string
  senderId: string
  outboxEntry?: SmsOutboxEntry
  providerResponse?: unknown
}

const AFRICAS_TALKING_ENDPOINT =
  'https://api.africastalking.com/version1/messaging'

export async function sendSms(input: SendSmsInput): Promise<SendSmsResult> {
  const to = input.to.trim()
  const message = input.message.trim()
  if (!to) {
    throw new Error('SMS recipient "to" is required')
  }
  if (!message) {
    throw new Error('SMS "message" is required')
  }

  const env = getEnv()

  if (env.providers.africasTalking && env.AT_USERNAME && env.AT_API_KEY) {
    const body = new URLSearchParams({
      username: env.AT_USERNAME,
      to,
      message,
    })
    if (env.AT_SENDER_ID) {
      body.set('from', env.AT_SENDER_ID)
    }

    const response = await fetch(AFRICAS_TALKING_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        apiKey: env.AT_API_KEY,
      },
      body: body.toString(),
    })

    const rawText = await response.text()
    let parsed: unknown = rawText
    try {
      parsed = JSON.parse(rawText)
    } catch {
      // Keep rawText if response is not JSON
    }

    if (!response.ok) {
      throw new Error(
        `Africa's Talking SMS request failed (${response.status}): ${typeof parsed === 'string' ? parsed : JSON.stringify(parsed)}`,
      )
    }

    return {
      ok: true,
      mode: 'africas_talking',
      to,
      message,
      senderId: env.AT_SENDER_ID,
      providerResponse: parsed,
    }
  }

  const outboxEntry = appendSmsOutbox({
    to,
    message,
    senderId: env.AT_SENDER_ID,
    mode: 'mock',
  })

  return {
    ok: true,
    mode: 'mock',
    to,
    message,
    senderId: env.AT_SENDER_ID,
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
