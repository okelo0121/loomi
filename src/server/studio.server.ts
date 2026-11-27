import '@tanstack/react-start/server-only'
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, ilike, inArray, ne, or } from 'drizzle-orm'
import { db, type LoomiDb } from '@/db'
import {
  CREATOR_ROLES,
  creators,
  ledger_entries,
  orders,
  PAYOUT_METHODS,
  products,
  store_connections,
  video_tags,
  videos,
  type Creator,
  type CreatorRole,
  type Currency,
  type LedgerEntry,
  type PayoutMethod,
  type Product,
  type StorePlatform,
  type Video,
  type VideoTag,
} from '@/db/schema'
import {
  computeWalletBalances,
  deriveDefaultUsdCents,
  MAX_STYLIST_COMMISSION_PCT,
  MIN_STYLIST_COMMISSION_PCT,
  validatePayoutDestination,
  validateWithdrawalRequest,
  type CreatorWalletBalances,
  type ValidatedWithdrawalResult,
} from '@/lib/business-rules'
import { getEnv } from '@/lib/env'
import { formatBrandName, normalizeHandle } from '@/lib/lookbook-helpers'
import {
  acquireWithdrawalIdempotencyLock,
  acquireWithdrawalLock,
  getWithdrawalIdempotency,
  isTemporaryHandle,
  releaseWithdrawalIdempotencyLock,
  releaseWithdrawalLock,
  setWithdrawalIdempotency,
  UnauthorizedError,
} from './auth'
import {
  initiateCreatorPayout,
  type CreatorPayoutResult,
} from './providers/payouts'

export const RESERVED_HANDLES = new Set([
  'studio',
  'track',
  't',
  'buy',
  'api',
  'admin',
  'loomi',
  'settings',
  'upload',
])

const HANDLE_REGEX = /^[a-z0-9_]{3,30}$/
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class StudioHttpError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'StudioHttpError'
    this.status = status
    this.code = code
  }
}

export function toHttpErrorResponse(err: unknown): Response {
  if (err instanceof UnauthorizedError) {
    return Response.json(
      { ok: false, error: err.message },
      { status: err.status },
    )
  }
  if (err instanceof StudioHttpError) {
    return Response.json(
      { ok: false, error: err.message, code: err.code },
      { status: err.status },
    )
  }
  if (err instanceof Error) {
    return Response.json({ ok: false, error: err.message }, { status: 500 })
  }
  return Response.json(
    { ok: false, error: 'Internal server error' },
    { status: 500 },
  )
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const e = err as { code?: unknown; cause?: { code?: unknown } }
  return e.code === '23505' || e.cause?.code === '23505'
}

export function validateClaimableHandle(rawHandle: string): string {
  const normalized = normalizeHandle(rawHandle)
  if (!normalized) {
    throw new StudioHttpError(400, 'Handle is required')
  }
  if (normalized.startsWith('pending_')) {
    throw new StudioHttpError(
      400,
      'Handle cannot start with "pending_"',
      'INVALID_HANDLE',
    )
  }
  if (RESERVED_HANDLES.has(normalized)) {
    throw new StudioHttpError(
      400,
      `Handle "@${normalized}" is reserved`,
      'RESERVED_HANDLE',
    )
  }
  if (!HANDLE_REGEX.test(normalized)) {
    throw new StudioHttpError(
      400,
      'Handle must be 3-30 lowercase letters, numbers, or underscores',
      'INVALID_HANDLE',
    )
  }
  return normalized
}

export function slugifyProductTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export async function getCreatorProfile(
  database: LoomiDb,
  creatorId: string,
): Promise<{ creator: Creator; isHandleClaimed: boolean }> {
  const [creator] = await database
    .select()
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1)

  if (!creator) {
    throw new StudioHttpError(404, 'Creator not found')
  }

  return {
    creator,
    isHandleClaimed: !isTemporaryHandle(creator.handle),
  }
}

