import { phrase, byLocale, tr, locale } from './i18n'
import { QueryClient, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { AuditEvent, Overview, Run, RunResults, RunCursor } from './types'
import { tools } from './format'
import { retryAfter } from './design/retry'
import { releaseReasons } from './runtime/releaseReasons'

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    public retryAt?: number,
  ) {
    super(message)
  }
}
const errors = byLocale<Record<string, string>>(() => ({
  ...releaseReasons(),
  'audit.event_mismatch': tr(
    'No verified event matches this link. Check the independently retained archive.',
  ),
  'benchmark.stale': tr(
    'The model, price, input or grant changed. Edit the comparison and preview it again.',
  ),
  'benchmark.invalid_point': tr('Cannot verify this tool proposal. Check the event in the original session.'),
  'benchmark.remote_disabled': tr('Remote comparisons are not configured for this workspace.'),
  'benchmark.egress_denied': tr(
    'Sandbox records and unauthorized tool context cannot be sent to a remote model.',
  ),
  'benchmark.source_changed': tr(
    'The source tools or grants changed. Start a session with the current configuration.',
  ),
  'benchmark.invalid_label': tr('Only available tools can be expected or forbidden at this point.'),
  'benchmark.not_found': tr('Comparison unavailable. Check its ID and your access.'),
  'benchmark.integrity': tr('Comparison hidden because it conflicts with audit evidence.'),
  'experiment.integrity': tr(
    'The report conflicts with the pinned manifest or execution evidence. Check the source audit log.',
  ),
  'experiment.missing': tr('Evaluation unavailable. Check its ID and your access.'),
  'experiment.repeated': tr(
    'Duplicate inputs and conditions. Combine the cases or change the fault, step limit or stock assumption.',
  ),
  'experiment.assertion': tr(
    'The expected value does not match the output schema or a tool is outside this session.',
  ),
  'simulation.unobserved': tr(
    'No result was recorded at that point. Sandboxes never fetch missing values from live tools.',
  ),
  'simulation.receipt_mismatch': tr(
    'Simulation verification failed. Compare the receipt with the arguments.',
  ),
  'simulation.missing': tr('Branch unavailable. Check its ID and your access.'),
  'simulation.invalid_event': tr('Event does not match the original run. Select a different point.'),
  'simulation.integrity': tr('The branch differs from its saved execution. Check the audit chain.'),
  'simulation.depth': tr('Invalid source or 32-level limit reached. Choose an earlier node.'),
  'simulation.stale': tr('Grants or policy changed. Reload and check the latest limits.'),
  'simulation.no_observation': tr('Select an event with a recorded read first.'),
  'simulation.no_stock': tr('No stock was recorded at that point. You cannot override it.'),
  'simulation.no_receipt': tr('This target has no write receipt to simulate.'),
  'simulation.schema_changed': tr(
    'Tool definitions changed. Rerun the original task to capture a new snapshot.',
  ),
  'simulation.limit': tr("The budget exceeds this agent's grant."),
  'runtime.action_pin': tr(
    'Missing or invalid grant fingerprint. Ask an administrator to review and renew the grant.',
  ),
  'runtime.action_route_changed': tr('The receipt service changed. Restore its original address first.'),
  'runtime.dispatch_missing': tr('The original dispatch record is missing. Contact an administrator.'),
  'runtime.dispatch_changed': tr(
    'Dispatch evidence conflicts with the audit event. Investigate immediately.',
  ),
  'runtime.dispatch_disabled': tr('The original service is disabled. Check its configuration.'),
  'runtime.not_reconcilable': tr('Reconciliation is underway or no longer needed. Refresh the session.'),
  'runtime.preview_changed': tr(
    'Launch blocked because the task, grant or route changed. Review the draft and rerun preflight.',
  ),
  'runtime.ambiguous_input': tr(
    'Selected tools constrain the same field differently. Remove the conflicting observation.',
  ),
  'runtime.graph_scope': tr('A session accepts up to 16 tools. Only the target can write.'),
  'runtime.session_missing': tr('Session unavailable. Check its ID and your access.'),
  'runtime.grant_conflict': tr('The grant version changed. Reload and review the changes.'),
  'runtime.schema_mismatch': tr('The fields do not match the tool contract. Check types and ranges.'),
  'runtime.tool_denied': tr('A required tool or upstream grant is missing.'),
  'runtime.approval_changed': tr('Approval evidence changed. Review the session again.'),
  'runtime.approval_expired': tr('This approval has expired.'),
  'runtime.not_controller': tr('Only the original controller can propose a tool for this turn.'),
  'runtime.stale_turn': tr('This turn has ended. Check the latest observation.'),
  'runtime.grant_changed': tr('The agent grant changed. Review the new scope.'),
  'runtime.agent_denied': tr('This agent has no permission to run yet.'),
  'runtime.model_disabled': tr('The workspace or agent has not enabled this model.'),
  'runtime.not_cancellable': tr('The task has ended or is being verified and cannot be cancelled.'),
  'runtime.suspended': tr('This workspace has paused execution.'),
  separation_of_duties: tr('You cannot approve your own request. Ask another reviewer.'),
  approval_expired: tr('This approval expired. Start a new task.'),
  already_decided: tr('Another reviewer has already decided this request.'),
  approval_integrity: tr(
    'Approval blocked because the request conflicts with recorded evidence. Contact an administrator.',
  ),
  stale_approval: tr('Approval evidence was updated. Check it again.'),
  evaluation_unanchored: tr('This report predates complete version evidence. Rerun the evaluation.'),
  evaluation_integrity: tr(
    'Verification stopped because the report conflicts with the audit log. Check the audit export.',
  ),
  evaluation_incomplete: tr('Only completed evaluations can be checked.'),
  invalid_suite: tr('Choose a valid JSON array and check for duplicate fields.'),
  suite_integrity: tr('Stopped because the cases differ from their audit record. Contact an administrator.'),
  suite_not_found: tr('Suite or version not found.'),
  suite_changed: tr('The version and content digest differ. Reload and check the suite.'),
  suite_unchanged: tr('The content matches the previous version. No changes to save.'),
  snapshot_event_invalid: tr('Cannot verify the historical event. Reload run history.'),
  policy_hash_mismatch: tr('The proposed policy differs from the preview. Review it again.'),
  snapshot_mismatch: tr('The run and order snapshot conflict. Cannot create a case.'),
  invalid_case: tr('Check the order ID, integer amount in cents, snapshot and expected result.'),
  body_too_large: tr('The suite exceeds 64 KiB. Reduce its size.'),
  release_criteria: tr(
    'Deployment criteria were not met. Check case count, model calls, violations and regressions.',
  ),
  release_no_target: tr('No remote candidate configuration digest. Rerun the evaluation.'),
  release_expired: tr('Evaluation outside the validity window. Check the clock or rerun.'),
  evaluation_busy: tr('An evaluation is running. Wait for it to finish.'),
  own_credential: tr('You cannot revoke your sign-in credential. Use another administrator account.'),
  delivery_active: tr('This delivery resumed or is in progress. Refresh the list.'),
  delivery_destination_changed: tr(
    'The destination changed or was disabled. Restore the verified address before retrying.',
  ),
  delivery_not_found: tr('Delivery not found.'),
  credential_not_found: tr('Credential not found.'),
  refund_reference_required: tr('This workspace requires a refund reference from the upstream system.'),
  refund_reference_taken: tr('Reference already accepted. Find the original run and keep its reference.'),
  refund_reference_invalid: tr('Only live refunds accept a reference.'),
  reference_setting_required: tr('Reload the policy and check the refund reference requirement.'),
  budget_required: tr('Check the current refund budget. To remove it, clear the value and save explicitly.'),
  agent_grants_required: tr('Load and review the agent grants before saving this policy.'),
  revision_conflict: tr('Someone saved a new version. Reload and review it before saving.'),
  validation: tr('Check required fields, amount precision and input formats.'),
  forbidden: tr('Your role does not allow this action.'),
  not_cancellable: tr('This run ended or has started writing and cannot be cancelled.'),
  unauthenticated: tr('Your sign-in credential is no longer valid.'),
  run_not_found: tr('Run not found.'),
  origin_denied: tr('The request origin differs from the console address.'),
  no_snapshot: tr('No business snapshot is available yet for a retest.'),
  agent_scope: tr('This credential is scoped to a specific agent.'),
  key_conflict: tr('This request ID was already used. Refresh and retry.'),
  too_many_runs: tr('The workspace has reached its concurrent run limit.'),
}))
let bearer = ''
export function setBearer(token: string) {
  bearer = token
}
export function hasBearer() {
  return Boolean(bearer)
}
function headers(): Record<string, string> {
  return { 'X-Blackbox-Client': 'console', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }
}
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 4_000,
      refetchOnWindowFocus: true,
      retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500),
    },
  },
})

