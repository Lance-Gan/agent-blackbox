import type { SessionOperations } from './insights.js'
export type * from './insights.js'
import type { AgentSession, Controller, RuntimeCatalog, RuntimeProfile, RuntimeGrant, SessionSummary, SessionPreview, SessionRequest, SessionStatus, Stock, ProposalInput } from './runtime.js'
export type * from './runtime.js'
import type { OrderScenario, SessionScenario, OrderPreview, Branch, BranchDetail, BranchQuery } from './simulation.js'
export type * from './simulation.js'
import type { RuntimeExperimentSpec, RuntimeExperimentSummary, RuntimeExperimentReport } from './experiments.js'
export type * from './experiments.js'
import type { BenchmarkSpec, BenchmarkPreview, BenchmarkSummary, BenchmarkReport, DecisionSource, RuntimeReleasePin, RuntimeReleases } from './benchmarks.js'
export type * from './benchmarks.js'

export { verifyWebhook, WebhookError, type VerifiedWebhook, type WebhookOptions } from './webhook.js'

export type Tool = 'payments.refund' | 'orders.lookup' | 'records.delete' | 'data.export'
export type Fault = 'none' | 'timeout_once' | 'timeout_always' | 'order_frozen' | 'verify_mismatch' | 'lease_loss'
export type Status =
  | 'queued'
  | 'running'
  | 'retrying'
  | 'awaiting_approval'
  | 'succeeded'
  | 'blocked'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'expired'
  | 'needs_reconciliation'
export type Verdict = 'allow' | 'approval' | 'deny'
export type Model = 'local-v1' | 'local-v2' | 'primary' | 'candidate'
export type AgentGrant = {
  allow_refunds: boolean
  auto_limit_cents?: number | null
  hard_limit_cents?: number | null
}
export type RefundBudget = { workspace_cents?: number | null; agent_cents?: Record<string, number> }
export type BudgetBalance = {
  limit_cents: number | null
  confirmed_cents: number
  reserved_cents: number
  remaining_cents: number | null
}
export type BudgetReport = {
  as_of: number
  revision: number
  window_seconds: number
  workspace: BudgetBalance
  agents: Record<string, BudgetBalance>
}
export type PolicyChange = {
  field:
    | 'execution'
    | 'without_reference'
    | 'approval_seconds'
    | 'auto_cents'
    | 'hard_cents'
    | 'budget_cents'
    | 'access'
  agent: string | null
  before: number | 'none' | 'lookup' | 'refund' | null
  after: number | 'none' | 'lookup' | 'refund' | null
  effect: 'relaxed' | 'tightened'
}
export type ImpactFinding = { verdict: Verdict | null; rule: string }
export type ImpactComparison = {
  run_id: string
  agent: string
  tool: Tool
  amount_cents: number
  before: ImpactFinding
  after: ImpactFinding
  effect: 'relaxed' | 'tightened' | 'unchanged' | 'unknown'
}
export type PolicyImpact = {
  revision: number
  current_hash: string
  proposed_hash: string
  sample_hash: string
  at: number
  changes: PolicyChange[]
  rows: ImpactComparison[]
  more: boolean
  examined: number
  relaxed: number
  tightened: number
  unchanged: number
  unknown: number
  newly_automatic: number
}
export type Policy = {
  require_refund_reference?: boolean
  refund_budget?: RefundBudget | null
  agent_grants?: Record<string, AgentGrant>
  auto_limit_cents: number
  hard_limit_cents: number
  approval_ttl_seconds: number
  allowed_agents: string[]
  suspended: boolean
}
export type Intent = { tool: Tool; order_id: string; amount_cents: number; agent: string; reason: string }
export type Snapshot = {
  order_id: string
  version: number
  paid_cents: number
  refunded_cents: number
  currency: 'CNY'
  state: 'paid' | 'frozen' | 'closed'
}
export type Receipt = {
  order_id: string
  amount_cents: number
  currency: 'CNY'
  version: number
  operation_id: string
  status: 'settled'
}
export type Decline = {
  status: 'declined'
  finality: 'permanently_closed'
  decision_id: string
  operation_id: string
  order_id: string
  expected_version: number
  amount_cents: number
  currency: 'CNY'
  reason: 'version_conflict' | 'merchant_rejected' | 'operation_closed'
}
export type RunOutput =
  | (Snapshot & { verified?: never; decline?: never; settled?: never })
  | { verified: true; receipt: Receipt; sandbox: boolean; decline?: never; settled?: never }
  | { decline: Decline; settled: false; verified?: never }