export interface UpdateCreatorProfileInput {
  handle?: string
  role?: CreatorRole
  payout_method?: PayoutMethod
  payout_destination?: string | null
  paystack_subaccount_code?: string | null
  paystack_settlement_bank?: string | null
  paystack_account_number?: string | null
  paystack_business_name?: string | null
  pickup_locker_id?: string | null
  fit_note?: string | null
}

export async function updateCreatorProfile(
  database: LoomiDb,
  creatorId: string,
  input: UpdateCreatorProfileInput,
): Promise<{ creator: Creator; isHandleClaimed: boolean }> {
  const [existing] = await database
    .select()
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1)

  if (!existing) {
    throw new StudioHttpError(404, 'Creator not found')
  }

  let nextHandle = existing.handle
  if (input.handle !== undefined) {
    nextHandle = validateClaimableHandle(input.handle)
    const [duplicate] = await database
      .select({ id: creators.id })
      .from(creators)
      .where(and(eq(creators.handle, nextHandle), ne(creators.id, creatorId)))
      .limit(1)

    if (duplicate) {
      throw new StudioHttpError(
        409,
        `Handle "@${nextHandle}" is already claimed`,
        'HANDLE_TAKEN',
      )
    }
  }

  let nextRole = existing.role
  if (input.role !== undefined) {
    if (!CREATOR_ROLES.includes(input.role)) {
      throw new StudioHttpError(400, `Invalid creator role: ${String(input.role)}`)
    }
    nextRole = input.role
  }

  let nextPayoutMethod = existing.payout_method
  if (input.payout_method !== undefined) {
    if (!PAYOUT_METHODS.includes(input.payout_method)) {
      throw new StudioHttpError(
        400,
        `Invalid payout method: ${String(input.payout_method)}`,
      )
    }
    nextPayoutMethod = input.payout_method
  }

  let nextPayoutDestination = existing.payout_destination
  if (input.payout_destination !== undefined) {
    const trimmed =
      input.payout_destination === null ? '' : input.payout_destination.trim()
    if (trimmed.length === 0) {
      nextPayoutDestination = null
    } else {
      try {
        nextPayoutDestination = validatePayoutDestination(
          nextPayoutMethod,
          trimmed,
        )
      } catch (err) {
        throw new StudioHttpError(
          400,
          err instanceof Error ? err.message : 'Invalid payout destination',
          'INVALID_PAYOUT_DESTINATION',
        )
      }
    }
  } else if (
    input.payout_method !== undefined &&
    input.payout_method !== existing.payout_method &&
    existing.payout_destination
  ) {
    try {
      nextPayoutDestination = validatePayoutDestination(
        nextPayoutMethod,
        existing.payout_destination,
      )
    } catch (err) {
      throw new StudioHttpError(
        400,
        err instanceof Error
          ? err.message
          : 'Existing payout destination is invalid for the selected payout method',
        'INVALID_PAYOUT_DESTINATION',
      )
    }
  }

  const nextPickupLocker =
    input.pickup_locker_id !== undefined
      ? input.pickup_locker_id?.trim() || null
      : existing.pickup_locker_id

  const nextPaystackSubaccountCode =
    input.paystack_subaccount_code !== undefined
      ? input.paystack_subaccount_code?.trim() || null
      : existing.paystack_subaccount_code

  const nextPaystackSettlementBank =
    input.paystack_settlement_bank !== undefined
      ? input.paystack_settlement_bank?.trim() || null
      : existing.paystack_settlement_bank

  const nextPaystackAccountNumber =
    input.paystack_account_number !== undefined
      ? input.paystack_account_number?.trim() || null
      : existing.paystack_account_number

  const nextPaystackBusinessName =
    input.paystack_business_name !== undefined
      ? input.paystack_business_name?.trim() || null
      : existing.paystack_business_name

  const nextFitNote =
    input.fit_note !== undefined
      ? input.fit_note?.trim() || null
      : existing.fit_note

  try {
    const [updated] = await database
      .update(creators)
      .set({
        handle: nextHandle,
        role: nextRole,
        payout_method: nextPayoutMethod,
        payout_destination: nextPayoutDestination,
        paystack_subaccount_code: nextPaystackSubaccountCode,
        paystack_settlement_bank: nextPaystackSettlementBank,
        paystack_account_number: nextPaystackAccountNumber,
        paystack_business_name: nextPaystackBusinessName,
        pickup_locker_id: nextPickupLocker,
        fit_note: nextFitNote,
      })
      .where(eq(creators.id, creatorId))
      .returning()

    return {
      creator: updated,
      isHandleClaimed: !isTemporaryHandle(updated.handle),
    }
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new StudioHttpError(
        409,
        `Handle "@${nextHandle}" is already claimed`,
        'HANDLE_TAKEN',
      )
    }
    throw err
  }
}

