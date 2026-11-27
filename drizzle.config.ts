import { defineConfig } from 'drizzle-kit'
import { loadLocalEnvFiles } from './src/db/load-env'

loadLocalEnvFiles({ force: true })

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    // Prefer Neon's direct (unpooled) connection for schema migrations & push
    url:
      process.env.DATABASE_URL_UNPOOLED ??
      process.env.DATABASE_URL ??
      'postgresql://loomi:loomi@localhost:5432/loomi',
  },
})
