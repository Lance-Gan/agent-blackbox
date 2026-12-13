"""Storage schema. Timestamps are UTC epoch milliseconds across dialects."""

from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .domain import Data


class Base(DeclarativeBase):
    pass


class Deployment(Base):
    __tablename__ = "deployment"
    __table_args__ = (CheckConstraint("id = 1 AND mode IN ('demo', 'self-hosted')"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    mode: Mapped[str]


class Tenant(Base):
    __tablename__ = "tenants"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str]
    policy: Mapped[Data] = mapped_column(JSON)
    revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[int] = mapped_column(BigInteger)


class AuditHead(Base):
    __tablename__ = "audit_heads"
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    sequence: Mapped[int] = mapped_column(BigInteger, default=0)
    hash: Mapped[str] = mapped_column(String(64), default="0" * 64)


class Credential(Base):
    __tablename__ = "credentials"
    __table_args__ = (Index("ix_credentials_tenant", "tenant", "subject"),)
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    subject: Mapped[str]
    role: Mapped[str]
    agent: Mapped[str | None]
    kind: Mapped[str]
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[int] = mapped_column(BigInteger)
    expires_at: Mapped[int | None] = mapped_column(BigInteger)
    revoked_at: Mapped[int | None] = mapped_column(BigInteger)


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("version >= 1 AND paid_cents >= refunded_cents AND refunded_cents >= 0"),
    )
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    id: Mapped[str] = mapped_column(primary_key=True)
    version: Mapped[int] = mapped_column(default=1)
    paid_cents: Mapped[int]
    refunded_cents: Mapped[int] = mapped_column(default=0)
    state: Mapped[str] = mapped_column(default="paid")


class Run(Base):
    __tablename__ = "runs"
    __table_args__ = (
        UniqueConstraint("tenant", "submitter", "request_key"),
        UniqueConstraint("tenant", "id"),
        Index("ix_runs_claim", "status", "due_at", "lease_until"),
        Index("ix_runs_list", "tenant", "created_at", "id"),
        Index("ix_runs_review", "tenant", "status"),
        Index("ix_runs_exposure", "tenant", "exposure_until"),
        Index(
            "uq_runs_refund_reference",
            "tenant",
            "refund_reference_hash",
            unique=True,
            postgresql_where=text("refund_reference_hash IS NOT NULL"),
            sqlite_where=text("refund_reference_hash IS NOT NULL"),
        ),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    submitter: Mapped[str]
    credential: Mapped[str | None]
    request_key: Mapped[str]
    request_hash: Mapped[str]
    refund_reference_hash: Mapped[str | None] = mapped_column(String(64))
    intent: Mapped[Data] = mapped_column(JSON)
    target: Mapped[str]
    model: Mapped[str]
    planner_target: Mapped[str | None] = mapped_column(String(64))
    sandbox: Mapped[bool]
    source_run: Mapped[str | None]
    fault: Mapped[str]
    status: Mapped[str]
    step: Mapped[str]
    attempt: Mapped[int] = mapped_column(default=0)
    retries: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    snapshot: Mapped[Data | None] = mapped_column(JSON)
    proposal: Mapped[Data | None] = mapped_column(JSON)
    decision: Mapped[Data | None] = mapped_column(JSON)
    simulation: Mapped[Data | None] = mapped_column(JSON)
    approval_id: Mapped[str | None]
    # Set durably before an external write. Never blindly re-dispatch a pending operation.
    dispatched_at: Mapped[int | None] = mapped_column(BigInteger)
    exposure_until: Mapped[int | None] = mapped_column(BigInteger)
    receipt: Mapped[Data | None] = mapped_column(JSON)
    output: Mapped[Data | None] = mapped_column(JSON)
    usage: Mapped[Data | None] = mapped_column(JSON)
    lease: Mapped[str | None]
    lease_until: Mapped[int] = mapped_column(BigInteger, default=0)
    due_at: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[int] = mapped_column(BigInteger)
    updated_at: Mapped[int] = mapped_column(BigInteger)
    finished_at: Mapped[int | None] = mapped_column(BigInteger)


class Approval(Base):
    __tablename__ = "approvals"
    __table_args__ = (
        ForeignKeyConstraint(["tenant", "run_id"], ["runs.tenant", "runs.id"]),
        Index("ix_approvals_queue", "tenant", "state", "created_at"),
        Index("ix_approvals_expiry", "state", "expires_at"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str]
    run_id: Mapped[str]
    state: Mapped[str]
    fingerprint: Mapped[str]
    # Preserve the exact reviewed evidence even after invalidation.
    evidence: Mapped[Data] = mapped_column(JSON)
    reviewer: Mapped[str | None]
    reviewer_credential: Mapped[str | None]
    comment: Mapped[str | None]
    created_at: Mapped[int] = mapped_column(BigInteger)
    expires_at: Mapped[int] = mapped_column(BigInteger)
    decided_at: Mapped[int | None] = mapped_column(BigInteger)


class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        ForeignKeyConstraint(["tenant", "run_id"], ["runs.tenant", "runs.id"]),
        ForeignKeyConstraint(["tenant", "order_id"], ["orders.tenant", "orders.id"]),
        UniqueConstraint("tenant", "order_id", "version"),
        CheckConstraint("amount_cents > 0"),
    )
    run_id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str]
    order_id: Mapped[str]
    version: Mapped[int]
    amount_cents: Mapped[int]
    created_at: Mapped[int] = mapped_column(BigInteger)


