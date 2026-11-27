import '@tanstack/react-start/server-only'
import { randomUUID } from 'node:crypto'

export interface SmsOutboxEntry {
  id: string
  to: string
  message: string
  senderId: string
  sentAt: string
  mode: 'mock' | 'mobilesasa' | 'africas_talking'
  messageId?: string
}

const MAX_OUTBOX_ENTRIES = 200
const outboxEntries: SmsOutboxEntry[] = []

export function appendSmsOutbox(input: {
  to: string
  message: string
  senderId: string
  mode?: 'mock' | 'mobilesasa' | 'africas_talking'
  messageId?: string
  sentAt?: string
}): SmsOutboxEntry {
  const entry: SmsOutboxEntry = {
    id: randomUUID(),
    to: input.to,
    message: input.message,
    senderId: input.senderId,
    sentAt: input.sentAt ?? new Date().toISOString(),
    mode: input.mode ?? 'mock',
    ...(input.messageId ? { messageId: input.messageId } : {}),
  }

  outboxEntries.push(entry)
  if (outboxEntries.length > MAX_OUTBOX_ENTRIES) {
    outboxEntries.splice(0, outboxEntries.length - MAX_OUTBOX_ENTRIES)
  }

  return entry
}

export function getSmsOutbox(filter?: { to?: string }): SmsOutboxEntry[] {
  const toFilter = filter?.to?.trim()
  const items = toFilter
    ? outboxEntries.filter((entry) => entry.to === toFilter)
    : outboxEntries

  return items.map((entry) => ({ ...entry }))
}

export function clearSmsOutbox(): void {
  outboxEntries.length = 0
}
