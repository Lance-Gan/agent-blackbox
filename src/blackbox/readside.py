"""Tenant-scoped reads and stable, explicitly selected API fields."""

import re

from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.orm import Session

from .audit import serialize_event
from .db import Database, run_for, tenant_for
from .domain import Actor, Data, Problem, Status, now_ms
from .schema import AgentSession, Approval, AuditHead, Event, Run, WorkerHeartbeat

RUN_FIELDS = (
    "id",
    "submitter",
    "refund_reference_hash",
    "intent",
    "target",
    "model",
    "sandbox",
    "source_run",
    "fault",
    "status",
    "step",
    "attempt",
    "retries",
    "error",
    "snapshot",
    "proposal",
    "decision",
    "simulation",
    "approval_id",
    "dispatched_at",
    "receipt",
    "output",
    "usage",
    "created_at",
    "updated_at",
    "finished_at",
)


def describe_run(run: Run) -> Data:
    return {key: getattr(run, key) for key in RUN_FIELDS}


def describe_approval(approval: Approval) -> Data:
    return {
        field: getattr(approval, field)
        for field in (
            "id",
            "run_id",
            "state",
            "fingerprint",
            "reviewer",
            "comment",
            "evidence",
            "created_at",
            "expires_at",
            "decided_at",
        )
    }


def visible_run(session: Session, actor: Actor, run_id: str) -> Run:
    run = run_for(session, actor.tenant, run_id)
    if actor.agent and (actor.subject != run.submitter or actor.agent != run.intent["agent"]):
        raise Problem("run_not_found", "Run not found", 404)
    return run


def runs_query(actor: Actor) -> Select[tuple[Run]]:
    query = select(Run).where(Run.tenant == actor.tenant)
    if actor.agent:
        query = query.where(
            Run.submitter == actor.subject, Run.intent["agent"].as_string() == actor.agent
        )
    return query.order_by(Run.created_at.desc(), Run.id.desc())


def audit_sequence(db: Database, actor: Actor) -> int:
    """Read a single tenant head for the console without loading audit payloads."""
    with db.transaction(tenant=actor.tenant) as session:
        return (
            session.scalar(select(AuditHead.sequence).where(AuditHead.tenant == actor.tenant)) or 0
        )


# A bound credential must not inherit workspace policy, spend, deployment
# configuration, reviewer comments or evidence through its own execution trace.
# New event kinds expose only the step and status until explicitly reviewed.
_AGENT_FIELDS: dict[str, set[str]] = {
    "run.queued": {
        "input",
        "model",
        "sandbox",
        "fault",
        "source",
        "snapshot_event",
        "refund_reference_hash",
    },
    "order.read": {"input", "output"},
    "plan.created": {"input", "output", "usage"},
    "policy.checked": {"output"},
    "policy.blocked": {"output", "rule", "snapshot"},
    "simulation.completed": {"output", "would_require_approval"},
    "approval.requested": {"approval_id", "expires_at"},
    "approval.approved": {"approval_id"},
    "approval.rejected": {"approval_id"},
    "evidence.changed": {"output", "snapshot"},
    "gateway.dispatched": {"output", "operation_id"},
    "gateway.executed": {"output"},
    "sandbox.applied": {"output"},
    "gateway.responded": {"output", "operation_id"},
    "gateway.response_unknown": {"operation_id"},
    "run.succeeded": {"output"},
    "run.failed": {"error", "output"},
    "step.retry": {"attempt", "due_at", "error"},
    "lease.recovered": {"attempt"},
    "verification.uncertain": {"error"},
}


def event_for(actor: Actor, event: Event) -> Data:
    item = serialize_event(event)
    if actor.agent:
        allowed = {"step", "status"} | _AGENT_FIELDS.get(event.kind, set())
        item["projection"] = "agent"
        item["data"] = {key: value for key, value in event.data.items() if key in allowed}
        if event.actor not in ("runtime", actor.subject):
            item["actor"] = "user"
    return item


