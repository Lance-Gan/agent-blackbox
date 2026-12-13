import { test } from '@playwright/test'
import { decisionFlow, decisionOrigin } from './decisionFlow'
test.use({ baseURL: decisionOrigin, ignoreHTTPSErrors: true, trace: 'off', screenshot: 'off', video: 'off' })
test('admin checks fixed model inputs, explicitly consents and sees a one-microdollar overrun', async ({
  page,
}) => {
  await decisionFlow(page)
})