export interface StudioProductItem extends Product {
  brandHandle: string
  brandName: string
  isOwn: boolean
  storePlatform: StorePlatform | null
}

export async function listTaggableProducts(
  database: LoomiDb,
  creatorId: string,
  opts?: { q?: string; scope?: 'all' | 'own' | 'partner' },
): Promise<StudioProductItem[]> {
  const scope = opts?.scope ?? 'all'
  const queryText = opts?.q?.trim()

  const scopeCondition =
    scope === 'own'
      ? eq(products.brand_id, creatorId)
      : scope === 'partner'
        ? and(
            ne(products.brand_id, creatorId),
            eq(products.allow_stylist_tagging, true),
          )
        : or(
            eq(products.brand_id, creatorId),
            eq(products.allow_stylist_tagging, true),
          )

  const searchCondition = queryText
    ? or(
        ilike(products.title, `%${queryText}%`),
        ilike(products.slug, `%${queryText}%`),
        ilike(creators.handle, `%${queryText}%`),
      )
    : undefined

  const whereClause = searchCondition
    ? and(scopeCondition, searchCondition)
    : scopeCondition

  const rows = await database
    .select({
      product: products,
      brandHandle: creators.handle,
      storePlatform: store_connections.platform,
    })
    .from(products)
    .innerJoin(creators, eq(products.brand_id, creators.id))
    .leftJoin(
      store_connections,
      eq(products.store_connection_id, store_connections.id),
    )
    .where(whereClause)
    .orderBy(desc(products.created_at), asc(products.title))

  return rows.map((row) => ({
    ...row.product,
    brandHandle: row.brandHandle,
    brandName: formatBrandName(row.brandHandle),
    isOwn: row.product.brand_id === creatorId,
    storePlatform: row.storePlatform ?? null,
  }))
}

export interface CreateStudioProductInput {
  title: string
  slug?: string
  price_kes: number
  price_usd?: number | null
  sizes_json?: string[]
  stock_count?: number
  allow_stylist_tagging?: boolean
  stylist_commission_pct?: number
  image_url?: string | null
}