def fetch_events(
    db: Database,
    actor: Actor,
    after: int,
    limit: int,
    run_id: str | None = None,
    *,
    descending: bool = False,
    through: int | None = None,
    search: str | None = None,
    kinds: list[str] | None = None,
) -> list[Data]:
    with db.transaction(tenant=actor.tenant) as session:
        query = select(Event).where(Event.tenant == actor.tenant, Event.sequence > after)
        if run_id:
            visible_run(session, actor, run_id)
            query = query.where(Event.run_id == run_id)
        elif actor.agent:
            query = query.where(Event.run_id.in_(runs_query(actor).with_only_columns(Run.id)))
        if through is not None:
            query = query.where(Event.sequence <= through)
        # Search metadata only. Never move order details into the URL or a full-text index.
        filters = []
        if search and (term := search.strip()):
            number = term.removeprefix("#")
            if number.isascii() and number.isdigit() and int(number) <= 2**63 - 1:
                filters.append(Event.sequence == int(number))
            # Session and evaluation identities are stored in structured event metadata.
            # Only search these explicit IDs, never payloads, free text or hidden agent fields.
            if not actor.agent and (
                match := re.fullmatch(r"(ses|trial|bench)_[a-f0-9]{4,32}", term.lower())
            ):
                field = {"ses": "session_id", "trial": "experiment_id", "bench": "benchmark_id"}[
                    match[1]
                ]
                filters.append(
                    Event.data[field].as_string().startswith(term.lower(), autoescape=True)
                )
            # Match the displayed actor. Searching a private reviewer ID must
            # never disclose their involvement through the presence of a row.
            principal = (
                case(
                    (Event.actor.in_((actor.subject, "runtime")), Event.actor),
                    else_="user",
                )
                if actor.agent
                else Event.actor
            )
            filters.extend(
                column.icontains(term, autoescape=True)
                for column in (Event.kind, principal, Event.run_id, Event.hash)
            )
        if kinds:
            filters.append(Event.kind.in_(kinds))
        if filters:
            query = query.where(or_(*filters))
        ordering = Event.sequence.desc() if descending else Event.sequence.asc()
        return [
            event_for(actor, event)
            for event in session.scalars(query.order_by(ordering).limit(limit))
        ]


def board(db: Database, actor: Actor) -> Data:
    with db.transaction(tenant=actor.tenant) as session:
        workspace = tenant_for(session, actor.tenant)
        # Fetch the cursor before data, so a racing commit is picked up by the stream.
        cursor = (
            session.scalar(select(AuditHead.sequence).where(AuditHead.tenant == actor.tenant)) or 0
        )
        since = now_ms() - 86_400_000
        counts = dict(
            session.execute(
                select(Run.status, func.count())
                .where(Run.tenant == actor.tenant, Run.created_at >= since, Run.sandbox.is_(False))
                .group_by(Run.status)
            )
            .tuples()
            .all()
        )
        session_count = session.scalar(
            select(func.count())
            .select_from(AgentSession)
            .where(
                AgentSession.tenant == actor.tenant,
                AgentSession.source.is_(None),
                AgentSession.created_at >= since,
            )
        )
        session_pending = session.scalar(
            select(func.count())
            .select_from(AgentSession)
            .where(AgentSession.tenant == actor.tenant, AgentSession.status == "awaiting_approval")
        )
        recent = [describe_run(run) for run in session.scalars(runs_query(actor).limit(40))]
        pending = [
            describe_approval(approval)
            for approval in session.scalars(
                select(Approval)
                .where(Approval.tenant == actor.tenant, Approval.state == "pending")
                .order_by(Approval.created_at)
                .limit(100)
            )
        ]
        worker = session.scalar(select(func.max(WorkerHeartbeat.last_seen)))
        waiting = session.scalar(
            select(func.count())
            .select_from(Run)
            .where(Run.tenant == actor.tenant, Run.status == Status.WAITING)
        )
        return {
            "workspace": workspace.name,
            "cursor": cursor,
            "stats": counts,
            "pending_count": waiting,
            "session_count": session_count,
            "session_pending": session_pending,
            "runs": recent,
            "approvals": pending,
            "policy": workspace.policy,
            "revision": workspace.revision,
            "worker_seen": worker,
            "now": now_ms(),
        }
