/** Agent Runtime wire contracts. No tool or provider credentials cross this API. */
export type Scalar = string | number | boolean
export type Values = Record<string, Scalar>
export type Controller = 'local-v1' | 'local-v2' | 'remote' | 'sdk'
export type SessionStatus =
  | 'queued'
  | 'running'
  | 'retrying'
  | 'awaiting_input'
  | 'awaiting_approval'
  | 'needs_reconciliation'
  | 'succeeded'
  | 'failed'
  | 'rejected'
  | 'expired'
  | 'blocked'
  | 'cancelled'
export type SessionStep = 'plan' | 'invoke' | 'approval' | 'apply' | 'verify' | 'done'
export type Port = {
  kind: 'string' | 'integer' | 'boolean' | 'session_id'
  minimum: number | null
  maximum: number | null
  choices: string[]
  source: string | null
  field: string | null
}
export type Manifest = {
  name: string
  version: number
  description: string
  units: number
  inputs: Record<string, Port>
  outputs: Record<string, Port>
  driver: 'native' | 'https' | 'mcp' | 'https-action'
  effect: 'read' | 'write'
}
export type CatalogItem = {
  manifest: Manifest
  fingerprint: string
  input_schema: Record<string, unknown>
  output_schema: Record<string, unknown>
}
export type RuntimeGrant = {
  enabled: boolean
  tools: string[]
  action_pins?: Record<string, string>
  max_steps: number
  max_units: number
  timeout_seconds: number
  max_reservation: number
  allow_remote: boolean
  allow_sdk: boolean
}
export type RuntimeProfile = { agent: string; revision: number; grant: RuntimeGrant }
export type RuntimeCatalog = {
  tools: CatalogItem[]
  profiles: RuntimeProfile[]
  remote_model: string | null
  suspended: boolean
}
export type SessionRequest = {
  agent: string
  target: string
  inputs: Values
  objective: string
  observations?: string[]
  model?: Controller
  max_steps?: number | null
  max_units?: number | null
  timeout_seconds?: number | null
}
export type ProposalInput = { turn: string; tool: string; arguments: Values; rationale: string }
export type Candidate = { tool: string; arguments: Values; units: number; effect: 'read' | 'write' }
export type ToolCall = {
  tool: string
  arguments: Values
  rationale: string
  units: number
  created_at: number
  usage: {
    model: string
    input_tokens: number | null
    output_tokens: number | null
    estimated_cost_usd: number | null
  } | null
}
export type Observation = ToolCall & { output: Values; finished_at: number }
export type SessionReview = {
  fingerprint: string
  expires_at: number
  state: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'invalidated'
  reviewer: string | null
  comment: string | null
  decided_at: number | null
}
export type SessionSummary = {
  id: string
  agent: string
  target: string
  model: Controller
  objective: string
  submitter: string
  status: SessionStatus
  step: SessionStep
  created_at: number
  updated_at: number
  deadline: number
  finished_at: number | null
  error: string | null
  count: number
  spent: number
  retries: number
  source: string | null
  sandbox: boolean
}
export type AgentSession = SessionSummary & {
  request: Required<SessionRequest>
  binding: {
    profile: RuntimeProfile
    tools: Manifest[]
    limits: { steps: number; units: number; seconds: number }
    routing: string
    algorithm: string
  }
  fingerprint: string
  history: Observation[]
  pending: ToolCall | null
  review: SessionReview | null
  turn: string | null
  candidates: Candidate[]
  result: Values | null
  events: number[]
  recoveries: number
  model_calls: number
}
export type PreviewWarning = 'runtime.step_limit' | 'runtime.unit_limit' | 'runtime.quantity_limit'
export type SessionPreview = Pick<AgentSession, 'request' | 'binding' | 'fingerprint' | 'candidates'> & {
  required: string[]
  minimum_units: number
  requires_approval: boolean
  remote_model: string | null
  external_reads: string[]
  external_writes: string[]
  warnings: PreviewWarning[]
}
export type Stock = {
  sku: string
  name: string
  warehouse: string
  weight_grams: number
  available: number
  version: number
}