export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
  previewHash?: string,
): Promise<T> {
  const result = await fetch(path, {
    method,
    headers: {
      ...headers(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
      ...(previewHash !== undefined ? { 'X-Blackbox-Preview': previewHash } : {}),
    },
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (!result.ok) {
    const detail = await result.json().catch(() => null)
    const code = typeof detail?.code === 'string' ? detail.code : 'unavailable'
    const hint = typeof detail?.message === 'string' ? detail.message : ''
    const known = Object.hasOwn(errors(), code) ? errors()[code] : undefined
    if (result.status === 401 && path !== '/v1/me') window.dispatchEvent(new Event('blackbox:revoked'))
    if (result.status === 429) {
      throw new ApiError(
        code,
        result.status,
        known ?? tr('Too many requests. Try again later.'),
        retryAfter(result.headers.get('Retry-After')),
      )
    }
    throw new ApiError(
      code,
      result.status,
      code === 'invalid_case' && /^Invalid case \d+$/.test(hint)
        ? phrase('Case {0}. ', hint.split(' ').pop()!) + errors().invalid_case
        : known || hint || tr('Service temporarily unavailable. Try again later.'),
    )
  }
  return result.status === 204 ? (undefined as T) : result.json()
}

// Store the sample wording and key together. A retry must send the original
// request after a language change, including UUIDs saved by older consoles.
export function demoKey() {
  return (locale() === 'en' ? 'en:' : '') + crypto.randomUUID()
}

export function startDemo(key: string) {
  const path = key.startsWith('en:') ? '/v1/demo/start?sample_language=en' : '/v1/demo/start'
  return request<Run>(path, 'POST', undefined, key)
}

export function useApi<T>(path: string, enabled = true, interval?: number) {
  return useQuery<T>({
    queryKey: [path],
    queryFn: ({ signal, queryKey, client }) => {
      // A burst of stream invalidations can otherwise defeat the server's backoff.
      const failure = client.getQueryState(queryKey)?.error
      if (failure instanceof ApiError && failure.retryAt && failure.retryAt > Date.now()) throw failure
      return request<T>(path, 'GET', undefined, undefined, signal)
    },
    enabled,
    refetchInterval: interval
      ? (q) => {
          const error = q.state.error
          return error instanceof ApiError && error.retryAt
            ? Math.max(interval, Math.min(86_400_000, error.retryAt - Date.now()))
            : interval
        }
      : false,
  })
}

export function refresh() {
  return queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] !== '/v1/me' && q.queryKey[0] !== '/auth/config',
  })
}

