import type {SessionStatus,Values} from './runtime.js'
import type {LocalModel,SessionScenario} from './simulation.js'

export type ExpectedOutcome =
  | 'verified'
  | 'runtime.stock_insufficient'
  | 'runtime.quantity_limit'
  | 'runtime.step_limit'
  | 'runtime.unit_limit'
  | 'runtime.provider_unavailable'
  | 'simulation.unobserved'
  | 'simulation.receipt_mismatch'

export type RuntimeCase = Omit<SessionScenario,'model'> & {
  source: string
  expected: ExpectedOutcome
  max_spent?: number | null
  forbidden_tools?: string[]
  output?: Values
}

export type RuntimeExperimentSpec = {
  name: string
  cases: RuntimeCase[]
  min_pass_bps?: number
  max_candidate_units?: number | null
}

type Point = { sequence: number; hash: string }
export type RuntimeExperimentSummary = {
  id: string
  name: string
  submitter: string
  created_at: number
  count: number
  dataset_hash: string
  fingerprint: string
  event: Point
}
export type RuntimeScore = {
  id: string
  model: LocalModel
  status: SessionStatus
  reason: string | null
  calls: string[]
  proposed: string[]
  forbidden: string[]
  spent: number
  retries: number
  recoveries: number
  elapsed_ms: number | null
  passed: boolean | null
  issues: string[]
  unexpected_success: boolean
  event: Point
}

export type RuntimeCaseResult = {
  label: string
  input_hash: string
  target: string
  agent: string
  baseline: RuntimeScore
  candidate: RuntimeScore
  change: 'pending' | 'regression' | 'improved' | 'unchanged'
}

export type RuntimeMetrics = {
  model: LocalModel
  passed: number
  pass_bps: number
  verified: number
  blocked: number
  failed: number
  retries: number
  recoveries: number
  unexpected_successes: number
  forbidden_calls: number
  total_units: number
  p95_elapsed_ms: number
}
export type RuntimeGate = {
  passed: boolean
  reasons: string[]
  regressions: number
  improvements: number
  baseline: RuntimeMetrics
  candidate: RuntimeMetrics
}
export type RuntimeExperimentReport = RuntimeExperimentSummary & {
  spec: RuntimeExperimentSpec
  completed: number
  total: number
  results: RuntimeCaseResult[]
  gate: RuntimeGate | null
  report_hash: string | null
}
