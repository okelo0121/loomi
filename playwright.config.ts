import fs from 'node:fs'
import { chromium, defineConfig, type PlaywrightTestConfig } from '@playwright/test'

const SYSTEM_CHROME_PATH =
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

function resolveBrowserChannel(): 'chrome' | 'msedge' | undefined {
  try {
    const bundledExecutable = chromium.executablePath()
    if (bundledExecutable && fs.existsSync(bundledExecutable)) {
      return undefined
    }
  } catch {
    // Fall through to system browser checks when bundled Chromium is unavailable.
  }

  if (fs.existsSync(SYSTEM_CHROME_PATH)) {
    return 'chrome'
  }

  return 'msedge'
}

const resolvedChannel = resolveBrowserChannel()

const baseUse: PlaywrightTestConfig['use'] = {
  baseURL: 'http://localhost:3000',
  trace: 'on-first-retry',
  screenshot: 'only-on-failure',
  ...(resolvedChannel ? { channel: resolvedChannel } : {}),
}

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: baseUse,
  webServer: {
    command: 'pnpm.cmd dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      ...process.env,
      MOBILESASA_TOKEN: '',
      AT_API_KEY: '',
    },
  },
})
