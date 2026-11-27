import { createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db, type LoomiDb } from '@/db'
import { creators } from '@/db/schema'
import { getEnv } from '@/lib/env'
import { formatBrandName } from '@/lib/lookbook-helpers'
import { requireCreatorSession } from '@/server/auth'
import { ensureSeededRuntimeDb } from '@/server/lookbook.server'
import { createPaystackSubaccount } from '@/server/providers/paystack'
import { toHttpErrorResponse } from '@/server/studio.server'

const PaystackSubaccountPostSchema = z
  .object({
    businessName: z.string().trim().min(2).max(120).optional(),
    settlementBank: z.string().trim().min(2).max(40).optional(),
    accountNumber: z.string().trim().min(4).max(40).optional(),
    paystackSubaccountCode: z
      .string()
      .trim()
      .regex(
        /^ACCT_[A-Za-z0-9_-]{4,64}$/,
        'Subaccount code must start with ACCT_ (e.g. ACCT_xxxxxxxx)',
      )
      .optional(),
    primaryContactEmail: z.string().trim().email().optional().or(z.literal('')),
    primaryContactPhone: z.string().trim().max(32).optional().or(z.literal('')),
  })
  .refine(
    (data) =>
      Boolean(data.paystackSubaccountCode) ||
      Boolean(data.settlementBank && data.accountNumber),
    {
      message:
        'Provide either an existing Paystack subaccount code (ACCT_...) or settlement bank & account number',
    },
  )

export async function handlePaystackSubaccountGet(
  request: Request,
  database: LoomiDb = db,
): Promise<Response> {
  try {
    const auth = await requireCreatorSession(request, database)
    const env = getEnv()

    return Response.json({
      ok: true,
      paystackConfigured: env.providers.paystack,
      platformFeePercent: env.LOOMI_PLATFORM_FEE_PERCENT,
      subaccount: {
        paystackSubaccountCode: auth.creator.paystack_subaccount_code ?? null,
        settlementBank: auth.creator.paystack_settlement_bank ?? null,
        accountNumber: auth.creator.paystack_account_number ?? null,
        businessName:
          auth.creator.paystack_business_name ??
          formatBrandName(auth.creator.handle),
      },
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export async function handlePaystackSubaccountPost(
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

    const parsed = PaystackSubaccountPostSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        {
          ok: false,
          error:
            parsed.error.issues[0]?.message ??
            'Invalid Paystack subaccount payload',
        },
        { status: 400 },
      )
    }

    const env = getEnv()
    const businessName =
      parsed.data.businessName ||
      auth.creator.paystack_business_name ||
      formatBrandName(auth.creator.handle)
    const settlementBank =
      parsed.data.settlementBank || auth.creator.paystack_settlement_bank || null
    const accountNumber =
      parsed.data.accountNumber || auth.creator.paystack_account_number || null

    let subaccountCode: string
    let mode: 'paystack' | 'mock' | 'linked'

    if (parsed.data.paystackSubaccountCode) {
      subaccountCode = parsed.data.paystackSubaccountCode
      mode = 'linked'
    } else {
      const created = await createPaystackSubaccount({
        businessName,
        settlementBank: parsed.data.settlementBank!,
        accountNumber: parsed.data.accountNumber!,
        percentageCharge: env.LOOMI_PLATFORM_FEE_PERCENT,
        primaryContactEmail:
          parsed.data.primaryContactEmail || auth.creator.email,
        primaryContactPhone:
          parsed.data.primaryContactPhone || auth.creator.phone,
        description: `Loomi merchant subaccount for @${auth.creator.handle}`,
      })
      subaccountCode = created.subaccountCode
      mode = created.mode
    }

    const [updated] = await database
      .update(creators)
      .set({
        paystack_subaccount_code: subaccountCode,
        paystack_settlement_bank: settlementBank,
        paystack_account_number: accountNumber,
        paystack_business_name: businessName,
      })
      .where(eq(creators.id, auth.creator.id))
      .returning()

    return Response.json({
      ok: true,
      mode,
      paystackSubaccountCode: subaccountCode,
      platformFeePercent: env.LOOMI_PLATFORM_FEE_PERCENT,
      creator: updated,
    })
  } catch (err) {
    return toHttpErrorResponse(err)
  }
}

export const Route = createFileRoute('/api/studio/paystack-subaccount')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handlePaystackSubaccountGet(request, db)
      },
      POST: async ({ request }) => {
        await ensureSeededRuntimeDb()
        return handlePaystackSubaccountPost(request, db)
      },
    },
  },
})
