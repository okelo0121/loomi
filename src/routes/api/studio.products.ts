import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import {
  createProduct,
  listTaggableProducts,
  toHttpErrorResponse,
} from '@/server/studio.server'

const CreateProductSchema = z.object({
  title: z.string().min(2, 'Product title is required'),
  slug: z.string().optional(),
  price_kes: z.number().int().nonnegative(),
  price_usd: z.number().int().nonnegative().nullable().optional(),
  sizes_json: z.array(z.string().min(1)).optional(),
  stock_count: z.number().int().nonnegative().optional(),
  allow_stylist_tagging: z.boolean().optional(),
  stylist_commission_pct: z.number().int().min(0).max(30).optional(),
  image_url: z.string().nullable().optional(),
})

export async function handleStudioProductsGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)
    const url = new URL(request.url)
    const q = url.searchParams.get('q') ?? undefined
    const rawScope = url.searchParams.get('scope') ?? 'all'
    const scope =
      rawScope === 'own' || rawScope === 'partner' ? rawScope : 'all'

    const products = await listTaggableProducts(database, auth.creator.id, {
      q,
      scope,
    })

    return Response.json({
      ok: true,
      products,
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export async function handleStudioProductsPost(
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

    const parsed = CreateProductSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid product payload',
        },
        { status: 400 },
      )
    }

    const product = await createProduct(database, auth.creator.id, parsed.data)

    return Response.json(
      {
        ok: true,
        product,
      },
      { status: 201 },
    )
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/products')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioProductsGet(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handleStudioProductsPost(request, db)
      },
    },
  },
})