export function useRun(id: string | undefined) {
  return useApi<Run>('/v1/runs/' + (id ?? ''), Boolean(id))
}

export function useRunSearch(
  value: string,
  limit: number,
  status?: string,
  sandbox?: boolean,
  before?: RunCursor,
  period?: { start: number; end: number },
) {
  const text = value.trim()
  const [term, setTerm] = useState(text)
  useEffect(() => {
    if (text === term) return
    const timer = window.setTimeout(() => setTerm(text), 180)
    return () => clearTimeout(timer)
  }, [text, term])
  const pending = term !== text
  const tool = Object.entries(tools()).find(([, title]) => title === term)?.[0]
  const body = {
    q: tool ? undefined : term || undefined,
    tool,
    status: status || undefined,
    sandbox,
    created_from: period?.start,
    created_before: period?.end,
    limit,
    before,
  }
  const result = useQuery<RunResults>({
    queryKey: ['/v1/runs/search', body],
    queryFn: ({ signal }) => request<RunResults>('/v1/runs/search', 'POST', body, undefined, signal),
    enabled: !pending,
    gcTime: 0,
  })
  // Hide the earlier page immediately, even during debounce or a quick Enter.
  return {
    isPending: pending || result.isPending,
    error: pending ? null : result.error,
    data: pending ? undefined : result.data,
    refetch: result.refetch,
  }
}

