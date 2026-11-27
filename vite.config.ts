import { defineConfig } from 'vite'
import tsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'
import viteReact from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    tsConfigPaths(),
    tailwindcss(),
    tanstackStart(),
    nitro({
      rolldownConfig: {
        external: ['@electric-sql/pglite', 'bullmq', 'ioredis', 'pg-native'],
      },
    }),
    viteReact(),
  ],
  ssr: {
    external: ['@electric-sql/pglite', 'pg', 'ioredis', 'bullmq'],
    noExternal: ['@iconscout/react-unicons'],
  },
})
