import { defineConfig } from '@playwright/test'
import { delimiter, resolve } from 'node:path'
const external = process.env.BB_E2E_URL
const baseURL = external || 'http://127.0.0.1:18787'
const python = process.env.BB_TEST_PYTHON || resolve('..', '.venv', 'bin', 'python')
export default defineConfig({
  testDir: 'e2e',
  testIgnore: external ? /identity\.spec\.ts/ : undefined,
  timeout: 60000,
  expect: { timeout: 15000 },
  forbidOnly: true,
  retries: 0,
  workers: 1,
  outputDir: 'test-results',
  reporter: 'list',
  use: {
    baseURL,
    channel: process.env.BB_BROWSER || undefined,
    headless: true,
    // The original workflows explicitly exercise Chinese. Fresh profiles and parity runs opt out.
    locale: 'zh-CN',
    storageState: {
      cookies: [],
      origins: [new URL(baseURL).origin, 'https://localhost:18788', 'https://localhost:18789'].map(
        (origin) => ({
          origin,
          localStorage: [{ name: 'bb:locale', value: 'zh-CN' }],
        }),
      ),
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1366, height: 900 },
  },
  webServer: external
    ? undefined
    : [
        {
          cwd: resolve('..'),
          command: '"' + python + '" scripts/test_server.py',
          url: baseURL + '/readyz',
          timeout: 40000,
          reuseExistingServer: false,
          gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 },
          env: { PYTHONPATH: 'src' },
        },
        ...[18788, 18789].map((port) => ({
          cwd: resolve('..'),
          command: '"' + python + '" scripts/identity_server.py' + (port === 18789 ? ' --decisions' : ''),
          url: 'https://127.0.0.1:' + port + '/readyz',
          ignoreHTTPSErrors: true,
          timeout: 40000,
          reuseExistingServer: false,
          gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10000 },
          env: { PYTHONPATH: ['src', 'sdk/python/src'].join(delimiter) },
        })),
      ],
})
