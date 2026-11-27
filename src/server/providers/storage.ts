import '@tanstack/react-start/server-only'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadLocalEnvFiles } from '@/db/load-env'
import { getEnv, type LoomiEnv } from '@/lib/env'

export const ALLOWED_ISSUE_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const

export type AllowedIssueImageMimeType =
  (typeof ALLOWED_ISSUE_IMAGE_MIME_TYPES)[number]

export const MAX_ISSUE_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB

const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

const MIME_TO_EXT: Record<AllowedIssueImageMimeType, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
}

const EXT_TO_MIME: Record<string, AllowedIssueImageMimeType> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

export class StorageValidationError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code: string) {
    super(message)
    this.name = 'StorageValidationError'
    this.status = status
    this.code = code
  }
}

export interface UploadIssuePhotoInput {
  bytes: Uint8Array
  contentType: string
  originalName?: string
  envOverride?: LoomiEnv
  localDirOverride?: string
}

export interface UploadIssuePhotoResult {
  /** Direct object URL (S3_PUBLIC_BASE_URL, R2 object URL, or local proxy path) */
  url: string
  /** Browser-renderable URL (S3_PUBLIC_BASE_URL if public, otherwise same-origin proxy /api/uploads/issues/:filename) */
  serveUrl: string
  filename: string
  contentType: AllowedIssueImageMimeType
  sizeBytes: number
  mode: 's3' | 'local'
  key: string
}

export interface LocalIssuePhotoReadResult {
  bytes: Uint8Array
  contentType: AllowedIssueImageMimeType
  filename: string
  source?: 's3' | 'local'
}

interface ResolvedS3Config {
  bucket: string
  region: string
  endpointBase: string
  accessKeyId: string
  secretAccessKey: string
  publicBaseUrl?: string
}

export function normalizeIssueImageMimeType(
  rawContentType: string,
): AllowedIssueImageMimeType | null {
  const base = rawContentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (
    base === 'image/jpeg' ||
    base === 'image/png' ||
    base === 'image/webp'
  ) {
    return base
  }
  return null
}

export function getLocalIssueUploadsDir(override?: string): string {
  return override
    ? path.resolve(override)
    : path.resolve(process.cwd(), '.data', 'uploads', 'issues')
}