export async function createProduct(
  database: LoomiDb,
  creatorId: string,
  input: CreateStudioProductInput,
): Promise<StudioProductItem> {
  const title = input.title.trim()
  if (title.length < 2) {
    throw new StudioHttpError(400, 'Product title must be at least 2 characters')
  }

  if (!Number.isInteger(input.price_kes) || input.price_kes < 0) {
    throw new StudioHttpError(
      400,
      'price_kes must be a non-negative integer in whole KES',
    )
  }

  const env = getEnv()
  let priceUsd: number
  if (input.price_usd === undefined || input.price_usd === null) {
    priceUsd = deriveDefaultUsdCents(input.price_kes, env.LOOMI_FX_KES_PER_USD)
  } else {
    if (!Number.isInteger(input.price_usd) || input.price_usd < 0) {
      throw new StudioHttpError(
        400,
        'price_usd must be a non-negative integer in USD cents',
      )
    }
    priceUsd = input.price_usd
  }

  const commissionPct = input.stylist_commission_pct ?? 10
  if (
    !Number.isInteger(commissionPct) ||
    commissionPct < MIN_STYLIST_COMMISSION_PCT ||
    commissionPct > MAX_STYLIST_COMMISSION_PCT
  ) {
    throw new StudioHttpError(
      400,
      `stylist_commission_pct must be an integer between ${MIN_STYLIST_COMMISSION_PCT} and ${MAX_STYLIST_COMMISSION_PCT}`,
    )
  }

  const stockCount = input.stock_count ?? 1
  if (!Number.isInteger(stockCount) || stockCount < 0) {
    throw new StudioHttpError(
      400,
      'stock_count must be a non-negative integer',
    )
  }

  const rawSizes =
    input.sizes_json && input.sizes_json.length > 0
      ? input.sizes_json.map((s) => s.trim()).filter(Boolean)
      : ['S', 'M', 'L']
  if (rawSizes.length === 0) {
    throw new StudioHttpError(400, 'sizes_json must include at least one size')
  }

  const rawSlug = input.slug?.trim()
    ? input.slug.trim().toLowerCase()
    : slugifyProductTitle(title)
  if (!rawSlug || !SLUG_REGEX.test(rawSlug)) {
    throw new StudioHttpError(
      400,
      'Product slug must contain lowercase letters, numbers, and hyphens only',
    )
  }

  const [brand] = await database
    .select({ id: creators.id, handle: creators.handle })
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1)

  if (!brand) {
    throw new StudioHttpError(404, 'Creator not found')
  }

  const [existingSlug] = await database
    .select({ id: products.id })
    .from(products)
    .where(eq(products.slug, rawSlug))
    .limit(1)

  if (existingSlug) {
    throw new StudioHttpError(
      409,
      `Product slug "${rawSlug}" already exists`,
      'SLUG_TAKEN',
    )
  }

  try {
    const [created] = await database
      .insert(products)
      .values({
        brand_id: creatorId,
        slug: rawSlug,
        title,
        price_kes: input.price_kes,
        price_usd: priceUsd,
        sizes_json: rawSizes,
        stock_count: stockCount,
        allow_stylist_tagging: input.allow_stylist_tagging ?? true,
        stylist_commission_pct: commissionPct,
        image_url: input.image_url?.trim() || null,
      })
      .returning()

    return {
      ...created,
      brandHandle: brand.handle,
      brandName: formatBrandName(brand.handle),
      isOwn: true,
      storePlatform: null,
    }
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new StudioHttpError(
        409,
        `Product slug "${rawSlug}" already exists`,
        'SLUG_TAKEN',
      )
    }
    throw err
  }
}

export interface CreateVideoWithTagsInput {
  stream_uid: string
  hls_url: string
  caption?: string
  tags: Array<{
    product_id: string
    timestamp_sec?: number
  }>
}

export async function createVideoWithTags(
  database: LoomiDb,
  creatorId: string,
  input: CreateVideoWithTagsInput,
): Promise<{ video: Video; tags: VideoTag[] }> {
  const streamUid = input.stream_uid.trim()
  const hlsUrl = input.hls_url.trim()
  if (!streamUid) {
    throw new StudioHttpError(400, 'stream_uid is required')
  }
  if (!hlsUrl) {
    throw new StudioHttpError(400, 'hls_url is required')
  }

  const normalizedTags = input.tags.map((tag) => {
    const productId = tag.product_id.trim()
    if (!UUID_REGEX.test(productId)) {
      throw new StudioHttpError(400, `Invalid product_id: ${tag.product_id}`)
    }
    const timestampSec = tag.timestamp_sec ?? 0
    if (!Number.isInteger(timestampSec) || timestampSec < 0) {
      throw new StudioHttpError(
        400,
        'timestamp_sec must be a non-negative integer',
      )
    }
    return {
      product_id: productId,
      timestamp_sec: timestampSec,
    }
  })

  if (normalizedTags.length > 0) {
    const uniqueProductIds = Array.from(
      new Set(normalizedTags.map((t) => t.product_id)),
    )
    const foundProducts = await database
      .select()
      .from(products)
      .where(inArray(products.id, uniqueProductIds))

    const byId = new Map(foundProducts.map((p) => [p.id, p]))
    for (const productId of uniqueProductIds) {
      const prod = byId.get(productId)
      if (!prod) {
        throw new StudioHttpError(404, `Product not found: ${productId}`)
      }
      if (prod.brand_id !== creatorId && !prod.allow_stylist_tagging) {
        throw new StudioHttpError(
          403,
          `Partner SKU "${prod.title}" has disabled stylist tagging`,
          'STYLING_TAG_FORBIDDEN',
        )
      }
    }
  }

  return database.transaction(async (tx) => {
    const [video] = await tx
      .insert(videos)
      .values({
        creator_id: creatorId,
        stream_uid: streamUid,
        hls_url: hlsUrl,
        caption: (input.caption ?? '').trim(),
      })
      .returning()

    let insertedTags: VideoTag[] = []
    if (normalizedTags.length > 0) {
      insertedTags = await tx
        .insert(video_tags)
        .values(
          normalizedTags.map((tag) => ({
            video_id: video.id,
            product_id: tag.product_id,
            timestamp_sec: tag.timestamp_sec,
          })),
        )
        .returning()
    }

    return {
      video,
      tags: insertedTags,
    }
  })
}

