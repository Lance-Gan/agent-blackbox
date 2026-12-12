"""Small, bounded-cardinality metrics surface for a single deployment."""

import secrets

from fastapi import Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Gauge, generate_latest
from sqlalchemy import func, select, text

from .config import Settings
from .db import Database
from .domain import RUNNABLE, Problem, now_ms
from .schema import Delivery, Run, WorkerHeartbeat


def prometheus(request: Request) -> Response:
    config: Settings = request.app.state.settings
    if not config.metrics_token:
        raise Problem("disabled", "Metrics disabled", 404)
    provided = request.headers.get("authorization", "").encode()
    expected = ("Bearer " + config.metrics_token.get_secret_value()).encode()
    if not secrets.compare_digest(provided, expected):
        raise Problem("unauthenticated", "Metrics token required", 401)
    db: Database = request.app.state.db
    registry = CollectorRegistry()
    totals = Gauge(
        "blackbox_runs", "Stored workflows by current status", ["status"], registry=registry
    )
    queue = Gauge("blackbox_queue_lag_seconds", "Age of oldest due workflow", registry=registry)
    workers = Gauge("blackbox_workers", "Workers seen within 60s", registry=registry)
    retries = Gauge("blackbox_run_retries", "Accumulated retries in stored runs", registry=registry)
    hooks = Gauge("blackbox_webhooks", "Outbox entries by state", ["state"], registry=registry)
    timestamp = now_ms()
    with db.transaction() as session:
        if db.managed_api:
            for category, label, amount in session.execute(
                text("SELECT * FROM public.blackbox_metrics(:at)"), {"at": timestamp}
            ):
                if category == "runs":
                    totals.labels(status=label).set(amount)
                elif category == "webhooks":
                    hooks.labels(state=label).set(amount)
                elif category == "lag_ms":
                    queue.set(amount / 1000)
                elif category == "retries":
                    retries.set(amount)
        else:
            for state, count in session.execute(
                select(Run.status, func.count()).group_by(Run.status)
            ):
                totals.labels(status=state).set(count)
            due = session.scalar(
                select(func.min(Run.due_at)).where(
                    Run.status.in_(RUNNABLE), Run.lease_until <= timestamp, Run.due_at < timestamp
                )
            )
            queue.set((timestamp - due) / 1000 if due else 0)
            retries.set(session.scalar(select(func.sum(Run.retries))) or 0)
            for state, count in session.execute(
                select(Delivery.state, func.count()).group_by(Delivery.state)
            ):
                hooks.labels(state=state).set(count)
        workers.set(
            session.scalar(
                select(func.count())
                .select_from(WorkerHeartbeat)
                .where(WorkerHeartbeat.last_seen > timestamp - 60_000)
            )
            or 0
        )
    return Response(generate_latest(registry), media_type=CONTENT_TYPE_LATEST)


def heartbeat(db: Database, worker_id: str) -> None:
    with db.transaction(write=True) as session:
        session.merge(WorkerHeartbeat(id=worker_id, last_seen=now_ms()))
        session.query(WorkerHeartbeat).filter(
            WorkerHeartbeat.last_seen < now_ms() - 86_400_000
        ).delete()
