import { defineConfig } from '@playwright/test'
import capture from './capture.config'

// Run with its own demo so the sample contains only the investigation shown in the English guide.
export default defineConfig({ ...capture, testMatch: '**/english.guide.ts' })
