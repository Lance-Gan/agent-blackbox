import { defineConfig } from '@playwright/test'
import runtime from './playwright.config'

if (process.env.BB_E2E_URL) throw new Error('Screenshots require the isolated local demo')
export default defineConfig({
  ...runtime,
  testDir: 'capture',
  use: {
    ...runtime.use,
    reducedMotion: 'reduce',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 925 },
  },
})
