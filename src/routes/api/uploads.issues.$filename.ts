import { createFileRoute } from '@tanstack/react-router'
import {
  StorageValidationError,
  isSafeIssueFilename,
  readIssuePhoto,
} from '@/server/providers/storage'

export async function handleIssuePhotoServeGet(
  filename: string,
): Promise<Response> {
  if (!isSafeIssueFilename(filename)) {
    return Response.json(
      {
        ok: false,
        error: 'Invalid filename',
        code: 'INVALID_FILENAME',
      },
      { status: 400 },
    )
  }

  try {
    const photo = await readIssuePhoto(filename)
    if (!photo) {
      return Response.json(
        {
          ok: false,
          error: 'Image not found',
          code: 'NOT_FOUND',
        },
        { status: 404 },
      )
    }

    return new Response(photo.bytes.slice().buffer, {
      status: 200,
      headers: {
        'Content-Type': photo.contentType,
        'Content-Length': String(photo.bytes.byteLength),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (err) {
    if (err instanceof StorageValidationError) {
      return Response.json(
        {
          ok: false,
          error: err.message,
          code: err.code,
        },
        { status: err.status },
      )
    }

    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : 'Failed to serve issue photo',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/uploads/issues/$filename')({
  server: {
    handlers: {
      GET: async ({ params }) => handleIssuePhotoServeGet(params.filename),
    },
  },
})
