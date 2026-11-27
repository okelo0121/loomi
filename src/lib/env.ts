export type DbMode = 'postgres' | 'pglite'
export type RedisMode = 'redis' | 'memory'
export type StorageMode = 's3' | 'local'

export interface LoomiEnv {
  NODE_ENV: string
  DATABASE_URL: string | undefined
  DATABASE_URL_UNPOOLED: string | undefined
  NEON_BRANCH: string | undefined
  NEON_BRANCH_ID: string | undefined
  REDIS_URL: string | undefined
  UPSTASH_REDIS_REST_URL: string | undefined
  UPSTASH_REDIS_REST_TOKEN: string | undefined
  LOOMI_FX_KES_PER_USD: number
  ESCROW_RELEASE_DELAY_MS: number
  STOCK_RESERVATION_TTL_SEC: number
  CHECKOUT_IDEMPOTENCY_TTL_SEC: number
  PUBLIC_BASE_URL: string
  SESSION_SECRET: string
  INTASEND_PUBLISHABLE_KEY: string | undefined
  INTASEND_SECRET_KEY: string | undefined
  INTASEND_WEBHOOK_CHALLENGE: string
  INTASEND_IS_TEST: boolean
  PAYSTACK_SECRET_KEY: string | undefined
  PAYSTACK_PUBLIC_KEY: string | undefined
  LOOMI_PLATFORM_FEE_PERCENT: number
  AT_USERNAME: string | undefined
  AT_API_KEY: string | undefined
  AT_SENDER_ID: string
  MOBILESASA_TOKEN: string | undefined
  MOBILESASA_SENDER_ID: string
  MOBILESASA_WEBHOOK_SECRET: string | undefined
  CLOUDFLARE_ACCOUNT_ID: string | undefined
  CLOUDFLARE_STREAM_TOKEN: string | undefined
  GOOGLE_CLIENT_ID: string | undefined
  GOOGLE_CLIENT_SECRET: string | undefined
  GOOGLE_REDIRECT_URI: string
  SHOPIFY_CLIENT_ID: string | undefined
  SHOPIFY_CLIENT_SECRET: string | undefined
  SHOPIFY_REDIRECT_URI: string
  COURIER_WEBHOOK_SECRET: string
  S3_BUCKET: string | undefined
  S3_ENDPOINT: string | undefined
  S3_REGION: string
  S3_ACCESS_KEY_ID: string | undefined
  S3_SECRET_ACCESS_KEY: string | undefined
  S3_PUBLIC_BASE_URL: string | undefined
  providers: {
    db: DbMode
    redis: RedisMode
    upstashRedis: boolean
    intasend: boolean
    paystack: boolean
    mobilesasa: boolean
    africasTalking: boolean
    cloudflareStream: boolean
    googleOAuth: boolean
    shopifyOAuth: boolean
    courier: boolean
    storage: StorageMode
  }
}

function readOptional(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  // Treat angle-bracket template placeholders like <YOUR_TOKEN> as unset
  if (/^<[^<>]+>$/.test(trimmed)) return undefined
  return trimmed
}