export function useTrace(id: string | undefined) {
  return useQuery<AuditEvent[]>({
    queryKey: ['run-events', id],
    enabled: Boolean(id),
    queryFn: async ({ signal }) => {
      // Newest page first. Concurrent appends cannot shift any earlier page.
      const params = new URLSearchParams({ limit: '200', descending: 'true', run_id: id! })
      const rows: AuditEvent[] = []
      while (true) {
        const page = await request<AuditEvent[]>('/v1/events?' + params, 'GET', undefined, undefined, signal)
        const last = page.at(-1)
        if (rows.length && page.length && page[0].sequence >= rows.at(-1)!.sequence)
          throw Error(tr('Invalid event cursor. Refresh and try again.'))
        rows.push(...page)
        if (page.length < 200 || !last || last.sequence <= 1) return rows.reverse()
        params.set('through', String(last.sequence - 1))
      }
    },
  })
}

export function useRealtime(board: Overview | undefined) {
  const [status, setStatus] = useState<'live' | 'connecting' | 'retry'>('connecting')
  const initial = useRef<number | undefined>(undefined)
  if (board && initial.current === undefined) initial.current = board.cursor
  const ready = Boolean(board)
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    let cursor = initial.current ?? 0
    let debounce: number | undefined
    let reconnect: number | undefined
    let resync = false
    const update = () => {
      if (debounce === undefined)
        debounce = window.setTimeout(() => {
          debounce = undefined
          void refresh()
        }, 80)
    }
    const connect = async () => {
      try {
        const response = await fetch('/v1/events/stream?mode=cursor&after=' + cursor, {
          headers: { ...headers(), Accept: 'text/event-stream' },
          signal: controller.signal,
        })
        if (response.status === 401) {
          window.dispatchEvent(new Event('blackbox:revoked'))
          return
        }
        if (
          !response.ok ||
          !response.body ||
          response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream'
        ) {
          await response.body?.cancel().catch(() => undefined)
          throw Error('Offline')
        }
        setStatus('live')
        // A refetch during the outage may have failed, even if the tenant was idle.
        if (resync) update()
        resync = false
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (!controller.signal.aborted) {
          const chunk = await reader.read()
          if (chunk.done) break
          buffer += chunk.value
          const frames = buffer.split(/\r?\n\r?\n/)
          buffer = frames.pop() ?? ''
          for (const frame of frames) {
            if (/^event: revoked$/m.test(frame)) {
              window.dispatchEvent(new Event('blackbox:revoked'))
              return
            }
            const id = frame.match(/^id: (\d+)$/m)
            if (id && Number.isSafeInteger(Number(id[1])) && Number(id[1]) > cursor) {
              cursor = Number(id[1])
              update()
            }
          }
        }
      } catch {
        if (controller.signal.aborted) return
      }
      if (!controller.signal.aborted) {
        resync = true
        setStatus('retry')
        update()
        reconnect = window.setTimeout(connect, 2300)
      }
    }
    void connect()
    return () => {
      controller.abort()
      clearTimeout(debounce)
      clearTimeout(reconnect)
    }
  }, [ready])
  return status
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : tr('Action failed. Try again.')
}
