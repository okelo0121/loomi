import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { db } from '@/db'
import type { BuyPageData, LookbookPageData } from '@/lib/lookbook-helpers'
import {
  ensureSeededRuntimeDb,
  queryLookbookByHandle,
  queryProductBySlug,
} from './lookbook.server'

export const getLookbookByHandleFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      handle: z.string().min(1),
    }),
  )
  .handler(async ({ data }): Promise<LookbookPageData> => {
    await ensureSeededRuntimeDb()
    const result = await queryLookbookByHandle(db, data.handle)
    if (!result) {
      throw notFound()
    }
    return result
  })

export const getProductBuyDataFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      slug: z.string().min(1),
      stylist: z.string().optional(),
      video: z.string().optional(),
    }),
  )
  .handler(async ({ data }): Promise<BuyPageData> => {
    await ensureSeededRuntimeDb()
    const result = await queryProductBySlug(db, data.slug, {
      stylistHandle: data.stylist,
      videoId: data.video,
    })
    if (!result) {
      throw notFound()
    }
    return result
  })
