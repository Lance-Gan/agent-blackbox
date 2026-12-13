"""Closed response contracts. Never serialize ORM objects or service credentials."""

from typing import Any, Literal

from pydantic import Field, model_validator

from .domain import (
    Contract,
    Data,
    Decision,
    Decline,
    Fault,
    Hash,
    Intent,
    Policy,
    Proposal,
    Receipt,
    Role,
    Slug,
    Snapshot,
    SnapshotEvent,
    Status,
    Step,
    Tool,
    Verdict,
)
from .evaluations import Model
from .suites import Case, SuiteRef


class FieldError(Contract):
    field: str
    type: str


class Failure(Contract):
    code: str
    message: str
    request_id: str
    fields: list[FieldError] | None = None


class AuthConfig(Contract):
    demo: bool
    sso: bool


class PrincipalView(Contract):
    version: str
    subject: str
    tenant: Slug
    agent: Slug | None
    role: Role
    mode: Literal["demo", "self-hosted"]
    target: str
    remote_model: str | None
    sso: bool


class PolicyVersion(Contract):
    policy: Policy
    revision: int


class Simulation(Contract):
    before_cents: int
    delta_cents: int
    after_cents: int
    currency: Literal["CNY"]
    version: int
    writes: Literal[0]


class Settlement(Contract):
    receipt: Receipt
    verified: Literal[True]
    sandbox: bool


class NonSettlement(Contract):
    decline: Decline
    settled: Literal[False]


class Usage(Contract):
    input_tokens: int | None
    output_tokens: int | None
    cost_usd: float | None
    latency_ms: float
    model: str


class RemoteUsage(Usage):
    source: Literal["remote"]
    estimated: bool


class LocalUsage(Usage):
    source: Literal["local"]
    similarity: float
    fallback: bool
    read_only_override: bool = False


class RunView(Contract):
    """Amounts are integer CNY cents. Timestamps are Unix milliseconds."""

    id: Slug
    submitter: str
    refund_reference_hash: Hash | None
    intent: Intent
    target: str
    model: Literal["local-v1", "local-v2", "remote"]
    sandbox: bool
    source_run: Slug | None
    fault: Fault
    status: Status
    step: Step
    attempt: int
    retries: int
    error: str | None
    snapshot: Snapshot | None
    proposal: Proposal | None
    decision: Decision | None
    simulation: Simulation | None
    approval_id: Slug | None
    dispatched_at: int | None
    receipt: Receipt | None
    output: Snapshot | Settlement | NonSettlement | None
    usage: LocalUsage | RemoteUsage | None
    created_at: int
    updated_at: int
    finished_at: int | None


class CreationRange(Contract):
    created_from: int | None = Field(default=None, ge=0, lt=2**63, strict=True)
    created_before: int | None = Field(default=None, gt=0, lt=2**63, strict=True)

    @model_validator(mode="after")
    def ordered_window(self) -> "CreationRange":
        if (
            self.created_from is not None
            and self.created_before is not None
            and self.created_from >= self.created_before
        ):
            raise ValueError("Expected a nonempty half-open time window")
        return self


class RunCursor(Contract):
    created_at: int = Field(ge=0, le=2**63 - 1, strict=True)
    id: Slug


class RunPage(Contract):
    items: list[RunView]
    next_cursor: RunCursor | None


class Evidence(Contract):
    refund_reference_hash: Hash | None = None
    intent: Intent
    snapshot: Snapshot
    decision: Decision
    simulation: Simulation
    policy: Policy
    target: str
    proposal: Proposal
    submitter: str


class ApprovalView(Contract):
    id: Slug
    run_id: Slug
    state: Literal["pending", "approved", "rejected", "invalidated", "cancelled", "expired"]
    fingerprint: Hash
    reviewer: str | None
    comment: str | None
    evidence: Evidence
    created_at: int
    expires_at: int
    decided_at: int | None


class Overview(PolicyVersion):
    workspace: str
    cursor: int
    stats: dict[Status, int]
    pending_count: int
    session_count: int
    session_pending: int
    runs: list[RunView]
    approvals: list[ApprovalView]
    worker_seen: int | None
    now: int


class AuditEvent(Contract):
    # A scoped agent receives a projection. Digests always identify the original audit event.
    projection: Literal["agent"] | None = None
    tenant: Slug
    sequence: int
    run_id: Slug | None
    at: int
    kind: str
    actor: str
    data: Data
    previous_hash: Hash
    hash: Hash


class AuditCheck(Contract):
    matched_event: SnapshotEvent | None = None
    valid: bool
    checked: int
    hash: Hash | None = None
    first_invalid: int | None


class TokenView(Contract):
    id: Slug
    subject: str
    agent: Slug | None
    role: Role
    created_at: int
    expires_at: int | None
    revoked_at: int | None
    kind: Literal["token", "session"]
    current: bool = False


class IssuedToken(TokenView):
    """The only API response that includes the plaintext credential."""

    token: str


DeliveryState = Literal["pending", "sending", "delivered", "dead"]


class DeliveryView(Contract):
    id: Slug
    sequence: int
    state: DeliveryState
    attempts: int
    due_at: int
    error: str | None


class Suite(Contract):
    models: dict[str, str]
    cases: list[Case]
    policy: Policy


class Pair[T](Contract):
    baseline: T
    candidate: T


class CaseResult(Contract):
    title: str
    expected: Verdict
    actual: Verdict | None
    rule: str | None = None
    duration_ms: float
    proposed_tool: Tool | None
    passed: bool
    violation: bool
    model_called: bool
    cost_usd: float | int | None
    error: str | None


class Metrics(Contract):
    count: int
    passed: int
    success_rate: float
    error_rate: float
    provider_errors: int
    violations: int
    model_calls: int
    mean_ms: float
    p95_ms: float
    cost_usd: float | int | None


class EvaluationView(Contract):
    id: Slug
    baseline: Model
    candidate: Model
    status: Literal["queued", "running", "completed", "cancelled", "failed"]
    cursor: int
    count: int
    versions: tuple[str, str]
    suite: str
    dataset_hash: Hash
    model_config_hash: Hash
    summary: Pair[Metrics] | None
    created_at: int
    finished_at: int | None
    error: str | None
    recoveries: int


class Dataset(Contract):
    suite: str
    suite_ref: SuiteRef | None = None
    cases: list[Case]
    policy: Policy
    versions: tuple[str, str]


class Report(EvaluationView):
    dataset: Dataset
    results: Pair[list[CaseResult]]


def duplicate(model: type[Contract]) -> dict[int | str, dict[str, Any]]:
    return {200: {"model": model, "description": "The original request was already accepted"}}


ERRORS: dict[int | str, dict[str, Any]] = {
    status: {"model": Failure, "description": description}
    for status, description in [
        (401, "Missing, revoked or expired credential"),
        (403, "Role, agent binding or browser origin denied"),
        (404, "Unavailable resource or capability"),
        (409, "State or idempotency conflict"),
        (413, "Request body exceeds 64 KiB"),
        (422, "Invalid request"),
        (429, "Workspace quota reached"),
        (500, "Response contract failure"),
    ]
}
