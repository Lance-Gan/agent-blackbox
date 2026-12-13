import type { SessionStatus, Values } from "./runtime.js";

export type BranchKind = "order" | "session";
export type LocalModel = "local-v1" | "local-v2";
export type SimulationFault =
  "none" | "timeout_once" | "timeout_always" | "verify_mismatch" | "lease_loss";
export type Limits = { auto_limit_cents: number; hard_limit_cents: number };
export type Scenario = {
  label: string;
  revision: number;
  event: { sequence: number; hash: string };
  model?: LocalModel;
};
export type OrderScenario = Scenario & {
  thresholds?: Limits | null;
  agent_grant?: {
    allow_refunds?: boolean;
    auto_limit_cents?: number | null;
    hard_limit_cents?: number | null;
  } | null;
  fault?: SimulationFault | "order_frozen";
};
export type SessionScenario = Scenario & {
  max_steps?: number | null;
  max_units?: number | null;
  available?: number | null;
  fault?: SimulationFault;
};
export type PreviewDecision = {
  revision: number;
  limits: Limits;
  policy_hash: string;
  proposal: string;
  verdict: "allow" | "approval" | "deny";
  rule: string;
  impact: {
    before_cents: number;
    delta_cents: number;
    after_cents: number;
    version: number;
    currency: string;
    writes: 0;
  } | null;
};
export type OrderPreview = {
  baseline: PreviewDecision;
  candidate: PreviewDecision;
  snapshot: {
    order_id: string;
    version: number;
    paid_cents: number;
    refunded_cents: number;
    currency: string;
    state: string;
  };
  input_hash: string;
  writes: 0;
};
export type BranchInfo = {
  id: string;
  kind: BranchKind;
  root: string;
  source: string;
  depth: number;
  event: { sequence: number; hash: string };
  label: string;
  model: LocalModel;
  fault: SimulationFault | "order_frozen";
  revision: number;
  fingerprint: string;
  input_hash: string;
  created_at: number;
};
export type Branch = BranchInfo & {
  agent: string;
  subject: string;
  target: string;
  resource: string;
  status: SessionStatus | "needs_reconciliation";
  reason: string | null;
  verdict: PreviewDecision["verdict"] | null;
  proposal: string | null;
  verified: boolean;
  finished_at: number | null;
  retries: number;
  recoveries: number;
  calls: string[];
  units: number | null;
  limits: Record<string, number>;
  result: Values | null;
};
export type BranchDetail = Branch & {
  configuration: Record<string, unknown>;
  has_snapshot: boolean;
};
export type BranchQuery = {
  kind?: BranchKind;
  source?: string;
  root?: string;
  limit?: number;
  offset?: number;
};
