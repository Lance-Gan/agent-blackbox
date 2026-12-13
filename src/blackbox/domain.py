"""Closed contracts shared by the API, policy engine, worker and connectors."""

import hashlib
import json
import re
import time
import uuid
from enum import StrEnum
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Data = dict[str, Any]
Hash = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Slug = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")]
IdempotencyKey = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$")]
Money = Annotated[int, Field(ge=0, le=1_000_000_000, strict=True)]


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def canonical(data: object) -> str:
    return json.dumps(
        data, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False
    )


def digest(data: object) -> str:
    return hashlib.sha256(canonical(data).encode()).hexdigest()


def reference_hash(tenant: str, reference: str) -> str:
    """Stable across submitting identities, distinct across workspaces."""
    if not isinstance(reference, str) or not re.fullmatch(
        r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}", reference
    ):
        raise Problem("refund_reference_invalid", "Invalid refund reference", 422)
    return digest(["refund-reference-v1", tenant, reference])


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def scrub(value: str) -> str:
    """Minimize accidental PII in free-text fields before persistence."""
    value = re.sub(
        r"(?i)(?:bearer\s+|(?:password|token|api[_-]?key)\s*[=:]\s*)\S+", "[redacted]", value
    )
    value = re.sub(r"(?i)\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b", "[email]", value)
    value = re.sub(r"(?<!\d)(?:\d[ -]?){11,19}(?!\d)", "[number]", value)
    return "".join(c for c in value if c.isprintable()).strip()


class Problem(Exception):
    def __init__(self, code: str, message: str, status: int = 409):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, frozen=True)


class Role(StrEnum):
    VIEWER = "viewer"
    OPERATOR = "operator"
    REVIEWER = "reviewer"
    ADMIN = "admin"


class Actor(Contract):
    tenant: Slug
    subject: str
    role: Role
    # Machine identities may be scoped to one registered agent.
    agent: Slug | None = None
    credential: str | None = None

    def require(self, *allowed: Role) -> None:
        if self.role not in (*allowed, Role.ADMIN):
            raise Problem("forbidden", "Role does not permit this operation", 403)


