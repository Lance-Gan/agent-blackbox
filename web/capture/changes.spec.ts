import { test } from '@playwright/test'
import { recordFlow } from '../e2e/recordFlow'
import { baseURL } from '../e2e/signIn'
import { capture } from './shoot'

test.use({ baseURL, ignoreHTTPSErrors: true, trace: 'off', screenshot: 'off', video: 'off' })
test('capture independently authorized ticket changes', async ({ page, browser }) => {
  await recordFlow(page, browser, async (p, name) => {
    await capture(p, name, 1440, name === 'change-review' ? 1100 : 960)
    if (name === 'change-review' || name === 'change-uncertain') await capture(p, name + '-mobile', 393, 852)
    await p.setViewportSize({ width: 1440, height: 960 })
  })
})