class Event(Base):
    __tablename__ = "events"
    __table_args__ = (
        ForeignKeyConstraint(["tenant", "run_id"], ["runs.tenant", "runs.id"]),
        Index("ix_events_run", "tenant", "run_id", "sequence"),
    )
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    sequence: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    run_id: Mapped[str | None]
    at: Mapped[int] = mapped_column(BigInteger)
    kind: Mapped[str]
    actor: Mapped[str]
    data: Mapped[Data] = mapped_column(JSON)
    previous_hash: Mapped[str]
    hash: Mapped[str]


class Delivery(Base):
    __tablename__ = "deliveries"
    __table_args__ = (
        ForeignKeyConstraint(["tenant", "sequence"], ["events.tenant", "events.sequence"]),
        Index("ix_delivery_queue", "state", "due_at"),
        Index("ix_delivery_event", "tenant", "sequence", unique=True),
        Index("ix_delivery_history", "tenant", "state", "sequence"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str]
    sequence: Mapped[int] = mapped_column(BigInteger)
    destination: Mapped[str]
    state: Mapped[str]
    due_at: Mapped[int] = mapped_column(BigInteger)
    attempts: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    lease: Mapped[str | None]


class LoginAttempt(Base):
    __tablename__ = "login_attempts"
    state: Mapped[str] = mapped_column(primary_key=True)
    nonce: Mapped[str]
    verifier: Mapped[str]
    expires_at: Mapped[int] = mapped_column(BigInteger, index=True)


class WorkerHeartbeat(Base):
    __tablename__ = "worker_heartbeats"
    id: Mapped[str] = mapped_column(primary_key=True)
    last_seen: Mapped[int] = mapped_column(BigInteger, index=True)


class Evaluation(Base):
    __tablename__ = "evaluations"
    __table_args__ = (
        UniqueConstraint("tenant", "submitter", "request_key"),
        Index("ix_eval_queue", "status", "lease_until", "created_at"),
        Index("ix_eval_history", "tenant", "created_at"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    submitter: Mapped[str]
    credential: Mapped[str | None]
    request_key: Mapped[str]
    request_hash: Mapped[str]
    baseline: Mapped[str]
    candidate: Mapped[str]
    model_config_hash: Mapped[str]
    candidate_target: Mapped[str | None] = mapped_column(String(64))
    completion_sequence: Mapped[int | None] = mapped_column(BigInteger)
    dataset: Mapped[Data] = mapped_column(JSON)
    dataset_hash: Mapped[str]
    status: Mapped[str]
    cursor: Mapped[int] = mapped_column(default=0)
    results: Mapped[Data] = mapped_column(JSON)
    summary: Mapped[Data | None] = mapped_column(JSON)
    lease: Mapped[str | None]
    lease_until: Mapped[int] = mapped_column(BigInteger, default=0)
    recoveries: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    created_at: Mapped[int] = mapped_column(BigInteger)
    finished_at: Mapped[int | None] = mapped_column(BigInteger)


class SuiteRevision(Base):
    """A frozen set of test inputs. The API can only insert and read revisions."""

    __tablename__ = "suite_revisions"
    __table_args__ = (
        ForeignKeyConstraint(["tenant", "sequence"], ["events.tenant", "events.sequence"]),
        UniqueConstraint("tenant", "saved_by", "request_key"),
        UniqueConstraint("tenant", "sequence"),
        CheckConstraint("revision > 0 AND case_count BETWEEN 1 AND 32"),
    )
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    suite_id: Mapped[str] = mapped_column(primary_key=True)
    revision: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    sequence: Mapped[int] = mapped_column(BigInteger)
    name: Mapped[str]
    saved_by: Mapped[str]
    request_key: Mapped[str]
    request_hash: Mapped[str] = mapped_column(String(64))
    case_count: Mapped[int]
    cases: Mapped[list[Data]] = mapped_column(JSON)
    content_hash: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[int] = mapped_column(BigInteger)


class AgentProfile(Base):
    """Each agent has a versioned grant, independent of the refund product's identity list."""

    __tablename__ = "agent_profiles"
    __table_args__ = (CheckConstraint("revision > 0"),)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    agent: Mapped[str] = mapped_column(primary_key=True)
    revision: Mapped[int]
    grant: Mapped[Data] = mapped_column(JSON)


class AgentSession(Base):
    """A small finite graph of typed observations, with one durable checkpoint per lease."""

    __tablename__ = "agent_sessions"
    __table_args__ = (
        UniqueConstraint("tenant", "submitter", "request_key"),
        UniqueConstraint("tenant", "id"),
        ForeignKeyConstraint(["tenant", "source"], ["agent_sessions.tenant", "agent_sessions.id"]),
        Index("ix_agent_sessions_claim", "status", "due_at", "lease_until"),
        Index("ix_agent_sessions_history", "tenant", "created_at", "id"),
        Index("ix_agent_sessions_source", "tenant", "source"),
        CheckConstraint("spent >= 0 AND retries >= 0 AND recoveries >= 0 AND model_calls >= 0"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    agent: Mapped[str]
    submitter: Mapped[str]
    credential: Mapped[str | None]
    request_key: Mapped[str]
    request_hash: Mapped[str] = mapped_column(String(64))
    request: Mapped[Data] = mapped_column(JSON)
    binding: Mapped[Data] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(64))
    source: Mapped[str | None]
    replay: Mapped[Data | None] = mapped_column(JSON)
    status: Mapped[str]
    step: Mapped[str]
    attempt: Mapped[int] = mapped_column(default=0)
    retries: Mapped[int] = mapped_column(default=0)
    recoveries: Mapped[int] = mapped_column(default=0)
    model_calls: Mapped[int] = mapped_column(default=0)
    spent: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    history: Mapped[list[Data]] = mapped_column(JSON, default=list)
    event_ids: Mapped[list[int]] = mapped_column(JSON, default=list)
    pending: Mapped[Data | None] = mapped_column(JSON)
    review: Mapped[Data | None] = mapped_column(JSON)
    reviewer_credential: Mapped[str | None]
    result: Mapped[Data | None] = mapped_column(JSON)
    lease: Mapped[str | None]
    lease_until: Mapped[int] = mapped_column(BigInteger, default=0)
    due_at: Mapped[int] = mapped_column(BigInteger)
    deadline: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[int] = mapped_column(BigInteger)
    updated_at: Mapped[int] = mapped_column(BigInteger)
    finished_at: Mapped[int | None] = mapped_column(BigInteger)


class Inventory(Base):
    __tablename__ = "inventory"
    __table_args__ = (CheckConstraint("version >= 1 AND available >= 0 AND weight_grams > 0"),)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"), primary_key=True)
    sku: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    warehouse: Mapped[str]
    weight_grams: Mapped[int]
    available: Mapped[int]
    version: Mapped[int] = mapped_column(default=1)


class Reservation(Base):
    """An append-only business receipt. The API has no write grant on this table."""

    __tablename__ = "reservations"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant", "session_id"], ["agent_sessions.tenant", "agent_sessions.id"]
        ),
        ForeignKeyConstraint(["tenant", "sku"], ["inventory.tenant", "inventory.sku"]),
        UniqueConstraint("tenant", "sku", "version"),
        CheckConstraint("quantity > 0 AND remaining >= 0"),
    )
    session_id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str]
    sku: Mapped[str]
    version: Mapped[int]
    quantity: Mapped[int]
    remaining: Mapped[int]
    created_at: Mapped[int] = mapped_column(BigInteger)


class RuntimeDispatch(Base):
    """Irrevocable fence for one external compare-and-set. Never marks a write successful."""

    __tablename__ = "runtime_dispatches"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant", "session_id"], ["agent_sessions.tenant", "agent_sessions.id"]
        ),
        ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        UniqueConstraint("tenant", "record_hash", "expected_version"),
        CheckConstraint("expected_version >= 0"),
    )
    session_id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(String(64))
    record_hash: Mapped[str] = mapped_column(String(64))
    expected_version: Mapped[int] = mapped_column(BigInteger)
    request_hash: Mapped[str] = mapped_column(String(64))
    route_hash: Mapped[str] = mapped_column(String(64))
    event_sequence: Mapped[int] = mapped_column(BigInteger)


