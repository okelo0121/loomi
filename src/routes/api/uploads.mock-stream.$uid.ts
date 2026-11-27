import { createFileRoute } from '@tanstack/react-router'
import {
  getMockStreamUpload,
  MOCK_STREAM_HLS_URL,
  recordMockStreamUpload,
} from '@/server/providers/cloudflare-stream'

async function handleMockUpload(
  request: Request,
  uid: string,
): Promise<Response> {
  const cleanUid = uid.trim()
  if (!cleanUid) {
    return Response.json(
      { ok: false, error: 'Stream UID is required' },
      { status: 400 },
    )
  }

  const contentType =
    request.headers.get('content-type') || 'application/octet-stream'

  let sizeBytes = 0
  try {
    const buffer = await request.arrayBuffer()
    sizeBytes = buffer.byteLength
  } catch {
    sizeBytes = 0
  }

  const record = recordMockStreamUpload({
    uid: cleanUid,
    sizeBytes,
    contentType,
  })

  return Response.json({
    ok: true,
    uid: record.uid,
    hlsUrl: record.hlsUrl,
    mp4Url: record.mp4Url,
    sizeBytes: record.sizeBytes,
  })
}

function handleMockStreamGet(uid: string): Response {
  const cleanUid = uid.trim()
  if (!cleanUid) {
    return Response.json(
      { ok: false, error: 'Stream UID is required' },
      { status: 400 },
    )
  }

  const record = getMockStreamUpload(cleanUid)
  return Response.json({
    ok: true,
    uid: cleanUid,
    uploaded: Boolean(record),
    hlsUrl: record?.hlsUrl ?? MOCK_STREAM_HLS_URL,
    mp4Url: record?.mp4Url ?? MOCK_STREAM_HLS_URL,
    metadata: record,
  })
}

export const Route = createFileRoute('/api/uploads/mock-stream/$uid')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => handleMockUpload(request, params.uid),
      POST: async ({ request, params }) => handleMockUpload(request, params.uid),
      GET: async ({ params }) => handleMockStreamGet(params.uid),
    },
  },
})