class Status(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    WAITING = "awaiting_approval"
    RETRY = "retrying"
    SUCCEEDED = "succeeded"
    REJECTED = "rejected"
    BLOCKED = "blocked"
    FAILED = "failed"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    REVIEW = "needs_reconciliation"


RUNNABLE = (Status.QUEUED, Status.RUNNING, Status.RETRY)
FINAL = (
    Status.SUCCEEDED,
    Status.REJECTED,
    Status.BLOCKED,
    Status.FAILED,
    Status.CANCELLED,
    Status.EXPIRED,
)


class Step(StrEnum):
    OBSERVE = "observe"
    PLAN = "plan"
    POLICY = "policy"
    SIMULATE = "simulate"
    APPROVAL = "approval"
    EXECUTE = "execute"
    VERIFY = "verify"
    DONE = "done"


class Tool(StrEnum):
    REFUND = "payments.refund"
    LOOKUP = "orders.lookup"
    DELETE = "records.delete"
    EXPORT = "data.export"


class Verdict(StrEnum):
    ALLOW = "allow"
    APPROVAL = "approval"
    DENY = "deny"


class Intent(Contract):
    order_id: Slug
    amount_cents: Money = 0
    tool: Tool = Tool.REFUND
    agent: Slug = "refund-assistant"
    reason: str = Field(default="Customer request", min_length=1, max_length=300)

    @model_validator(mode="after")
    def valid_amount(self) -> Self:
        if (self.tool == Tool.REFUND) != (self.amount_cents > 0):
            raise ValueError("Only refunds require a positive integer amount_cents")
        return self


class SnapshotEvent(Contract):
    """A reference to a recorded order observation, never a caller-supplied order."""

    sequence: int = Field(ge=1, le=2**63 - 1, strict=True)
    hash: Hash


class Snapshot(Contract):
    order_id: Slug
    version: int = Field(ge=1, strict=True)
    currency: Literal["CNY"] = "CNY"
    paid_cents: Money
    refunded_cents: Money
    state: Literal["paid", "frozen", "closed"] = "paid"

    @model_validator(mode="after")
    def valid_balance(self) -> Self:
        if self.refunded_cents > self.paid_cents:
            raise ValueError("Refunded balance exceeds payment")
        return self


class Receipt(Contract):
    operation_id: Slug
    order_id: Slug
    amount_cents: Money
    currency: Literal["CNY"] = "CNY"
    version: int = Field(ge=1, strict=True)
    status: Literal["settled"] = "settled"


class Decline(Contract):
    """A merchant's immutable decision that this operation cannot settle, even on delayed delivery."""

    status: Literal["declined"]
    finality: Literal["permanently_closed"]
    decision_id: Slug
    operation_id: Slug
    order_id: Slug
    expected_version: int = Field(ge=1, strict=True)
    amount_cents: Money
    currency: Literal["CNY"]
    reason: Literal["version_conflict", "merchant_rejected", "operation_closed"]


class AgentGrant(Contract):
    """Additional restrictions on one Agent. Workspace ceilings always apply."""

    allow_refunds: bool = Field(default=True, strict=True)
    auto_limit_cents: Money | None = None
    hard_limit_cents: Money | None = None

    @model_validator(mode="after")
    def limits(self) -> Self:
        if not self.allow_refunds and (
            self.auto_limit_cents is not None or self.hard_limit_cents is not None
        ):
            raise ValueError("Read-only grants cannot specify refund thresholds")
        if (
            self.auto_limit_cents is not None
            and self.hard_limit_cents is not None
            and self.auto_limit_cents > self.hard_limit_cents
        ):
            raise ValueError("Agent auto limit exceeds hard limit")
        return self


class RefundBudget(Contract):
    """Rolling 24-hour ceilings across orders, in integer CNY cents."""

    workspace_cents: Money | None = None
    agent_cents: dict[Slug, Money] = Field(default_factory=dict, max_length=100)

    @model_validator(mode="after")
    def nonempty(self) -> Self:
        if self.workspace_cents is None and not self.agent_cents:
            raise ValueError("Provide a workspace or agent budget, or explicitly disable it")
        return self


class Policy(Contract):
    # Preserve historical fingerprints while optional controls are disabled.
    require_refund_reference: bool = Field(
        default=False, strict=True, exclude_if=lambda value: not value
    )
    refund_budget: RefundBudget | None = Field(default=None, exclude_if=lambda value: value is None)
    auto_limit_cents: Money = 100_000
    hard_limit_cents: Money = 1_000_000
    approval_ttl_seconds: int = Field(default=3600, ge=30, le=86400, strict=True)
    suspended: bool = Field(default=False, strict=True)
    # Cumulative ceiling per order to prevent splitting into multiple smaller refunds.
    allowed_agents: list[Slug] = Field(
        default_factory=lambda: ["refund-assistant"], min_length=1, max_length=100
    )

    agent_grants: dict[Slug, AgentGrant] = Field(default_factory=dict, max_length=100)

    def limits_for(self, agent: str) -> tuple[int, int]:
        grant = self.agent_grants.get(agent)
        auto, hard = self.auto_limit_cents, self.hard_limit_cents
        if grant:
            if not grant.allow_refunds:
                return (0, 0)
            if grant.hard_limit_cents is not None:
                hard = min(hard, grant.hard_limit_cents)
            if grant.auto_limit_cents is not None:
                auto = min(auto, grant.auto_limit_cents)
        return min(auto, hard), hard

    @model_validator(mode="after")
    def limits(self) -> Self:
        if self.auto_limit_cents > self.hard_limit_cents:
            raise ValueError("Auto limit exceeds hard limit")
        if len(set(self.allowed_agents)) != len(self.allowed_agents):
            raise ValueError("Duplicate agent")
        if self.refund_budget and self.refund_budget.agent_cents.keys() - set(self.allowed_agents):
            raise ValueError("Agent budgets must reference an allowed agent")
        if self.agent_grants.keys() - set(self.allowed_agents):
            raise ValueError("Agent grants must reference an allowed agent")
        return self


class Decision(Contract):
    verdict: Verdict
    rule: str
    version: int
    fingerprint: str


class Proposal(Contract):
    tool: Tool
    order_id: Slug
    amount_cents: Money
    rationale: str = Field(max_length=250, min_length=1)


class DecisionInput(Contract):
    decision: Literal["approve", "reject"]
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    comment: str = Field(default="", max_length=300)


class Fault(StrEnum):
    NONE = "none"
    TIMEOUT_ONCE = "timeout_once"
    TIMEOUT_ALWAYS = "timeout_always"
    VERIFY_MISMATCH = "verify_mismatch"
    ORDER_FROZEN = "order_frozen"
    LEASE_LOSS = "lease_loss"