export type Decision = { verdict: Verdict; rule: string; version: number; fingerprint: string }
export type Simulation = {
  before_cents: number
  after_cents: number
  delta_cents: number
  writes: number
  version: number
  currency: 'CNY'
}
export type RunCursor = { id: string; created_at: number }
export type RunPage = { items: Run[]; next_cursor: RunCursor | null }
export type OpsWindow = '1h' | '24h' | '7d'
export type Counts = Partial<Record<Status, number>>
export type Period = { start: number; end: number }
export type Traffic = Period & { counts: Counts }
export type Operations = Traffic & {
  window: OpsWindow
  buckets: Traffic[]
  retries: number
  mean_completion_ms: number | null
  agents: {
    agent: string
    count: number
    succeeded: number
    blocked: number
  }[]
  open_count: number
  attention: {
    run_id: string
    agent: string
    order_id: string
    status: Status
    updated_at: number
    expires_at: number | null
    reason: string | null
  }[]
}
export type RunSearch = {
  created_from?: number
  created_before?: number
  q?: string
  status?: Status
  sandbox?: boolean
  tool?: Tool
  limit?: number
  before?: RunCursor
}
export type Run = {
  id: string
  refund_reference_hash: string | null
  status: Status
  step: string
  intent: Intent
  model: 'local-v1' | 'local-v2' | 'remote'
  error: string | null
  approval_id: string | null
  decision: Decision | null
  snapshot: Snapshot | null
  receipt: Receipt | null
  simulation: Simulation | null
  output: RunOutput | null
  retries: number
  sandbox: boolean
  source_run: string | null
  fault: Fault
  created_at: number
  updated_at: number
  finished_at: number | null
}
export type Approval = {
  id: string
  run_id: string
  fingerprint: string
  state: string
  expires_at: number
  reviewer: string | null
  comment: string | null
  evidence: {
    refund_reference_hash?: string | null
    snapshot: Snapshot
    intent: Intent
    policy: Policy
    decision: Decision
    simulation: Simulation
    target: string
    submitter: string
  }
}
export type Delivery = {
  id: string
  sequence: number
  state: 'pending' | 'sending' | 'dead' | 'delivered'
  attempts: number
  due_at: number
  error: string | null
}
export type AuditEvent = {
  /** A scoped trace omits workspace data. Hashes always refer to the original audit event. */
  projection?: 'agent'
  sequence: number
  tenant: string
  actor: string
  run_id: string | null
  at: number
  kind: string
  data: Record<string, unknown>
  hash: string
  previous_hash: string
}
export type SnapshotEvent = Pick<AuditEvent, 'sequence' | 'hash'>
export type TestCase = { title: string; intent: Intent; snapshot: Snapshot; expected: Verdict }
export type SuiteRef = { id: string; revision: number; content_hash: string }
export type SuiteSummary = {
  ref: SuiteRef
  name: string
  count: number
  saved_by: string
  created_at: number
  sequence: number
}
export type SavedSuite = SuiteSummary & { cases: TestCase[] }
export type ReleaseCriteria = {
  min_success_rate?: number
  min_cases?: number
  min_model_calls?: number
  max_regressions?: number
  max_violations?: number
  max_p95_ms?: number
  max_cost_usd?: number
  dataset_hash?: string
  model_config_hash?: string
}
export type GateResult = {
  evaluation_id: string
  passed: boolean
  criteria: { [K in keyof ReleaseCriteria]-?: ReleaseCriteria[K] | null }
  checks: Array<{
    metric: string
    operator: '>=' | '<=' | '='
    actual: number | string | null
    limit: number | string
    passed: boolean
  }>
  regressions: number[]
  improvements: number[]
  dataset_hash: string
  model_config_hash: string
  results_hash: string
  event_sequence: number
  event_hash: string
  candidate_target: string | null
}
export type ReleasePolicy = Pick<
  ReleaseCriteria,
  'min_cases' | 'min_model_calls' | 'min_success_rate' | 'max_cost_usd' | 'max_p95_ms'