export interface WalletLedgerItem extends LedgerEntry {
  orderRefCode: string | null
  orderStatus: string | null
  externalOrderId: string | null
  externalStorePlatform: StorePlatform | null
}

export interface CreatorWalletResponse {
  creator: Creator
  balances: CreatorWalletBalances
  entries: WalletLedgerItem[]
}

export async function getCreatorWallet(
  database: LoomiDb,
  creatorId: string,
): Promise<CreatorWalletResponse> {
  const [creator] = await database
    .select()
    .from(creators)
    .where(eq(creators.id, creatorId))
    .limit(1)

  if (!creator) {
    throw new StudioHttpError(404, 'Creator not found')
  }

  const rows = await database
    .select({
      entry: ledger_entries,
      orderRefCode: orders.ref_code,
      orderStatus: orders.status,
      externalOrderId: orders.external_order_id,
      externalStorePlatform: store_connections.platform,
    })
    .from(ledger_entries)
    .leftJoin(orders, eq(ledger_entries.order_id, orders.id))
    .leftJoin(products, eq(orders.product_id, products.id))
    .leftJoin(
      store_connections,
      eq(products.store_connection_id, store_connections.id),
    )
    .where(eq(ledger_entries.recipient_id, creatorId))
    .orderBy(desc(ledger_entries.created_at), desc(ledger_entries.id))

  const entries: WalletLedgerItem[] = rows.map((row) => ({
    ...row.entry,
    orderRefCode: row.orderRefCode ?? null,
    orderStatus: row.orderStatus ?? null,
    externalOrderId: row.externalOrderId ?? null,
    externalStorePlatform: row.externalStorePlatform ?? null,
  }))

  const balances = computeWalletBalances(entries, creatorId)

  return {
    creator,
    balances,
    entries,
  }
}

export interface WithdrawFromWalletInput {
  amount: number
  currency: Currency
  idempotencyKey: string
}

export interface WithdrawFromWalletResult {
  withdrawal: LedgerEntry
  validation: ValidatedWithdrawalResult
  payout: CreatorPayoutResult
  balances: CreatorWalletBalances
  idempotentReplay: boolean
}

interface StoredWithdrawalIdempotency {
  amount: number
  currency: Currency
  result: WithdrawFromWalletResult
}

function resolveIdempotencyReplay(
  record: StoredWithdrawalIdempotency,
  amount: number,
  currency: Currency,
): WithdrawFromWalletResult {
  if (record.amount !== amount || record.currency !== currency) {
    throw new StudioHttpError(
      409,
      'Idempotency key already used with different withdrawal parameters.',
      'IDEMPOTENCY_CONFLICT',
    )
  }
  return {
    ...record.result,
    idempotentReplay: true,
  }
}