class SimulationBranch(Base):
    """Immutable scenario metadata. Execution truth remains in the original leased queues."""

    __tablename__ = "simulation_branches"
    __table_args__ = (
        CheckConstraint("depth BETWEEN 1 AND 32 AND id <> source"),
        CheckConstraint(
            "(kind = 'order' AND run_id IS NOT NULL AND run_id = id AND session_id IS NULL) OR (kind = 'session' AND session_id IS NOT NULL AND session_id = id AND run_id IS NULL)"
        ),
        ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        ForeignKeyConstraint(["tenant", "run_id"], ["runs.tenant", "runs.id"]),
        ForeignKeyConstraint(
            ["tenant", "session_id"], ["agent_sessions.tenant", "agent_sessions.id"]
        ),
        Index("ix_simulation_history", "tenant", "created_at", "id"),
        Index("ix_simulation_root", "tenant", "root", "created_at", "id"),
        Index("ix_simulation_source", "tenant", "source", "created_at", "id"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    kind: Mapped[str]
    run_id: Mapped[str | None]
    session_id: Mapped[str | None]
    source: Mapped[str]
    root: Mapped[str]
    depth: Mapped[int]
    event_sequence: Mapped[int] = mapped_column(BigInteger)
    event_hash: Mapped[str] = mapped_column(String(64))
    configuration: Mapped[Data] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[int] = mapped_column(BigInteger)


class RuntimeExperiment(Base):
    """The pair manifest is immutable. Each child uses the existing execution queue."""

    __tablename__ = "runtime_experiments"
    __table_args__ = (
        UniqueConstraint("tenant", "submitter", "request_key"),
        ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        Index("ix_runtime_experiments_history", "tenant", "created_at", "id"),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    submitter: Mapped[str]
    request_key: Mapped[str]
    request_hash: Mapped[str] = mapped_column(String(64))
    manifest: Mapped[Data] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(64))
    event_sequence: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[int] = mapped_column(BigInteger)


class ToolBenchmark(Base):
    """Fixed-input next-tool benchmarks. Only workers can append scored decisions."""

    __tablename__ = "runtime_benchmarks"
    __table_args__ = (
        UniqueConstraint("tenant", "submitter", "request_key"),
        Index("ix_runtime_benchmarks_queue", "status", "lease_until", "created_at", "id"),
        Index("ix_runtime_benchmarks_history", "tenant", "created_at", "id"),
        ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
    )
    id: Mapped[str] = mapped_column(primary_key=True)
    tenant: Mapped[str] = mapped_column(ForeignKey("tenants.id"))
    submitter: Mapped[str]
    credential: Mapped[str | None]
    request_key: Mapped[str]
    request_hash: Mapped[str] = mapped_column(String(64))
    manifest: Mapped[Data] = mapped_column(JSON)
    status: Mapped[str]
    results: Mapped[Data] = mapped_column(JSON)
    lease: Mapped[str | None]
    lease_until: Mapped[int] = mapped_column(BigInteger)
    recoveries: Mapped[int]
    error: Mapped[str | None]
    event_sequence: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[int] = mapped_column(BigInteger)
    finished_at: Mapped[int | None] = mapped_column(BigInteger)
