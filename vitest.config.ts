import { defineConfig } from 'vitest/config'
import tsConfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [tsConfigPaths()],
  optimizeDeps: {
    exclude: ['@electric-sql/pglite'],
  },
  test: {
    environment: 'node',
    pool: 'forks',
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 30000,
    server: {
      deps: {
        inline: ['@iconscout/react-unicons'],
      },
    },
  },
})
