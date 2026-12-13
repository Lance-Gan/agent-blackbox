import { defineConfig } from '@playwright/test'
import runtime from './playwright.config'

// These checks create a real demo task and sandbox sessions. Never reuse an existing deployment.
if (process.env.BB_E2E_URL) throw new Error('Surface checks require the isolated local demo')

export default defineConfig({
  ...runtime,
  testMatch: '**/surfaces.matrix.ts',
  timeout: 240_000,
  use: { ...runtime.use, reducedMotion: 'reduce' },
})
