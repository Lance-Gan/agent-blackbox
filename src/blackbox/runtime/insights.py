"""Bounded, tenant-scoped session cohorts. No business inputs enter the aggregate response."""

from sqlalchemy import case, func, or_, select

from ..db import Database
from ..domain import Actor, Contract, Slug, now_ms
from ..identity import human
from ..operations import BINS, MILLIS, Window
from ..schema import AgentSession
from .contracts import Controller, SessionStatus, ToolName
from .state import ACTIVE


class SessionBucket(Contract):
    start: int
    end: int
    counts: dict[SessionStatus, int]


class ControllerSummary(Contract):
    model: Controller
    count: int = 0
    succeeded: int = 0
    blocked: int = 0
    failed: int = 0
    spent: int = 0


class ToolTraffic(Contract):
    agent: Slug
    target: ToolName
    count: int
    succeeded: int
    blocked: int
    spent: int


class OpenSession(Contract):
    id: Slug
    agent: Slug
    target: ToolName
    status: SessionStatus
    updated_at: int
    deadline: int
    due_at: int
    reason: str | None


class SessionOperations(SessionBucket):
    window: Window
    sandbox: bool
    buckets: list[SessionBucket]
    controllers: list[ControllerSummary]
    targets: list[ToolTraffic]
    mean_completion_ms: int | None
    retries: int
    recoveries: int
    spent: int
    model_calls: int
    due_count: int
    queue_lag_ms: int
    open_count: int
    attention: list[OpenSession]


def insights(db: Database, actor: Actor, window: Window, sandbox: bool) -> SessionOperations:
    """Counts use the creation interval. The attention list and queue span all creation times."""
    human(actor)
    now = now_ms()
    end = now + 1
    start = end - MILLIS[window]
    width = MILLIS[window] // BINS
    buckets = [
        SessionBucket(start=start + i * width, end=start + (i + 1) * width, counts={})
        for i in range(BINS)
    ]
    row = AgentSession
    scope = (
        row.tenant == actor.tenant,
        row.source.is_not(None) if sandbox else row.source.is_(None),
    )
    period = (*scope, row.created_at >= start, row.created_at < end)
    slot = ((row.created_at - start) // width).label("slot")
    model = row.request["model"].as_string().label("controller")
    target = row.request["target"].as_string().label("target")
    counts: dict[SessionStatus, int] = {}
    controllers: dict[Controller, ControllerSummary] = {}
    retries = recoveries = spent = model_calls = elapsed = completed = 0
    with db.transaction(tenant=actor.tenant) as session:
        stats = session.execute(
            select(
                slot,
                model,
                row.status,
                func.count(),
                func.sum(row.spent),
                func.sum(row.retries),
                func.sum(row.recoveries),
                func.sum(row.model_calls),
                func.sum(row.finished_at - row.created_at),
                func.count(row.finished_at),
            )
            .where(*period)
            .group_by("slot", "controller", row.status)
        )
        for index, controller, state, n, units, attempts, resumed, rounds, millis, settled in stats:
            bucket = buckets[int(index)].counts
            bucket[state] = bucket.get(state, 0) + n
            counts[state] = counts.get(state, 0) + n
            retries += attempts
            recoveries += resumed
            spent += units
            model_calls += rounds
            prior = controllers.get(controller) or ControllerSummary(model=controller)
            controllers[controller] = ControllerSummary(
                model=controller,
                count=prior.count + n,
                spent=prior.spent + units,
                succeeded=prior.succeeded + (n if state == "succeeded" else 0),
                blocked=prior.blocked + (n if state == "blocked" else 0),
                failed=prior.failed + (n if state == "failed" else 0),
            )
            if state == "succeeded":
                elapsed += int(millis or 0)
                completed += settled
        targets = [
            ToolTraffic(
                agent=name, target=tool, count=n, succeeded=ok, blocked=blocked, spent=units
            )
            for name, tool, n, ok, blocked, units in session.execute(
                select(
                    row.agent,
                    target,
                    func.count(),
                    func.count().filter(row.status == "succeeded"),
                    func.count().filter(row.status == "blocked"),
                    func.sum(row.spent),
                )
                .where(*period)
                .group_by(row.agent, "target")
                .order_by(func.count().desc(), row.agent, "target")
                .limit(12)
            )
        ]
        # Match Executor.claim, including expired SDK waits, pending reviews and post-deadline verification.
        effective_due = case(
            ((row.step != "verify") & (row.deadline < row.due_at), row.deadline), else_=row.due_at
        )
        due, first = session.execute(
            select(func.count(), func.min(effective_due))
            .select_from(row)
            .where(
                *scope,
                row.status.in_(ACTIVE),
                row.lease_until <= now,
                or_(row.due_at <= now, (row.step != "verify") & (row.deadline <= now)),
            )
        ).one()
        attention = []
        open_count = 0
        queue = session.execute(
            select(
                row.id,
                row.agent,
                target,
                row.status,
                row.updated_at,
                row.deadline,
                row.due_at,
                row.error,
                func.count().over(),
            )
            .where(
                *scope,
                row.status.in_(
                    ("awaiting_input", "awaiting_approval", "retrying", "needs_reconciliation")
                ),
            )
            .order_by(
                case(
                    (row.status == "needs_reconciliation", -1),
                    (row.status == "retrying", 1),
                    else_=0,
                ),
                effective_due,
                row.id,
            )
            .limit(12)
        )
        for sid, agent, tool, state, updated, deadline, next_due, reason, n in queue:
            attention.append(
                OpenSession(
                    id=sid,
                    agent=agent,
                    target=tool,
                    status=state,
                    updated_at=updated,
                    deadline=deadline,
                    due_at=next_due,
                    reason=reason,
                )
            )
            open_count = n
    return SessionOperations(
        window=window,
        sandbox=sandbox,
        start=start,
        end=end,
        buckets=buckets,
        controllers=sorted(controllers.values(), key=lambda item: (-item.count, item.model)),
        targets=targets,
        counts=counts,
        mean_completion_ms=round(elapsed / completed) if completed else None,
        retries=retries,
        recoveries=recoveries,
        spent=spent,
        model_calls=model_calls,
        open_count=open_count,
        attention=attention,
        due_count=due,
        queue_lag_ms=now - first if first is not None else 0,
    )