export function isSafeIssueFilename(filename: string): boolean {
  if (!filename || filename === '.' || filename === '..') {
    return false
  }
  if (
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('..') ||
    filename.includes('%') ||
    filename.includes('\0')
  ) {
    return false
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
    return false
  }
  const ext = path.extname(filename).toLowerCase()
  return Object.prototype.hasOwnProperty.call(EXT_TO_MIME, ext)
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

function resolveS3Config(env: LoomiEnv): ResolvedS3Config | null {
  const hasS3Credentials = Boolean(
    env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY,
  )
  const hasValidS3Endpoint = Boolean(
    env.S3_ENDPOINT || (env.S3_REGION && env.S3_REGION !== 'auto'),
  )
  if (!hasS3Credentials || !hasValidS3Endpoint) {
    return null
  }

  const bucket = env.S3_BUCKET!
  const region = env.S3_REGION || 'auto'
  const endpointBase = (
    env.S3_ENDPOINT ?? `https://s3.${region}.amazonaws.com`
  ).replace(/\/+$/, '')

  return {
    bucket,
    region,
    endpointBase,
    accessKeyId: env.S3_ACCESS_KEY_ID!,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    publicBaseUrl: env.S3_PUBLIC_BASE_URL,
  }
}

function buildS3ObjectUrl(config: ResolvedS3Config, key: string): URL {
  return new URL(
    `${config.endpointBase}/${encodeURIComponent(config.bucket)}/${key}`,
  )
}

function signS3Request(params: {
  method: 'PUT' | 'GET' | 'DELETE'
  url: URL
  config: ResolvedS3Config
  payloadHash: string
  contentType?: string
}): Record<string, string> {
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)

  const headerEntries: Array<[string, string]> = []
  if (params.contentType) {
    headerEntries.push(['content-type', params.contentType])
  }
  headerEntries.push(['host', params.url.host])
  headerEntries.push(['x-amz-content-sha256', params.payloadHash])
  headerEntries.push(['x-amz-date', amzDate])
  headerEntries.sort((a, b) => a[0].localeCompare(b[0]))

  const canonicalHeaders = headerEntries
    .map(([k, v]) => `${k}:${v}\n`)
    .join('')
  const signedHeaders = headerEntries.map(([k]) => k).join(';')

  const canonicalRequest = [
    params.method,
    params.url.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${params.config.region}/s3/aws4_request`
  const canonicalRequestHash = createHash('sha256')
    .update(canonicalRequest, 'utf8')
    .digest('hex')

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n')

  const kDate = hmacSha256(`AWS4${params.config.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, params.config.region)
  const kService = hmacSha256(kRegion, 's3')
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex')

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return {
    ...(params.contentType ? { 'Content-Type': params.contentType } : {}),
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  }
}

export function resolveRenderableIssuePhotoUrl(
  rawUrl: string | null | undefined,
  envOverride?: LoomiEnv,
): string | null {
  if (!rawUrl) return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/api/uploads/issues/')) {
    return trimmed
  }

  if (!envOverride) {
    loadLocalEnvFiles()
  }
  const env = envOverride ?? getEnv()
  const config = resolveS3Config(env)
  if (!config || config.publicBaseUrl) {
    return trimmed
  }

  const privatePrefix = `${config.endpointBase}/${encodeURIComponent(config.bucket)}/issues/`
  if (trimmed.startsWith(privatePrefix)) {
    const filename = trimmed.slice(privatePrefix.length)
    if (isSafeIssueFilename(filename)) {
      return `/api/uploads/issues/${filename}`
    }
  }

  return trimmed
}

export async function uploadIssuePhoto(
  input: UploadIssuePhotoInput,
): Promise<UploadIssuePhotoResult> {
  const normalizedMime = normalizeIssueImageMimeType(input.contentType)
  if (!normalizedMime) {
    throw new StorageValidationError(
      400,
      'Unsupported file type. Allowed: image/jpeg, image/png, image/webp',
      'INVALID_MIME_TYPE',
    )
  }

  if (input.bytes.byteLength <= 0) {
    throw new StorageValidationError(
      400,
      'Uploaded image file is empty',
      'EMPTY_FILE',
    )
  }

  if (input.bytes.byteLength > MAX_ISSUE_IMAGE_BYTES) {
    throw new StorageValidationError(
      400,
      'Issue photo must be 5 MB or smaller',
      'FILE_TOO_LARGE',
    )
  }

  const ext = MIME_TO_EXT[normalizedMime]
  const filename = `issue-${Date.now()}-${randomBytes(6).toString('hex')}${ext}`
  const key = `issues/${filename}`

  if (!input.envOverride) {
    loadLocalEnvFiles()
  }
  const env = input.envOverride ?? getEnv()
  const s3Config = resolveS3Config(env)

  if (s3Config) {
    const uploadUrl = buildS3ObjectUrl(s3Config, key)
    const payloadHash = createHash('sha256').update(input.bytes).digest('hex')
    const headers = signS3Request({
      method: 'PUT',
      url: uploadUrl,
      config: s3Config,
      payloadHash,
      contentType: normalizedMime,
    })

    const bodyBuffer = input.bytes.slice().buffer
    const response = await fetch(uploadUrl.toString(), {
      method: 'PUT',
      headers,
      body: bodyBuffer,
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`S3/R2 upload failed (${response.status}): ${errText}`)
    }

    const publicUrl = s3Config.publicBaseUrl
      ? `${s3Config.publicBaseUrl.replace(/\/+$/, '')}/${key}`
      : null

    return {
      url: publicUrl ?? uploadUrl.toString(),
      serveUrl: publicUrl ?? `/api/uploads/issues/${filename}`,
      filename,
      contentType: normalizedMime,
      sizeBytes: input.bytes.byteLength,
      mode: 's3',
      key,
    }
  }

  const uploadsDir = getLocalIssueUploadsDir(input.localDirOverride)
  await mkdir(uploadsDir, { recursive: true })
  const targetPath = path.resolve(uploadsDir, filename)
  await writeFile(targetPath, input.bytes)

  const localUrl = `/api/uploads/issues/${filename}`
  return {
    url: localUrl,
    serveUrl: localUrl,
    filename,
    contentType: normalizedMime,
    sizeBytes: input.bytes.byteLength,
    mode: 'local',
    key,
  }
}

