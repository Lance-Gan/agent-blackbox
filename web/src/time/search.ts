import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { request } from '../api'
import type { RunCursor } from '../types'
import type { SessionSummary } from '../../../sdk/typescript/src/runtime'
import { sessions, tools } from '../runtime/model'

type SessionResults = { items: SessionSummary[]; next_cursor: RunCursor | null }
export function useSessionSearch(
  value: string,
  limit: number,
  options: {
    agent?: string
    status?: string
    sandbox?: boolean
    before?: RunCursor
    created_from?: number
    created_before?: number
    model?: string
    target?: string
    source?: string
  } = {},
  interval?: number,
) {
  const text = value.trim()
  const [term, setTerm] = useState(text)
  useEffect(() => {
    if (text === term) return
    const timer = setTimeout(() => setTerm(text), 180)
    return () => clearTimeout(timer)
  }, [text, term])
  const pending = text !== term
  const tool = Object.entries(tools()).find(([, row]) => row[0] === term)?.[0]
  const body = { ...options, limit, q: tool || term || undefined }
  const path = sessions + '/search'
  const result = useQuery<SessionResults>({
    queryKey: [path, body],
    queryFn: ({ signal }) => request<SessionResults>(path, 'POST', body, undefined, signal),
    enabled: !pending,
    gcTime: 0,
    refetchInterval: interval ?? false,
  })
  return {
    data: pending ? undefined : result.data,
    isPending: pending || result.isPending,
    error: pending ? null : result.error,
    refetch: result.refetch,
  }
}