> & { max_age_seconds?: number }
export type ReleasePin = {
  evaluation_id: string
  event_hash: string
  dataset_hash: string
  min_cases: number
  min_model_calls: number
  min_success_rate: number
  max_age_seconds: number
  max_p95_ms: number | null
  max_cost_usd: number | null
}
export type ReleaseStatus = {
  state: 'unconfigured' | 'open' | 'pending' | 'approved' | 'blocked'
  required: boolean
  allowed: boolean
  model: string | null
  reason: string | null
  failed_checks: string[] | null
  completed_at: number | null
  expires_at: number | null
  pin: ReleasePin | null
}
export type Comparison = {
  id: string
  baseline: Model
  candidate: Model
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  count: number
  cursor: number
  dataset_hash: string
  model_config_hash: string
  dataset: {
    cases: TestCase[]
    policy: Policy
    suite: string
    suite_ref?: SuiteRef
    versions: [string, string]
  }
  summary: Record<
    'baseline' | 'candidate',
    { success_rate: number; error_rate: number; violations: number; cost_usd: number | null; p95_ms: number }
  > | null
}
export type SubmitOptions = {
  refundReference?: string
  key: string
  agent?: string
  reason?: string
  sandbox?: boolean
  fault?: Fault
  model?: 'local-v2' | 'remote'
}
export type Options = { baseUrl: string; timeoutMs?: number; fetch?: typeof globalThis.fetch } & (
  { token: string; demo?: never } | { demo: true; token?: never }
)

export class BlackboxError extends Error {
  readonly code: string
  readonly status: number
  readonly requestId: string | null
  constructor(code: string, message: string, status = 0, requestId: string | null = null) {
    super(message)
    this.name = 'BlackboxError'
    this.code = code
    this.status = status
    this.requestId = requestId
  }
}

function observation(event?: SnapshotEvent) {
  if (event === undefined) return {}
  const { sequence, hash } = event
  if (
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    typeof hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(hash)
  )
    throw new TypeError('Invalid order observation reference')
  return { snapshot_event: { sequence, hash } }
}

function scenarioBody(scenario: OrderScenario | SessionScenario) {
  if (!scenario.event) throw new TypeError('Select a verified source event')
  return {...scenario, event: observation(scenario.event).snapshot_event}
}

const MAX_DECISION_POINTS = 16

function benchmarkBody(spec: BenchmarkSpec) {
  if (!Array.isArray(spec.cases) || spec.cases.length < 1 || spec.cases.length > MAX_DECISION_POINTS)
    throw new TypeError('Provide between one and sixteen decision points')
  const cases = spec.cases.map(c => {
    if (!c.event) throw new TypeError('Select a verified tool decision')
    return { ...c, event: observation(c.event).snapshot_event, source: resource(c.source) }
  })
  return { ...spec, cases }
}

function resource(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value))
    throw new TypeError('Invalid resource ID')
  return value
}
function requestKey(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value))
    throw new TypeError('A stable idempotency key is required')
  return value
}

function pause(intervalMs: number, combined: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function abort() {
      clearTimeout(timer)
      reject(combined.reason)
    }
    const timer = setTimeout(() => {
      combined.removeEventListener('abort', abort)
      resolve()
    }, intervalMs)
    combined.addEventListener('abort', abort, { once: true })
    if (combined.aborted) abort()
  })
}

export class Blackbox {
  readonly #url: string
  readonly #headers: Record<string, string>
  readonly #timeout: number
  readonly #fetch: typeof globalThis.fetch
  constructor(options: Options) {
    const url = new URL(options.baseUrl)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/' ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    )
      throw new TypeError('Expected an HTTPS origin, or HTTP on loopback')
    if (Boolean(options.token) === Boolean(options.demo))
      throw new TypeError('Pass either token or demo: true')
    this.#url = url.origin + '/v1'
    this.#headers = options.token
      ? { Authorization: 'Bearer ' + options.token }
      : { 'X-Blackbox-Client': 'console' }
    this.#timeout = options.timeoutMs ?? 20_000
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
  }

