import { expect, test } from '@playwright/test'
import { difference } from '../src/design/difference'
import { dependencyRoute } from '../src/runtime/route'

test('token highlights retain literal keys and distinguish an entire revision from its shared digits', () => {
  const revisions = ['internal/任务-v101.4', 'internal/任务-v102.4', 'internal/任务-v112.4']
  expect(difference(revisions[1], revisions)).toEqual({ head: 'internal/任务-v', change: '102', tail: '.4' })
  expect(difference('inventory.check', ['inventory.reserve', 'inventory.check']).change).toBe('check')
  expect(difference('local-v1', ['local-v1', 'local-v1']).change).toBe('')
  for (const names of [
    revisions,
    ['a.a', 'a.a.a'],
    ['read', 'read:extra'],
    ['v2.2', 'v21.2'],
    ['🔍.tool', '工具.检查'],
    ['', '—'],
  ]) {
    for (const value of names) {
      const { head, change, tail } = difference(value, names)
      expect(head + change + tail).toBe(value)
    }
  }
})
test('an edge skipping a tool rank travels outside the middle column but adjacent ports connect directly', () => {
  expect(dependencyRoute(172, 124, 234, 124, 62, 248)).toBe('M172 124 H234')
  expect(dependencyRoute(172, 124, 468, 124, 62, 248)).toContain('211 4 H429')
  expect(dependencyRoute(172, 186, 468, 186, 62, 248)).toContain('211 244 H429')
  expect(dependencyRoute(77, 62, 101, 186, 24, 248)).toMatch(/^M77 62 .* H101$/)
})
