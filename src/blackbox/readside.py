"""Tenant-scoped reads and stable, explicitly selected API fields."""

from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from .audit import serialize_event
from .db import Database, run_for, tenant_for
from .domain import Actor, Data, Problem, Status, now_ms
from .schema import Approval, AuditHead, Event, Run, WorkerHeartbeat

RUN_FIELDS = (
    "id",
    "submitter",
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
            filters.extend(
                column.icontains(term, autoescape=True)
                for column in (Event.kind, Event.actor, Event.run_id, Event.hash)
            )
        if kinds:
            filters.append(Event.kind.in_(kinds))
        if filters:
            query = query.where(or_(*filters))
        ordering = Event.sequence.desc() if descending else Event.sequence.asc()
        return [
            serialize_event(event)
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
            "runs": recent,
            "approvals": pending,
            "policy": workspace.policy,
            "revision": workspace.revision,
            "worker_seen": worker,
            "now": now_ms(),
        }
