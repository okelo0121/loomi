import '@tanstack/react-start/server-only'
import { randomUUID } from 'node:crypto'
import { getEnv } from '@/lib/env'

export const MOCK_STREAM_HLS_URL =
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'

export interface DirectUploadUrlResult {
  uid: string
  uploadURL: string
  hlsUrl: string
  mode: 'cloudflare' | 'mock'
}

export interface MockStreamRecord {
  uid: string
  hlsUrl: string
  mp4Url: string
  sizeBytes: number
  contentType: string
  uploadedAt: string
}

const MAX_MOCK_STREAMS = 100
const mockStreamRecords = new Map<string, MockStreamRecord>()

export function recordMockStreamUpload(input: {
  uid: string
  sizeBytes: number
  contentType: string
}): MockStreamRecord {
  const record: MockStreamRecord = {
    uid: input.uid,
    hlsUrl: MOCK_STREAM_HLS_URL,
    mp4Url: MOCK_STREAM_HLS_URL,
    sizeBytes: input.sizeBytes,
    contentType: input.contentType,
    uploadedAt: new Date().toISOString(),
  }

  mockStreamRecords.set(input.uid, record)
  if (mockStreamRecords.size > MAX_MOCK_STREAMS) {
    const oldestKey = mockStreamRecords.keys().next().value
    if (oldestKey) {
      mockStreamRecords.delete(oldestKey)
    }
  }

  return record
}

export function getMockStreamUpload(uid: string): MockStreamRecord | null {
  return mockStreamRecords.get(uid) ?? null
}

export async function createDirectUploadUrl(options?: {
  maxDurationSeconds?: number
  creatorId?: string
}): Promise<DirectUploadUrlResult> {
  const env = getEnv()

  if (
    env.providers.cloudflareStream &&
    env.CLOUDFLARE_ACCOUNT_ID &&
    env.CLOUDFLARE_STREAM_TOKEN
  ) {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/stream/direct_upload`
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.CLOUDFLARE_STREAM_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        maxDurationSeconds: options?.maxDurationSeconds ?? 180,
        meta: options?.creatorId
          ? { creatorId: options.creatorId }
          : undefined,
      }),
    })

    const data = (await response.json()) as {
      success?: boolean
      result?: { uid?: string; uploadURL?: string }
      errors?: Array<{ message?: string }>
    }

    if (
      !response.ok ||
      !data.success ||
      !data.result?.uid ||
      !data.result?.uploadURL
    ) {
      const errorMsg =
        data.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
        `HTTP ${response.status}`
      throw new Error(`Cloudflare Stream direct upload failed: ${errorMsg}`)
    }

    const uid = data.result.uid
    return {
      uid,
      uploadURL: data.result.uploadURL,
      hlsUrl: `https://videodelivery.net/${uid}/manifest/video.m3u8`,
      mode: 'cloudflare',
    }
  }

  const uid = `mock-${randomUUID()}`
  return {
    uid,
    uploadURL: `/api/uploads/mock-stream/${uid}`,
    hlsUrl: MOCK_STREAM_HLS_URL,
    mode: 'mock',
  }
}
