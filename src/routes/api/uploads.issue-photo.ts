import { createFileRoute } from '@tanstack/react-router'
import {
  MAX_ISSUE_IMAGE_BYTES,
  StorageValidationError,
  uploadIssuePhoto,
} from '@/server/providers/storage'

export async function handleIssuePhotoUploadPost(
  request: Request,
): Promise<Response> {
  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return Response.json(
      {
        ok: false,
        error: 'Expected multipart/form-data upload',
        code: 'INVALID_FORM_DATA',
      },
      { status: 400 },
    )
  }

  const entry = formData.get('file') ?? formData.get('photo')
  if (
    !entry ||
    typeof entry === 'string' ||
    typeof (entry as Blob).arrayBuffer !== 'function'
  ) {
    return Response.json(
      {
        ok: false,
        error: 'Image file is required in form field "file"',
        code: 'FILE_REQUIRED',
      },
      { status: 400 },
    )
  }

  const file = entry as Blob & { name?: string }

  if (file.size === 0) {
    return Response.json(
      {
        ok: false,
        error: 'Uploaded image file is empty',
        code: 'EMPTY_FILE',
      },
      { status: 400 },
    )
  }

  if (file.size > MAX_ISSUE_IMAGE_BYTES) {
    return Response.json(
      {
        ok: false,
        error: 'Issue photo must be 5 MB or smaller',
        code: 'FILE_TOO_LARGE',
      },
      { status: 400 },
    )
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const result = await uploadIssuePhoto({
      bytes,
      contentType: file.type,
      originalName: file.name,
    })

    return Response.json(
      {
        ok: true,
        url: result.serveUrl,
        objectUrl: result.url,
        key: result.key,
        filename: result.filename,
        contentType: result.contentType,
        sizeBytes: result.sizeBytes,
        mode: result.mode,
      },
      { status: 201 },
    )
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
          err instanceof Error ? err.message : 'Failed to upload issue photo',
      },
      { status: 500 },
    )
  }
}

export const Route = createFileRoute('/api/uploads/issue-photo')({
  server: {
    handlers: {
      POST: async ({ request }) => handleIssuePhotoUploadPost(request),
    },
  },
})