function parsePositiveIntEnv(
  name: string,
  raw: string | undefined,
  defaultValue: number,
): number {
  const cleaned = readOptional(raw)
  if (cleaned === undefined) {
    return defaultValue
  }
  if (!/^\d+$/.test(cleaned)) {
    throw new Error(
      `Invalid environment variable ${name}="${raw}": expected a positive integer`,
    )
  }
  const parsed = Number(cleaned)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid environment variable ${name}="${raw}": must be a positive safe integer`,
    )
  }
  return parsed
}

function parsePercentageEnv(
  name: string,
  raw: string | undefined,
  defaultValue: number,
): number {
  const cleaned = readOptional(raw)
  if (cleaned === undefined) {
    return defaultValue
  }
  const parsed = Number(cleaned)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(
      `Invalid environment variable ${name}="${raw}": expected a number between 0 and 100`,
    )
  }
  return parsed
}

function parseBooleanEnv(raw: string | undefined, defaultValue: boolean): boolean {
  const cleaned = readOptional(raw)
  if (cleaned === undefined) return defaultValue
  const lower = cleaned.toLowerCase()
  if (lower === 'true' || lower === '1' || lower === 'yes') return true
  if (lower === 'false' || lower === '0' || lower === 'no') return false
  return defaultValue
}

export function isTestEnv(envSource: Record<string, string | undefined> = process.env): boolean {
  return (
    envSource.VITEST === 'true' ||
    envSource.VITEST === '1' ||
    envSource.NODE_ENV === 'test'
  )
}

export function getEnv(
  envSource: Record<string, string | undefined> = process.env,
): LoomiEnv {
  const databaseUrl = readOptional(envSource.DATABASE_URL)
  const databaseUrlUnpooled = readOptional(envSource.DATABASE_URL_UNPOOLED)
  const neonBranch = readOptional(envSource.NEON_BRANCH)
  const neonBranchId = readOptional(envSource.NEON_BRANCH_ID)
  const redisUrl = readOptional(envSource.REDIS_URL)
  const upstashRedisRestUrl =
    readOptional(envSource.UPSTASH_REDIS_REST_URL) ??
    readOptional(envSource.KV_REST_API_URL)
  const upstashRedisRestToken =
    readOptional(envSource.UPSTASH_REDIS_REST_TOKEN) ??
    readOptional(envSource.KV_REST_API_TOKEN)
  const publicBaseUrl = readOptional(envSource.PUBLIC_BASE_URL) ?? 'http://localhost:3000'

  const intasendPublishableKey = readOptional(envSource.INTASEND_PUBLISHABLE_KEY)
  const intasendSecretKey = readOptional(envSource.INTASEND_SECRET_KEY)
  const paystackSecretKey = readOptional(envSource.PAYSTACK_SECRET_KEY)
  const paystackPublicKey = readOptional(envSource.PAYSTACK_PUBLIC_KEY)
  const atUsername = readOptional(envSource.AT_USERNAME)
  const atApiKey = readOptional(envSource.AT_API_KEY)
  const mobilesasaToken = readOptional(envSource.MOBILESASA_TOKEN)
  const mobilesasaSenderId = readOptional(envSource.MOBILESASA_SENDER_ID) ?? 'LOOMI'
  const mobilesasaWebhookSecret = readOptional(envSource.MOBILESASA_WEBHOOK_SECRET)
  const cloudflareAccountId = readOptional(envSource.CLOUDFLARE_ACCOUNT_ID)
  const cloudflareStreamToken = readOptional(envSource.CLOUDFLARE_STREAM_TOKEN)
  const googleClientId = readOptional(envSource.GOOGLE_CLIENT_ID)
  const googleClientSecret = readOptional(envSource.GOOGLE_CLIENT_SECRET)
  const shopifyClientId = readOptional(envSource.SHOPIFY_CLIENT_ID)
  const shopifyClientSecret = readOptional(envSource.SHOPIFY_CLIENT_SECRET)
  const courierSecretRaw = readOptional(envSource.COURIER_WEBHOOK_SECRET)
  const s3Bucket = readOptional(envSource.S3_BUCKET)
  const s3Endpoint = readOptional(envSource.S3_ENDPOINT)
  const s3Region = readOptional(envSource.S3_REGION) ?? 'auto'
  const s3AccessKeyId = readOptional(envSource.S3_ACCESS_KEY_ID)
  const s3SecretAccessKey = readOptional(envSource.S3_SECRET_ACCESS_KEY)

  const dbMode: DbMode =
    databaseUrl && !databaseUrl.startsWith('pglite://') ? 'postgres' : 'pglite'
  const hasUpstashRedis = Boolean(upstashRedisRestUrl && upstashRedisRestToken)
  const redisMode: RedisMode = redisUrl || hasUpstashRedis ? 'redis' : 'memory'
  const storageMode: StorageMode =
    s3Bucket &&
    s3AccessKeyId &&
    s3SecretAccessKey &&
    (s3Endpoint || s3Region !== 'auto')
      ? 's3'
      : 'local'

  return {
    NODE_ENV: readOptional(envSource.NODE_ENV) ?? 'development',
    DATABASE_URL: databaseUrl,
    DATABASE_URL_UNPOOLED: databaseUrlUnpooled,
    NEON_BRANCH: neonBranch,
    NEON_BRANCH_ID: neonBranchId,
    REDIS_URL: redisUrl,
    UPSTASH_REDIS_REST_URL: upstashRedisRestUrl,
    UPSTASH_REDIS_REST_TOKEN: upstashRedisRestToken,
    LOOMI_FX_KES_PER_USD: parsePositiveIntEnv(
      'LOOMI_FX_KES_PER_USD',
      envSource.LOOMI_FX_KES_PER_USD,
      130,
    ),
    ESCROW_RELEASE_DELAY_MS: parsePositiveIntEnv(
      'ESCROW_RELEASE_DELAY_MS',
      envSource.ESCROW_RELEASE_DELAY_MS,
      172_800_000,
    ),
    STOCK_RESERVATION_TTL_SEC: parsePositiveIntEnv(
      'STOCK_RESERVATION_TTL_SEC',
      envSource.STOCK_RESERVATION_TTL_SEC,
      300,
    ),
    CHECKOUT_IDEMPOTENCY_TTL_SEC: parsePositiveIntEnv(
      'CHECKOUT_IDEMPOTENCY_TTL_SEC',
      envSource.CHECKOUT_IDEMPOTENCY_TTL_SEC,
      900,
    ),
    PUBLIC_BASE_URL: publicBaseUrl,
    SESSION_SECRET:
      readOptional(envSource.SESSION_SECRET) ?? 'dev-loomi-session-secret',
    INTASEND_PUBLISHABLE_KEY: intasendPublishableKey,
    INTASEND_SECRET_KEY: intasendSecretKey,
    INTASEND_WEBHOOK_CHALLENGE:
      readOptional(envSource.INTASEND_WEBHOOK_CHALLENGE) ?? 'dev-intasend-challenge',
    INTASEND_IS_TEST: parseBooleanEnv(envSource.INTASEND_IS_TEST, true),
    PAYSTACK_SECRET_KEY: paystackSecretKey,
    PAYSTACK_PUBLIC_KEY: paystackPublicKey,
    LOOMI_PLATFORM_FEE_PERCENT: parsePercentageEnv(
      'LOOMI_PLATFORM_FEE_PERCENT',
      envSource.LOOMI_PLATFORM_FEE_PERCENT,
      3,
    ),
    AT_USERNAME: atUsername,
    AT_API_KEY: atApiKey,
    AT_SENDER_ID: readOptional(envSource.AT_SENDER_ID) ?? 'LOOMI',
    MOBILESASA_TOKEN: mobilesasaToken,
    MOBILESASA_SENDER_ID: mobilesasaSenderId,
    MOBILESASA_WEBHOOK_SECRET: mobilesasaWebhookSecret,
    CLOUDFLARE_ACCOUNT_ID: cloudflareAccountId,
    CLOUDFLARE_STREAM_TOKEN: cloudflareStreamToken,
    GOOGLE_CLIENT_ID: googleClientId,
    GOOGLE_CLIENT_SECRET: googleClientSecret,
    GOOGLE_REDIRECT_URI:
      readOptional(envSource.GOOGLE_REDIRECT_URI) ??
      `${publicBaseUrl}/api/auth/google`,
    SHOPIFY_CLIENT_ID: shopifyClientId,
    SHOPIFY_CLIENT_SECRET: shopifyClientSecret,
    SHOPIFY_REDIRECT_URI:
      readOptional(envSource.SHOPIFY_REDIRECT_URI) ??
      `${publicBaseUrl}/api/store/shopify-callback`,
    COURIER_WEBHOOK_SECRET: courierSecretRaw ?? 'dev-courier-secret',
    S3_BUCKET: s3Bucket,
    S3_ENDPOINT: s3Endpoint,
    S3_REGION: s3Region,
    S3_ACCESS_KEY_ID: s3AccessKeyId,
    S3_SECRET_ACCESS_KEY: s3SecretAccessKey,
    S3_PUBLIC_BASE_URL: readOptional(envSource.S3_PUBLIC_BASE_URL),
    providers: {
      db: dbMode,
      redis: redisMode,
      upstashRedis: Boolean(upstashRedisRestUrl && upstashRedisRestToken),
      intasend: Boolean(intasendPublishableKey && intasendSecretKey),
      paystack: Boolean(paystackSecretKey),
      mobilesasa: Boolean(mobilesasaToken),
      africasTalking: Boolean(atUsername && atApiKey),
      cloudflareStream: Boolean(cloudflareAccountId && cloudflareStreamToken),
      googleOAuth: Boolean(googleClientId && googleClientSecret),
      shopifyOAuth: Boolean(shopifyClientId && shopifyClientSecret),
      courier: Boolean(courierSecretRaw),
      storage: storageMode,
    },
  }
}
