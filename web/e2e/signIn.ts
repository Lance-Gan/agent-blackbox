import { expect, type Page } from '@playwright/test'
export const baseURL = 'https://localhost:18788'
export async function login(page: Page, role: string, origin = baseURL) {
  await page.goto(origin)
  await page.getByRole('link', { name: '使用单点登录' }).click()
  await page.getByRole('button', { name: role, exact: true }).click()
  await expect(page.getByRole('heading', { name: '运行总览' })).toBeVisible()
  const me = await (await page.request.get('/v1/me')).json()
  expect(me.role).toBe(role)
  const cookies = await page.context().cookies()
  const cookie = cookies.find((item) => item.name === 'bb_session')
  expect(Boolean(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax')).toBe(true)
  expect(cookies.some((item) => item.name === 'bb_login')).toBe(false)
  return me.subject as string
}
