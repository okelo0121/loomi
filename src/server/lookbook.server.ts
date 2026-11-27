import '@tanstack/react-start/server-only'
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import { ensureDatabaseSchema } from '@/db/bootstrap'
import {
  creators,
  products,
  video_tags,
  videos,
  type Creator,
} from '@/db/schema'
import { seedDatabase } from '@/db/seed'
import {
  formatBrandName,
  normalizeHandle,
  type BuyPageData,
  type LookbookCreator,
  type LookbookPageData,
  type LookbookTaggedProduct,
  type LookbookVideoItem,
} from '@/lib/lookbook-helpers'

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let runtimeSeedPromise: Promise<void> | null = null

export async function ensureSeededRuntimeDb(): Promise<void> {
  if (!runtimeSeedPromise) {
    runtimeSeedPromise = (async () => {
      try {
        const [row] = await db.select({ total: count() }).from(creators)
        if (!row || Number(row.total) === 0) {
          await seedDatabase(db)
        }
      } catch {
        // Fresh database without schema yet (e.g. local PGlite): bootstrap schema then seed.
        await ensureDatabaseSchema(db)
        const [row] = await db.select({ total: count() }).from(creators)
        if (!row || Number(row.total) === 0) {
          await seedDatabase(db)
        }
      }
    })().catch((err) => {
      runtimeSeedPromise = null
      throw err
    })
  }
  return runtimeSeedPromise
}

function toLookbookCreator(row: Creator): LookbookCreator {
  return {
    id: row.id,
    handle: row.handle,
    displayName: formatBrandName(row.handle),
    role: row.role,
    pickup_locker_id: row.pickup_locker_id ?? null,
    fit_note: row.fit_note ?? null,
    avatar_url: row.avatar_url ?? null,
  }
}

export async function queryLookbookByHandle(
  database: LoomiDb,
  rawHandle: string,
): Promise<LookbookPageData | null> {
  const handle = normalizeHandle(rawHandle)
  if (!handle || handle.startsWith('pending_')) {
    return null
  }

  const [creatorRow] = await database
    .select()
    .from(creators)
    .where(eq(creators.handle, handle))
    .limit(1)

  if (!creatorRow) {
    return null
  }

  const videoRows = await database
    .select()
    .from(videos)
    .where(eq(videos.creator_id, creatorRow.id))
    .orderBy(asc(videos.created_at), asc(videos.id))

  const tagsByVideoId = new Map<string, LookbookTaggedProduct[]>()

  if (videoRows.length > 0) {
    const videoIds = videoRows.map((v) => v.id)
    const tagRows = await database
      .select({
        videoId: video_tags.video_id,
        timestampSec: video_tags.timestamp_sec,
        product: products,
        brandHandle: creators.handle,
      })
      .from(video_tags)
      .innerJoin(products, eq(video_tags.product_id, products.id))
      .innerJoin(creators, eq(products.brand_id, creators.id))
      .where(inArray(video_tags.video_id, videoIds))
      .orderBy(asc(video_tags.timestamp_sec), asc(products.title))

    for (const row of tagRows) {
      const list = tagsByVideoId.get(row.videoId) ?? []
      list.push({
        id: row.product.id,
        slug: row.product.slug,
        title: row.product.title,
        price_kes: row.product.price_kes,
        price_usd: row.product.price_usd,
        sizes_json: Array.isArray(row.product.sizes_json)
          ? [...row.product.sizes_json]
          : ['S', 'M', 'L'],
        stock_count: row.product.stock_count,
        allow_stylist_tagging: row.product.allow_stylist_tagging,
        stylist_commission_pct: row.product.stylist_commission_pct,
        image_url: row.product.image_url ?? null,
        brand_id: row.product.brand_id,
        brandHandle: row.brandHandle,
        brandName: formatBrandName(row.brandHandle),
        timestamp_sec: row.timestampSec,
      })
      tagsByVideoId.set(row.videoId, list)
    }
  }

  const serializedVideos: LookbookVideoItem[] = videoRows.map((video) => ({
    id: video.id,
    creator_id: video.creator_id,
    stream_uid: video.stream_uid,
    hls_url: video.hls_url,
    caption: video.caption,
    created_at:
      video.created_at instanceof Date
        ? video.created_at.toISOString()
        : String(video.created_at),
    tags: tagsByVideoId.get(video.id) ?? [],
  }))

  return {
    creator: toLookbookCreator(creatorRow),
    videos: serializedVideos,
  }
}

export async function queryProductBySlug(
  database: LoomiDb,
  slug: string,
  opts?: { videoId?: string; stylistHandle?: string },
): Promise<BuyPageData | null> {
  const cleanSlug = slug.trim()
  if (!cleanSlug) {
    return null
  }

  const [row] = await database
    .select({
      product: products,
      brand: creators,
    })
    .from(products)
    .innerJoin(creators, eq(products.brand_id, creators.id))
    .where(eq(products.slug, cleanSlug))
    .limit(1)

  if (!row) {
    return null
  }

  let resolvedStylist: LookbookCreator | null = null
  let resolvedVideoId: string | null = null

  const cleanVideoId = opts?.videoId?.trim()
  if (cleanVideoId && UUID_REGEX.test(cleanVideoId)) {
    const [videoRow] = await database
      .select({
        videoId: videos.id,
        creator: creators,
      })
      .from(videos)
      .innerJoin(creators, eq(videos.creator_id, creators.id))
      .innerJoin(video_tags, eq(video_tags.video_id, videos.id))
      .where(
        and(
          eq(videos.id, cleanVideoId),
          eq(video_tags.product_id, row.product.id),
        ),
      )
      .limit(1)

    if (videoRow) {
      resolvedVideoId = videoRow.videoId
      if (
        row.product.allow_stylist_tagging &&
        videoRow.creator.id !== row.brand.id
      ) {
        resolvedStylist = toLookbookCreator(videoRow.creator)
      }
    }
  }

  if (!resolvedStylist && opts?.stylistHandle && row.product.allow_stylist_tagging) {
    const cleanStylistHandle = normalizeHandle(opts.stylistHandle)
    if (cleanStylistHandle) {
      const [stylistRow] = await database
        .select()
        .from(creators)
        .where(eq(creators.handle, cleanStylistHandle))
        .limit(1)

      if (stylistRow && stylistRow.id !== row.brand.id) {
        resolvedStylist = toLookbookCreator(stylistRow)
      }
    }
  }

  const serializedProduct: LookbookTaggedProduct = {
    id: row.product.id,
    slug: row.product.slug,
    title: row.product.title,
    price_kes: row.product.price_kes,
    price_usd: row.product.price_usd,
    sizes_json: Array.isArray(row.product.sizes_json)
      ? [...row.product.sizes_json]
      : ['S', 'M', 'L'],
    stock_count: row.product.stock_count,
    allow_stylist_tagging: row.product.allow_stylist_tagging,
    stylist_commission_pct: row.product.stylist_commission_pct,
    image_url: row.product.image_url ?? null,
    brand_id: row.product.brand_id,
    brandHandle: row.brand.handle,
    brandName: formatBrandName(row.brand.handle),
    timestamp_sec: 0,
  }

  return {
    product: serializedProduct,
    brand: toLookbookCreator(row.brand),
    stylist: resolvedStylist,
    videoId: resolvedVideoId,
  }
}