export async function withdrawFromWallet(
  database: LoomiDb,
  creatorId: string,
  input: WithdrawFromWalletInput,
): Promise<WithdrawFromWalletResult> {
  const idempotencyKey = input.idempotencyKey.trim()
  if (!idempotencyKey) {
    throw new StudioHttpError(400, 'idempotencyKey is required')
  }

  if (input.currency !== 'KES' && input.currency !== 'USD') {
    throw new StudioHttpError(400, `Invalid currency: ${String(input.currency)}`)
  }

  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new StudioHttpError(
      400,
      'Withdrawal amount must be a positive integer',
    )
  }

  const scopedIdempotencyKey = `${creatorId}:${idempotencyKey}`
  const existingReplay =
    getWithdrawalIdempotency<StoredWithdrawalIdempotency>(scopedIdempotencyKey)
  if (existingReplay) {
    return resolveIdempotencyReplay(existingReplay, input.amount, input.currency)
  }

  const idempLockToken = randomUUID()
  const acquiredIdemp = acquireWithdrawalIdempotencyLock(
    creatorId,
    idempotencyKey,
    idempLockToken,
  )
  if (!acquiredIdemp) {
    throw new StudioHttpError(
      409,
      'A withdrawal with this idempotency key is already in progress.',
      'IDEMPOTENCY_IN_FLIGHT',
    )
  }

  try {
    const replayInsideIdempLock =
      getWithdrawalIdempotency<StoredWithdrawalIdempotency>(scopedIdempotencyKey)
    if (replayInsideIdempLock) {
      return resolveIdempotencyReplay(
        replayInsideIdempLock,
        input.amount,
        input.currency,
      )
    }

    const currencyLockToken = randomUUID()
    const acquiredCurrency = acquireWithdrawalLock(
      creatorId,
      input.currency,
      currencyLockToken,
    )
    if (!acquiredCurrency) {
      throw new StudioHttpError(
        409,
        `A ${input.currency} withdrawal is already in progress. Please wait a moment and try again.`,
        'WITHDRAWAL_LOCKED',
      )
    }

    try {
      const txResult = await database.transaction(async (tx) => {
        const [creator] = await tx
          .select()
          .from(creators)
          .where(eq(creators.id, creatorId))
          .limit(1)

        if (!creator) {
          throw new StudioHttpError(404, 'Creator not found')
        }

        const existingEntries = await tx
          .select()
          .from(ledger_entries)
          .where(eq(ledger_entries.recipient_id, creatorId))

        const currentBalances = computeWalletBalances(existingEntries, creatorId)
        const availableBalance = currentBalances[input.currency].availableBalance

        let validated: ValidatedWithdrawalResult
        try {
          validated = validateWithdrawalRequest({
            amount: input.amount,
            currency: input.currency,
            availableBalance,
            payoutMethod: creator.payout_method,
            payoutDestination: creator.payout_destination ?? '',
          })
        } catch (err) {
          throw new StudioHttpError(
            400,
            err instanceof Error ? err.message : 'Invalid withdrawal request',
            'INVALID_WITHDRAWAL',
          )
        }

        const [withdrawal] = await tx
          .insert(ledger_entries)
          .values({
            order_id: null,
            recipient_id: creatorId,
            entry_type: 'WITHDRAWAL',
            amount: validated.amount,
            currency: input.currency,
            status: 'PAID_OUT',
          })
          .returning()

        const payout = await initiateCreatorPayout({
          amount: validated.netAmount,
          currency: input.currency,
          payoutMethod: creator.payout_method,
          destination: validated.normalizedDestination,
          reference: `Loomi payout @${creator.handle}`,
        })

        const updatedBalances = computeWalletBalances(
          [...existingEntries, withdrawal],
          creatorId,
        )

        return {
          withdrawal,
          validation: validated,
          payout,
          balances: updatedBalances,
        }
      })

      const result: WithdrawFromWalletResult = {
        ...txResult,
        idempotentReplay: false,
      }

      setWithdrawalIdempotency<StoredWithdrawalIdempotency>(
        scopedIdempotencyKey,
        {
          amount: input.amount,
          currency: input.currency,
          result,
        },
      )
      return result
    } finally {
      releaseWithdrawalLock(creatorId, input.currency, currencyLockToken)
    }
  } finally {
    releaseWithdrawalIdempotencyLock(creatorId, idempotencyKey, idempLockToken)
  }
}

export { db }
