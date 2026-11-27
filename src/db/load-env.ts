import fs from 'node:fs'
import path from 'node:path'

let envLoaded = false

/**
 * Loads `.env.local` and `.env` into `process.env` without overwriting
 * variables already set in the environment.
 *
 * Skips loading during Vitest runs so unit tests stay isolated on in-memory PGlite.
 */
export function loadLocalEnvFiles(options?: { force?: boolean }): void {
  if (envLoaded && !options?.force) return

  const isVitest =
    process.env.VITEST === 'true' ||
    process.env.VITEST === '1' ||
    process.env.NODE_ENV === 'test'

  if (isVitest && !options?.force) {
    envLoaded = true
    return
  }

  envLoaded = true

  const cwd = process.cwd()
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.resolve(cwd, filename)
    if (!fs.existsSync(filePath)) continue

    if (typeof process.loadEnvFile === 'function') {
      try {
        process.loadEnvFile(filePath)
        continue
      } catch {
        // Fall through to lightweight parser
      }
    }

    const content = fs.readFileSync(filePath, 'utf8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) continue
      const eqIdx = line.indexOf('=')
      if (eqIdx <= 0) continue
      const key = line.slice(0, eqIdx).trim()
      if (!key || process.env[key] !== undefined) continue
      let value = line.slice(eqIdx + 1).trim()
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      process.env[key] = value
    }
  }
}