  async #open(
    path: string,
    method = 'GET',
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
    stream = false,
    previewHash?: string,
  ) {
    const headers: Record<string, string> = {
      ...this.#headers,
      Accept: stream ? 'text/event-stream' : 'application/json',
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (key !== undefined) headers['Idempotency-Key'] = requestKey(key)
    if (previewHash !== undefined) {
      if (!/^[0-9a-f]{64}$/.test(previewHash)) throw new TypeError('Expected a preview fingerprint')
      headers['X-Blackbox-Preview'] = previewHash
    }
    const response = await this.#fetch(this.#url + path, {
      method,
      headers,
      redirect: 'error',
      credentials: 'omit',
      body:
        body === undefined
          ? undefined
          : JSON.stringify(body, (_field, value) => {
              if (typeof value === 'number' && !Number.isFinite(value))
                throw new TypeError('Expected finite numbers')
              return value
            }),
      signal: signal ?? (stream ? undefined : AbortSignal.timeout(this.#timeout)),
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => null)
      throw new BlackboxError(
        detail?.code ?? 'http_error',
        detail?.message ?? 'API request failed',
        response.status,
        response.headers.get('x-request-id'),
      )
    }
    return response
  }
  async #request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
    previewHash?: string,
  ): Promise<T> {
    return (await this.#open(path, method, body, key, signal, false, previewHash)).json()
  }
  me() {
    return this.#request<{
      subject: string
      tenant: string
      role: string
      agent: string | null
      mode: string
      version?: string
      target: string
      remote_model: string | null
      sso: boolean
    }>('/me')
  }
  runtimeCatalog() {
    return this.#request<RuntimeCatalog>('/runtime/catalog')
  }
  setRuntimeGrant(agent: string, revision: number, grant: Pick<RuntimeGrant,'tools'> & Partial<RuntimeGrant>) {
    return this.#request<RuntimeProfile>('/runtime/agents/' + resource(agent), 'PUT', {revision, grant})
  }
  inventory() {
    return this.#request<Stock[]>('/runtime/inventory')
  }
  previewSession(request: SessionRequest, signal?: AbortSignal) {
    return this.#request<SessionPreview>('/runtime/sessions/preview', 'POST', request, undefined, signal)
  }
  startSession(request: SessionRequest, { key, previewHash }: { key: string; previewHash?: string }) {
    return this.#request<AgentSession>('/runtime/sessions', 'POST', request, requestKey(key), undefined, previewHash)
  }
  getSession(id: string, signal?: AbortSignal) {
    return this.#request<AgentSession>('/runtime/sessions/' + resource(id), 'GET', undefined, undefined, signal)
  }
  sessions(filters: { status?: SessionStatus; agent?: string; source?: string; limit?: number; offset?: number } = {}) {
    const params = new URLSearchParams()
    for (const [name,value] of Object.entries(filters)) {
      if (value !== undefined) params.set(name, String(value))
    }
    return this.#request<SessionSummary[]>('/runtime/sessions?' + params)
  }
  sessionOperations(window: OpsWindow = '24h', {sandbox = false,signal}:{sandbox?:boolean; signal?:AbortSignal}={}) {
    const params = new URLSearchParams({window,sandbox:String(sandbox)})
    return this.#request<SessionOperations>('/runtime/operations?'+params,'GET',undefined,undefined,signal)
  }
  searchSessions(query: {q?: string; agent?: string; status?: SessionStatus; sandbox?: boolean; source?: string; target?: string; model?: Controller; created_from?:number; created_before?:number; limit?:number; before?: RunCursor} = {}, signal?:AbortSignal) {
    return this.#request<{items:SessionSummary[];next_cursor:RunCursor|null}>('/runtime/sessions/search','POST',query,undefined,signal)
  }
  sessionEvents(id: string) {
    return this.#request<AuditEvent[]>('/runtime/sessions/' + resource(id) + '/events')
  }
  propose(id: string, proposal: ProposalInput) {
    if (!/^[0-9a-f]{64}$/.test(proposal.turn)) throw new TypeError('A current turn is required')
    return this.#request<AgentSession>('/runtime/sessions/' + resource(id) + '/proposals', 'POST', proposal)
  }
  /** Schedule a read-only receipt check. Never retries the external action. */
  reconcileSession(id: string) {
    return this.#request<AgentSession>('/runtime/sessions/' + resource(id) + '/reconcile', 'POST')
  }
  cancelSession(id: string) {
    return this.#request<AgentSession>('/runtime/sessions/' + resource(id) + '/cancel', 'POST')
  }
  reviewSession(id: string, decision: 'approve' | 'reject', fingerprint: string, comment = '') {
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new TypeError('A reviewed fingerprint is required')
    return this.#request<AgentSession>('/runtime/sessions/' + resource(id) + '/decision', 'POST', {decision, fingerprint, comment})
  }
  async waitSession(id: string, {timeoutMs = 60_000, intervalMs = 400, signal}: {timeoutMs?: number; intervalMs?: number; signal?: AbortSignal} = {}) {
    if (timeoutMs <= 0 || intervalMs <= 0) throw new RangeError('Positive timeout and interval required')
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
    while (true) {
      combined.throwIfAborted()
      const state = await this.getSession(id, combined)
      if (!['queued','running','retrying'].includes(state.status)) return state
      await pause(intervalMs, combined)
    }
  }
  submit(tool: Tool, orderId: string, amountCents: number, options: SubmitOptions) {
    if (
      !Number.isSafeInteger(amountCents) ||
      amountCents < 0 ||
      amountCents > 1_000_000_000 ||
      (tool === 'payments.refund') !== amountCents > 0
    )
      throw new TypeError('Only refunds take positive integer cents')
    if (options.fault && options.fault !== 'none' && !options.sandbox)
      throw new TypeError('Faults require a sandbox')
    if (options.refundReference !== undefined && (tool !== 'payments.refund' || options.sandbox))
      throw new TypeError('Only live refunds accept a refund reference')
    return this.#request<Run>(
      '/runs',
      'POST',
      {
        refund_reference:
          options.refundReference === undefined ? undefined : resource(options.refundReference),
        intent: {
          tool,
          order_id: resource(orderId),
          amount_cents: amountCents,
          agent: resource(options.agent ?? 'refund-assistant'),
          reason: options.reason ?? 'Customer request',
        },
        sandbox: options.sandbox ?? false,
        fault: options.fault ?? 'none',
        model: options.model ?? 'local-v2',
      },
      requestKey(options.key),
    )
  }
  refund(orderId: string, amountCents: number, options: SubmitOptions) {
    return this.submit('payments.refund', orderId, amountCents, options)
  }
  resolveRefund(reference: string) {
    return this.#request<Run>('/refunds/resolve', 'POST', { refund_reference: resource(reference) })
  }
  lookup(orderId: string, options: SubmitOptions) {
    return this.submit('orders.lookup', orderId, 0, { reason: 'Query order status', ...options })
  }
  getRun(id: string, signal?: AbortSignal) {
    return this.#request<Run>('/runs/' + resource(id), 'GET', undefined, undefined, signal)
  }
  runs({ status, limit = 50, offset = 0 }: { status?: Status; limit?: number; offset?: number } = {}) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    if (status) query.set('status', status)
    return this.#request<Run[]>('/runs?' + query)
  }
  operations(window: OpsWindow = '24h', signal?: AbortSignal) {
    return this.#request<Operations>(
      '/operations?' + new URLSearchParams({ window }),
      'GET',
      undefined,
      undefined,
      signal,
    )
  }
  searchRuns(query: RunSearch = {}, signal?: AbortSignal) {
    if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 200))
      throw new RangeError('Expected a run page size between 1 and 200')
    return this.#request<RunPage>('/runs/search', 'POST', query, undefined, signal)
  }
  async wait(
    id: string,
    {
      timeoutMs = 60_000,
      intervalMs = 400,
      signal,
    }: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
  ) {
    if (timeoutMs <= 0 || intervalMs <= 0) throw new RangeError('Positive timeout and interval required')
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([deadline, signal]) : deadline
    while (true) {
      combined.throwIfAborted()
      const run = await this.getRun(id, combined)
      if (!['running', 'queued', 'retrying'].includes(run.status)) return run
      await pause(intervalMs, combined)
    }
  }
  cancel(id: string) {
    return this.#request<Run>('/runs/' + resource(id) + '/cancel', 'POST')
  }
  reconcile(id: string) {
    return this.#request<Run>('/runs/' + resource(id) + '/reconcile', 'POST')
  }
  previewOrder(source: string, scenario: OrderScenario) {
    return this.#request<OrderPreview>('/simulations/orders/' + resource(source) + '/preview', 'POST', scenarioBody(scenario))
  }
  forkOrder(source: string, scenario: OrderScenario, {key}: {key: string}) {
    return this.#request<BranchDetail>('/simulations/orders/' + resource(source), 'POST', scenarioBody(scenario), requestKey(key))
  }
  forkSession(source: string, scenario: SessionScenario, {key}: {key: string}) {
    return this.#request<BranchDetail>('/simulations/sessions/' + resource(source), 'POST', scenarioBody(scenario), requestKey(key))
  }
  branch(child: string, signal?: AbortSignal) {
    return this.#request<BranchDetail>('/simulations/' + resource(child), 'GET', undefined, undefined, signal)
  }
  branches(filters: BranchQuery = {}) {
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(filters)) {
      if (value !== undefined) params.set(name, String(value))
    }
    return this.#request<Branch[]>('/simulations?' + params)
  }
  async waitBranch(child: string, {timeoutMs=60_000, intervalMs=400, signal}: {timeoutMs?:number; intervalMs?:number; signal?:AbortSignal} = {}) {
    if (timeoutMs<=0 || intervalMs<=0) throw new RangeError('Positive timeout and interval required')
    const timeout=AbortSignal.timeout(timeoutMs)
    const combined=signal ? AbortSignal.any([timeout, signal]) : timeout
    while(true) {
      combined.throwIfAborted()
      const state=await this.branch(child,combined)
      if(!['queued','running','retrying'].includes(state.status)) return state
      await pause(intervalMs,combined)
    }
  }
  sessionDecisions(id: string) {
    return this.#request<DecisionSource>('/runtime/sessions/' + resource(id) + '/decisions')
  }
  previewBenchmark(spec: BenchmarkSpec) {
    return this.#request<BenchmarkPreview>('/runtime/benchmarks/preview', 'POST', benchmarkBody(spec))
  }
  startBenchmark(spec: BenchmarkSpec, { previewHash, key, allowRemote = false }: {
    previewHash: string; key: string; allowRemote?: boolean
  }) {
    if (typeof previewHash !== 'string' || !/^[0-9a-f]{64}$/.test(previewHash))
      throw new TypeError('Review and pin a benchmark preview')
    if (allowRemote !== (spec.mode === 'remote'))
      throw new TypeError('Explicit allowRemote must match the reviewed model mode')
    return this.#request<BenchmarkReport>('/runtime/benchmarks', 'POST', {
      spec: benchmarkBody(spec), preview_hash: previewHash, allow_remote: allowRemote,
    }, requestKey(key))
  }
  benchmarks({ limit = 20, offset = 0 }: { limit?: number; offset?: number } = {}) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    return this.#request<BenchmarkSummary[]>('/runtime/benchmarks?' + query)
  }
  benchmark(id: string, signal?: AbortSignal) {
    return this.#request<BenchmarkReport>('/runtime/benchmarks/' + resource(id), 'GET', undefined, undefined, signal)
  }
  runtimeReleases() {
    return this.#request<RuntimeReleases>('/runtime/releases')
  }
  benchmarkReleasePin(id: string, {maxAgeSeconds = 604800, minCases = 1}: {
    maxAgeSeconds?: number; minCases?: number
  } = {}) {
    if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 60 || maxAgeSeconds > 7776000 ||
        !Number.isInteger(minCases) || minCases < 1 || minCases > MAX_DECISION_POINTS)
      throw new TypeError('Invalid release age or decision count')
    return this.#request<RuntimeReleasePin>('/runtime/benchmarks/' + resource(id) + '/release-pin', 'POST', {
      max_age_seconds: maxAgeSeconds, min_cases: minCases,
    })
  }
  cancelBenchmark(id: string) {
    return this.#request<BenchmarkReport>('/runtime/benchmarks/' + resource(id) + '/cancel', 'POST')
  }
  async waitBenchmark(id: string, {timeoutMs = 360_000, intervalMs = 500, signal}: {timeoutMs?: number; intervalMs?: number; signal?: AbortSignal} = {}) {
    if (!Number.isFinite(timeoutMs) || !Number.isFinite(intervalMs) || timeoutMs <= 0 || intervalMs <= 0)
      throw new RangeError('Positive timeout and interval required')
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
    while (true) {
      combined.throwIfAborted()
      const state = await this.benchmark(id, combined)
      if (['completed', 'cancelled', 'failed'].includes(state.status)) return state
      await pause(intervalMs, combined)
    }
  }
  startExperiment(spec: RuntimeExperimentSpec, { key }: { key: string }) {
    if (!Array.isArray(spec.cases) || spec.cases.length < 1 || spec.cases.length > 8)
      throw new TypeError('Provide between one and eight historical scenarios')
    const cases = spec.cases.map(item => ({ ...scenarioBody(item), source: resource(item.source) }))
    return this.#request<RuntimeExperimentReport>('/runtime/experiments', 'POST', { ...spec, cases }, requestKey(key))
  }
  experiments({ limit = 20, offset = 0 }: { limit?: number; offset?: number } = {}) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    return this.#request<RuntimeExperimentSummary[]>('/runtime/experiments?' + query)
  }
  experiment(id: string, signal?: AbortSignal) {
    return this.#request<RuntimeExperimentReport>('/runtime/experiments/' + resource(id), 'GET', undefined, undefined, signal)
  }
  cancelExperiment(id: string) {
    return this.#request<RuntimeExperimentReport>('/runtime/experiments/' + resource(id) + '/cancel', 'POST')
  }
  async waitExperiment(id: string, {timeoutMs = 120_000, intervalMs = 500, signal}: {timeoutMs?: number; intervalMs?: number; signal?: AbortSignal} = {}) {
    if (!Number.isFinite(timeoutMs) || !Number.isFinite(intervalMs) || timeoutMs <= 0 || intervalMs <= 0)
      throw new RangeError('Positive timeout and interval required')
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
    while (true) {
      combined.throwIfAborted()
      const state = await this.experiment(id, combined)
      if (state.gate != null && state.report_hash) return state
      await pause(intervalMs, combined)
    }
  }
  replay(
    id: string,
    { key, fault = 'none', snapshotEvent }: { key: string; fault?: Fault; snapshotEvent?: SnapshotEvent },
  ) {
    return this.#request<Run>(
      '/runs/' + resource(id) + '/replay',
      'POST',
      { fault, ...observation(snapshotEvent) },
      requestKey(key),
    )
  }
  deliveries({
    state,
    before,
    limit = 100,
  }: { state?: Delivery['state']; before?: number; limit?: number } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new RangeError('Invalid page size')
    const query = new URLSearchParams({ limit: String(limit) })
    if (state !== undefined) {
      if (!['pending', 'sending', 'dead', 'delivered'].includes(state))
        throw new TypeError('Invalid delivery state')
      query.set('state', state)
    }
    if (before !== undefined) {
      if (!Number.isSafeInteger(before) || before < 1) throw new RangeError('Invalid delivery cursor')
      query.set('before', String(before))
    }
    return this.#request<Delivery[]>('/deliveries?' + query)
  }
  retryDelivery(id: string) {
    return this.#request<Delivery>('/deliveries/' + resource(id) + '/retry', 'POST')
  }
  approvals(state = 'pending') {
    return this.#request<Approval[]>('/approvals?' + new URLSearchParams({ state }))
  }
  evidence(id: string) {
    return this.#request<Approval>('/approvals/' + resource(id))
  }
  decide(id: string, decision: 'approve' | 'reject', fingerprint: string, comment = '') {
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new TypeError('A reviewed fingerprint is required')
    return this.#request<Run>('/approvals/' + resource(id) + '/decision', 'POST', {
      decision,
      fingerprint,
      comment,
    })
  }
  refundBudget() {
    return this.#request<BudgetReport>('/refund-budget')
  }
  policy() {
    return this.#request<{ revision: number; policy: Policy }>('/policy')
  }
  previewPolicy(policy: Policy, revision: number, limit = 50) {
    return this.#request<PolicyImpact>('/policy/preview', 'POST', { policy, revision, limit })
  }
  updatePolicy(policy: Policy, revision: number, expectedHash?: string) {
    return this.#request<{ revision: number; policy: Policy }>('/policy', 'PUT', {
      policy,
      revision,
      expected_hash: expectedHash,
    })
  }
  events({
    runId,
    after = 0,
    limit = 100,
    through,
    descending,
    search,
  }: {
    runId?: string
    after?: number
    limit?: number
    through?: number
    descending?: boolean
    search?: string
  } = {}) {
    const query = new URLSearchParams({ after: String(after), limit: String(limit) })
    if (through !== undefined) query.set('through', String(through))
    if (descending) query.set('descending', 'true')
    if (search) query.set('q', search)
    if (runId) query.set('run_id', resource(runId))
    return this.#request<AuditEvent[]>('/events?' + query)
  }
  async *history({ runId, after = 0 }: { runId?: string; after?: number } = {}): AsyncGenerator<AuditEvent> {
    const [latest] = await this.events({ runId, after, descending: true, limit: 1 })
    if (!latest) return
    const through = latest.sequence
    while (after < through) {
      const page = await this.events({ runId, after, through, limit: 200 })
      if (!page.length)
        throw new BlackboxError('truncated_events', 'Event history did not reach the captured sequence')
      for (const event of page) {
        if (
          !Number.isSafeInteger(event.sequence) ||
          event.sequence <= after ||
          event.sequence > through ||
          (runId && event.run_id !== runId)
        )
          throw new BlackboxError('invalid_events', 'Event cursor or run did not match')
        after = event.sequence
        yield event
      }
    }
  }
  async *stream({
    after = 0,
    signal,
  }: { after?: number; signal?: AbortSignal } = {}): AsyncGenerator<AuditEvent> {
    const response = await this.#open(
      '/events/stream?' + new URLSearchParams({ after: String(after) }),
      'GET',
      undefined,
      undefined,
      signal,
      true,
    )
    if (!response.body) throw new BlackboxError('empty_stream', 'No stream returned')
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) return
        buffer += chunk.value
        const messages = buffer.split(/\r?\n\r?\n/)
        buffer = messages.pop() ?? ''
        for (const item of messages) {
          if (/^event: revoked$/m.test(item)) throw new BlackboxError('revoked', 'Session revoked', 401)
          const data = item.match(/^data: (.+)$/m)
          if (data && /^event: audit$/m.test(item)) yield JSON.parse(data[1])
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  }
  async verifyAudit(event?: SnapshotEvent) {
    const pin = observation(event).snapshot_event
    const query = pin ? '?'+new URLSearchParams({ sequence: String(pin.sequence), event_hash: pin.hash }) : ''
    const result = await this.#request<{ valid: boolean; checked: number; hash?: string; first_invalid: number | null; matched_event?: SnapshotEvent }>(
      '/audit/verify'+query,
    )
    if (pin && result.valid && (result.matched_event?.sequence !== pin.sequence || result.matched_event.hash !== pin.hash))
      throw new BlackboxError('audit.event_unverified', 'The server did not confirm this event')
    return result
  }
  caseFromRun(
    runId: string,
    {
      snapshotEvent,
      ...fields
    }: { title: string; reason: string; expected: Verdict; agent?: string; snapshotEvent?: SnapshotEvent },
  ) {
    return this.#request<TestCase>('/evaluation-suite/from-run', 'POST', {
      ...fields,
      ...observation(snapshotEvent),
      run_id: resource(runId),
    })
  }
  createSuite(name: string, cases: TestCase[], { key }: { key: string }) {
    return this.#request<SavedSuite>('/suites', 'POST', { name, cases }, requestKey(key))
  }
  reviseSuite(id: string, cases: TestCase[], { key, parent }: { key: string; parent: number }) {
    return this.#request<SavedSuite>(
      '/suites/' + resource(id) + '/revisions',
      'POST',
      { parent, cases },
      requestKey(key),
    )
  }
  savedSuite(id: string, revision?: number) {
    const query = revision === undefined ? '' : '?' + new URLSearchParams({ revision: String(revision) })
    return this.#request<SavedSuite>('/suites/' + resource(id) + query)
  }
  suites({ id, limit = 25, before }: { id?: string; limit?: number; before?: number } = {}) {
    const path = id === undefined ? '/suites' : '/suites/' + resource(id) + '/revisions'
    const query = new URLSearchParams({ limit: String(limit) })
    if (before !== undefined) query.set('before', String(before))
    return this.#request<SuiteSummary[]>(path + '?' + query)
  }
  evaluate({
    key,
    baseline = 'local-v1',
    candidate = 'local-v2',
    cases,
    suiteRef,
    policy,
  }: {
    key: string
    baseline?: Model
    candidate?: Model
    cases?: TestCase[]
    suiteRef?: SuiteRef
    policy?: Policy
  }) {
    if (cases !== undefined && suiteRef !== undefined)
      throw new TypeError('Choose a saved revision or inline cases')
    return this.#request<Comparison>(
      '/evaluations',
      'POST',
      { baseline, candidate, cases, suite_ref: suiteRef, policy },
      requestKey(key),
    )
  }
  evaluationSuite() {
    return this.#request<{ models: Record<string, string>; cases: TestCase[]; policy: Policy }>(
      '/evaluation-suite',
    )
  }
  gate(id: string, criteria: ReleaseCriteria = {}) {
    return this.#request<GateResult>('/evaluations/' + resource(id) + '/gate', 'POST', criteria)
  }
  modelRelease() {
    return this.#request<ReleaseStatus>('/model-release')
  }
  releasePin(id: string, policy: ReleasePolicy = {}) {
    return this.#request<ReleasePin>('/evaluations/' + resource(id) + '/release-pin', 'POST', policy)
  }
  cancelEvaluation(id: string) {
    return this.#request<Comparison>('/evaluations/' + resource(id) + '/cancel', 'POST')
  }
  evaluation(id: string) {
    return this.#request<Comparison>('/evaluations/' + resource(id))
  }
}
