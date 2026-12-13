import { useEffect, useRef } from 'react'
import type { Period } from '../types'

type Filters = {
  sandbox: string
  status: string
  period?: Period
  agent?: string
  target?: string
  model?: string
}

// Replace this history entry in place. Filtering must preserve focus, in-memory search
// and the previous chart in Back history. Only structured facets belong in the link.
export function useRecordAddress(route: 'runs' | 'agents' | undefined, filters: Filters) {
  const { period, sandbox, status, agent, target, model } = filters
  const params = new URLSearchParams()
  if (route === 'agents') params.set('view', 'records')
  if (period) {
    params.set('from', String(period.start))
    params.set('before', String(period.end))
  }
  if (sandbox) params.set('sandbox', sandbox)
  if (status) params.set('status', status)
  if (agent) params.set('agent', agent)
  if (target) params.set('target', target)
  if (model) params.set('model', model)
  const address = route ? '#' + route + (params.size ? '?' + params.toString() : '') : ''
  const previous = useRef(location.hash)
  useEffect(() => {
    // A navigation may already be pending when the old view's effect runs.
    if (
      !route ||
      previous.current !== location.hash ||
      location.hash.split('?')[0] !== '#' + route ||
      address === location.hash
    )
      return
    window.history.replaceState(window.history.state, '', address)
    previous.current = address
  }, [route, address])
}
