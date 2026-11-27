import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  createVideoWithTags,
  toHttpErrorResponse,
} from '@/server/studio.server'

const CreateVideoSchema = z.object({
  stream_uid: z.string().min(1, 'stream_uid is required'),
  hls_url: z.string().min(1, 'hls_url is required'),
  caption: z.string().optional(),
  tags: z
    .array(
      z.object({
        product_id: z.string().min(1, 'product_id is required'),
        timestamp_sec: z.number().int().nonnegative().optional(),
      }),
    )
    .default([]),
})

export async function handleStudioVideosPost(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json(
        { ok: false, error: 'Invalid JSON request body' },
        { status: 400 },
      )
    }

    const parsed = CreateVideoSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid video payload',
        },
        { status: 400 },
      )
    }

    const result = await createVideoWithTags(
      database,
      auth.creator.id,
      parsed.data,
    )

    return Response.json(
      {
        ok: true,
        ...result,
      },
      { status: 201 },
    )
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/videos')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioVideosPost(request, db)
      },
    },
  },
})
