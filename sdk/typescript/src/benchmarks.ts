/** Historical next-tool selection, scored without invoking any of the tools. */
import type { Candidate } from "./runtime.js";

type Point = { sequence: number; hash: string };
export type BenchmarkMode = "local" | "remote";
export type DecisionCase = {
  source: string;
  event: Point;
  expected: string;
  forbidden?: string[];
};
export type BenchmarkSpec = {
  name: string;
  mode?: BenchmarkMode;
  cases: DecisionCase[];
  min_pass_bps?: number;
  max_tokens?: number | null;
  max_cost_microusd?: number | null;
  max_p95_ms?: number | null;
};
export type DecisionPoint = {
  source: string;
  event: Point;
  at: number;
  agent: string;
  target: string;
  sandbox: boolean;
  grant_revision: number;
  source_fingerprint: string;
  original: string;
  options: (Candidate & { blocked: string | null })[];
  observed: string[];
  context_hash: string;
};
export type ModelRoute = {
  baseline: string;
  candidate: string;
  fingerprint: string;
  rates: Record<"baseline" | "candidate", [number, number]> | null;
};
export type DecisionScope = {
  fingerprint: string;
  tools: string[];
  observations: string[];
};
export type DecisionSource = {
  /** Label coverage hint only. Older servers omit it. */
  scope?: DecisionScope | null;
  id: string;
  local: ModelRoute;
  remote: ModelRoute | null;
  points: DecisionPoint[];
};
export type BenchmarkPreview = {
  spec: BenchmarkSpec;
  route: ModelRoute;
  samples: DecisionPoint[];
  requests: Record<string, unknown>[];
  dataset_hash: string;
  preview_hash: string;
  model_requests: number;
};
export type Prediction = {
  sample: number;
  side: "baseline" | "candidate";
  model: string;
  choice: string | null;
  error: string | null;
  violation: string | null;
  passed: boolean;
  elapsed_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  estimated_cost_usd: number | null;
};
export type DecisionPerformance = {
  model: string;
  passed: number;
  pass_bps: number;
  errors: number;
  violations: number;
  stopped: number;
  p95_ms: number;
  total_tokens: number | null;
  estimated_cost_usd: number | null;
};
export type BenchmarkGate = {
  passed: boolean;
  reasons: string[];
  baseline: DecisionPerformance;
  candidate: DecisionPerformance;
  regressions: number;
  improvements: number;
  disagreements: number;
};
export type BenchmarkStatus =
  "queued" | "running" | "sending" | "completed" | "cancelled" | "failed";
export type BenchmarkSummary = {
  id: string;
  name: string;
  submitter: string;
  mode: BenchmarkMode;
  baseline: string;
  candidate: string;
  total: number;
  completed: number;
  status: BenchmarkStatus;
  passed: boolean | null;
  error: string | null;
  created_at: number;
  finished_at: number | null;
};
export type BenchmarkReport = BenchmarkSummary & {
  preview: BenchmarkPreview;
  predictions: Prediction[];
  gate: BenchmarkGate | null;
  recoveries: number;
  event: Point;
  report_hash: string | null;
};

type ReleaseScope = {
  benchmark_id: string;
  agent: string;
  target: string;
  observations: string[];
};
export type RuntimeReleasePin = ReleaseScope & {
  event_hash: string;
  dataset_hash: string;
  report_hash: string;
  scope_hash: string;
  max_age_seconds: number;
  min_cases: number;
};
export type RuntimeReleases = {
  state: "unconfigured" | "open" | "pending" | "approved" | "partial" | "blocked";
  model: string | null;
  required: boolean;
  entries: (ReleaseScope & {
    expires_at: number | null;
    allowed: boolean;
    reason: string | null;
  })[];
};
