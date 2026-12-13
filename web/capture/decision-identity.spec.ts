import { test } from '@playwright/test'
import { decisionFlow, decisionOrigin } from '../e2e/decisionFlow'
import { capture } from './shoot'
test.use({ baseURL: decisionOrigin, ignoreHTTPSErrors: true, trace: 'off', screenshot: 'off', video: 'off' })
test('remote benchmark with isolated test identity and loopback models', async ({ page }) => {
  await decisionFlow(page, (name) => capture(page, name, 1440, 1050))
})
