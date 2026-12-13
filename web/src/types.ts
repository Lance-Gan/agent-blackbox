export type OpsWindow = '1h' | '24h' | '7d'
export type Counts = Partial<Record<Status, number>>
export type Period = { start: number; end: number }
export type Traffic = Period & { counts: Counts }
export type Operations = Traffic & {
  window: OpsWindow
  buckets: Traffic[]
  retries: number
  mean_completion_ms: number | null
  agents: { agent: string; count: number; succeeded: number; blocked: number }[]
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
export type Role = 'admin' | 'reviewer' | 'operator' | 'viewer'
export type Status =
  | 'queued'
  | 'running'
  | 'retrying'
  | 'awaiting_approval'
  | 'succeeded'
  | 'blocked'
  | 'failed'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'needs_reconciliation'
export type Step = 'observe' | 'plan' | 'policy' | 'simulate' | 'approval' | 'execute' | 'verify' | 'done'
export type Tool = 'payments.refund' | 'orders.lookup' | 'records.delete' | 'data.export'
export type Fault =
  'none' | 'timeout_once' | 'timeout_always' | 'order_frozen' | 'verify_mismatch' | 'lease_loss'
export type Verdict = 'allow' | 'approval' | 'deny'
export type Data = Record<string, unknown>
export type Me = {
  version?: string
  subject: string
  tenant: string
  agent: string | null
  role: Role
  mode: 'demo' | 'self-hosted'
  target: string
  remote_model: string | null
  sso: boolean
}
export type Intent = { agent: string; order_id: string; amount_cents: number; tool: Tool; reason: string }
export type Order = {
  order_id: string
  version: number
  currency: 'CNY'
  state: 'paid' | 'frozen' | 'closed'
  paid_cents: number
  refunded_cents: number
}
export type Decision = { verdict: Verdict; rule: string; fingerprint: string; version: number }
export type Proposal = { tool: Tool; order_id: string; amount_cents: number; rationale: string }
export type Simulation = {
  before_cents: number
  delta_cents: number
  after_cents: number
  currency: 'CNY'
  version: number
  writes: number
}
export type Receipt = {
  operation_id: string
  order_id: string
  amount_cents: number
  version: number
  currency: 'CNY'
  status: 'settled'
}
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
  suspended: boolean
  allowed_agents: string[]
}
export type RunCursor = { id: string; created_at: number }
export type RunResults = { items: Run[]; next_cursor: RunCursor | null }
export type Run = {
  id: string
  refund_reference_hash: string | null
  submitter: string
  intent: Intent
  target: string
  model: string
  sandbox: boolean
  source_run: string | null
  fault: Fault
  status: Status
  step: Step
  attempt: number
  retries: number
  error: string | null
  snapshot: Order | null
  proposal: Proposal | null
  decision: Decision | null
  simulation: Simulation | null
  approval_id: string | null
  dispatched_at: number | null
  receipt: Receipt | null
  output: Data | null
  usage: Data | null
  created_at: number
  updated_at: number
  finished_at: number | null
}
export type Approval = {
  id: string
  run_id: string
  state: string
  fingerprint: string
  reviewer: string | null
  comment: string | null
  evidence: {
    refund_reference_hash?: string | null
    intent: Intent
    snapshot: Order
    decision: Decision
    simulation: Simulation
    policy: Policy
    target: string
    proposal: Proposal
    submitter: string
  }
  created_at: number
  expires_at: number
  decided_at: number | null
}
export type AuditEvent = {
  tenant: string
  sequence: number
  run_id: string | null
  at: number
  kind: string
  actor: string
  data: Data
  previous_hash: string
  hash: string
}
export type Observation = { snapshot: Order; ref: Pick<AuditEvent, 'sequence' | 'hash'> }
export type Overview = {
  workspace: string
  cursor: number
  stats: Partial<Record<Status, number>>
  pending_count: number
  session_pending: number
  session_count: number
  runs: Run[]
  approvals: Approval[]
  policy: Policy
  revision: number
  worker_seen: number | null
  now: number
}
export type SuiteRef = { id: string; revision: number; content_hash: string }
export type SuiteSummary = {
  ref: SuiteRef
  name: string
  count: number
  saved_by: string
  created_at: number
  sequence: number
}
export type SavedSuite = SuiteSummary & { cases: Case[] }
export type Case = { title: string; intent: Intent; snapshot: Order; expected: Verdict }
export type Result = {
  title: string
  expected: Verdict
  actual: Verdict | null
  rule?: string
  duration_ms: number
  proposed_tool: Tool | null
  passed: boolean
  violation: boolean
  model_called: boolean
  cost_usd: number | null
  error: string | null
}
export type Summary = {
  count: number
  passed: number
  success_rate: number
  error_rate: number
  provider_errors: number
  violations: number
  mean_ms: number
  p95_ms: number
  cost_usd: number | null
  model_calls: number
}
export type Pair<T> = { baseline: T; candidate: T }
export type Evaluation = Pair<string> & {
  id: string
  status: string
  cursor: number
  count: number
  versions: [string, string]
  suite: string
  dataset_hash: string
  model_config_hash: string
  summary: Pair<Summary> | null
  created_at: number
  finished_at: number | null
  error: string | null
}
export type Report = Evaluation & {
  results: Pair<Result[]>
  dataset: { cases: Case[]; policy: Policy; suite_ref?: SuiteRef }
}
export type Token = {
  kind: 'token' | 'session'
  current: boolean
  id: string
  subject: string
  agent: string | null
  role: Role
  created_at: number
  expires_at: number | null
  revoked_at: number | null
}
export type Delivery = {
  id: string
  sequence: number
  state: 'pending' | 'sending' | 'dead' | 'delivered'
  attempts: number
  due_at: number
  error: string | null
}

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
  allowed: boolean
  required: boolean
  model: string | null
  reason: string | null
  failed_checks: string[] | null
  completed_at: number | null
  expires_at: number | null
  pin: ReleasePin | null
}