export async function readLocalIssuePhoto(
  filename: string,
  localDirOverride?: string,
): Promise<LocalIssuePhotoReadResult | null> {
  if (!isSafeIssueFilename(filename)) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }

  const uploadsDir = getLocalIssueUploadsDir(localDirOverride)
  const resolvedPath = path.resolve(uploadsDir, filename)
  if (!resolvedPath.startsWith(uploadsDir + path.sep)) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }

  const ext = path.extname(filename).toLowerCase()
  const contentType = EXT_TO_MIME[ext]
  if (!contentType) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }

  try {
    const buf = await readFile(resolvedPath)
    return {
      bytes: new Uint8Array(buf),
      contentType,
      filename,
      source: 'local',
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw err
  }
}

export async function readIssuePhoto(
  filename: string,
  opts?: { envOverride?: LoomiEnv; localDirOverride?: string },
): Promise<LocalIssuePhotoReadResult | null> {
  if (!isSafeIssueFilename(filename)) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }

  const ext = path.extname(filename).toLowerCase()
  const fallbackContentType = EXT_TO_MIME[ext]
  if (!fallbackContentType) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }

  if (!opts?.envOverride) {
    loadLocalEnvFiles()
  }
  const env = opts?.envOverride ?? getEnv()
  const s3Config = resolveS3Config(env)

  if (s3Config) {
    const key = `issues/${filename}`
    const objectUrl = buildS3ObjectUrl(s3Config, key)
    const headers = signS3Request({
      method: 'GET',
      url: objectUrl,
      config: s3Config,
      payloadHash: EMPTY_PAYLOAD_SHA256,
    })

    const response = await fetch(objectUrl.toString(), {
      method: 'GET',
      headers,
    })

    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      const headerMime = normalizeIssueImageMimeType(
        response.headers.get('content-type') ?? '',
      )
      return {
        bytes,
        contentType: headerMime ?? fallbackContentType,
        filename,
        source: 's3',
      }
    }

    if (response.status !== 404) {
      const errText = await response.text().catch(() => '')
      throw new Error(`S3/R2 read failed (${response.status}): ${errText}`)
    }
  }

  return readLocalIssuePhoto(filename, opts?.localDirOverride)
}

export async function deleteS3IssuePhoto(
  filename: string,
  envOverride?: LoomiEnv,
): Promise<boolean> {
  if (!isSafeIssueFilename(filename)) {
    throw new StorageValidationError(400, 'Invalid filename', 'INVALID_FILENAME')
  }
  if (!envOverride) {
    loadLocalEnvFiles()
  }
  const env = envOverride ?? getEnv()
  const s3Config = resolveS3Config(env)
  if (!s3Config) return false

  const key = `issues/${filename}`
  const objectUrl = buildS3ObjectUrl(s3Config, key)
  const headers = signS3Request({
    method: 'DELETE',
    url: objectUrl,
    config: s3Config,
    payloadHash: EMPTY_PAYLOAD_SHA256,
  })

  const response = await fetch(objectUrl.toString(), {
    method: 'DELETE',
    headers,
  })
  return response.ok || response.status === 204 || response.status === 404
}
