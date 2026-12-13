"""Operational view. Buckets cover all submitted business runs, not the recent page."""

from typing import Literal

from sqlalchemy import case, func, select

from .db import Database
from .domain import Actor, Contract, Slug, Status, now_ms
from .identity import human
from .schema import Approval, Run

Window = Literal["1h", "24h", "7d"]
MILLIS = {"1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000}
BINS = 24


class Bucket(Contract):
    start: int
    end: int
    counts: dict[Status, int]


class Attention(Contract):
    run_id: Slug
    agent: Slug
    order_id: Slug
    status: Status
    updated_at: int
    expires_at: int | None
    reason: str | None


class AgentTraffic(Contract):
    agent: Slug
    count: int
    succeeded: int
    blocked: int


class Operations(Contract):
    window: Window
    start: int
    end: int
    buckets: list[Bucket]
    counts: dict[Status, int]
    retries: int
    mean_completion_ms: int | None
    agents: list[AgentTraffic]
    open_count: int
    attention: list[Attention]


def summary(db: Database, actor: Actor, window: Window) -> Operations:
    """Half-open time intervals. Never hide old unresolved payments behind a window."""
    human(actor)
    end = now_ms() + 1
    start = end - MILLIS[window]
    width = MILLIS[window] // BINS
    buckets = [
        Bucket(start=start + i * width, end=start + (i + 1) * width, counts={}) for i in range(BINS)
    ]
    scope = (Run.tenant == actor.tenant, Run.sandbox.is_(False))
    period = (*scope, Run.created_at >= start, Run.created_at < end)
    slot = ((Run.created_at - start) // width).label("slot")
    statuses: dict[Status, int] = {}
    retries = 0
    elapsed = 0
    completed = 0
    agent = Run.intent["agent"].as_string().label("agent_name")
    with db.transaction(tenant=actor.tenant) as session:
        stats = session.execute(
            select(
                slot,
                Run.status,
                func.count(),
                func.sum(Run.retries),
                func.sum(Run.finished_at - Run.created_at),
                func.count(Run.finished_at),
            )
            .where(*period)
            .group_by("slot", Run.status)
        )
        for index, state, count, attempts, duration, settled in stats:
            status = Status(state)
            buckets[int(index)].counts[status] = count
            statuses[status] = statuses.get(status, 0) + count
            retries += attempts
            if status == Status.SUCCEEDED:
                elapsed += int(duration or 0)
                completed += settled
        agents = [
            AgentTraffic(agent=name, count=count, succeeded=ok, blocked=blocked)
            for name, count, ok, blocked in session.execute(
                select(
                    agent,
                    func.count(),
                    func.count().filter(Run.status == Status.SUCCEEDED),
                    func.count().filter(Run.status == Status.BLOCKED),
                )
                .where(*period)
                .group_by("agent_name")
                .order_by(func.count().desc(), "agent_name")
                .limit(12)
            )
        ]
        # Unresolved receipts come first, then expiring approvals, then retrying jobs.
        urgent = (*scope, Run.status.in_([Status.WAITING, Status.REVIEW, Status.RETRY]))
        open_count = session.scalar(select(func.count()).select_from(Run).where(*urgent)) or 0
        attention = [
            Attention(
                run_id=rid,
                agent=agent_id,
                order_id=oid,
                status=status,
                updated_at=updated,
                expires_at=expiry,
                reason=error,
            )
            for rid, agent_id, oid, status, updated, expiry, error in session.execute(
                select(
                    Run.id,
                    agent,
                    Run.intent["order_id"].as_string(),
                    Run.status,
                    Run.updated_at,
                    Approval.expires_at,
                    Run.error,
                )
                .select_from(Run)
                .outerjoin(
                    Approval,
                    (Approval.id == Run.approval_id)
                    & (Approval.tenant == Run.tenant)
                    & (Approval.run_id == Run.id)
                    & (Approval.state == "pending"),
                )
                .where(*urgent)
                .order_by(
                    case(
                        (Run.status == Status.REVIEW, 0), (Run.status == Status.WAITING, 1), else_=2
                    ),
                    Approval.expires_at,
                    Run.updated_at,
                    Run.id,
                )
                .limit(12)
            )
        ]
    return Operations(
        window=window,
        start=start,
        end=end,
        buckets=buckets,
        counts=statuses,
        retries=retries,
        mean_completion_ms=round(elapsed / completed) if completed else None,
        agents=agents,
        open_count=open_count,
        attention=attention,
    )
