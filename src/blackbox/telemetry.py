"""Small, bounded-cardinality metrics surface for a single deployment."""

import secrets
from typing import get_args

from fastapi import Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Gauge, generate_latest
from sqlalchemy import func, select, text

from .config import Settings
from .db import Database
from .domain import Problem, Status, now_ms
from .metrics_query import snapshot_query
from .runtime.contracts import SessionStatus
from .schema import WorkerHeartbeat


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
    sessions = {
        category: Gauge(
            "blackbox_" + category,
            "Stored " + name + " tool sessions by status",
            ["status"],
            registry=registry,
        )
        for category, name in (("sessions", "business"), ("sandbox_sessions", "sandbox"))
    }
    session_states = get_args(SessionStatus)
    for series in sessions.values():
        for label in session_states:
            series.labels(status=label).set(0)
    workers = Gauge("blackbox_workers", "Workers seen within 60s", registry=registry)
    hooks = Gauge("blackbox_webhooks", "Outbox entries by state", ["state"], registry=registry)
    # Emit zeroes for absent states. A missing label must not look like a
    # scrape outage, or retain the last positive sample after a resolution.
    for status in Status:
        totals.labels(status=status.value).set(0)
    for state in ("pending", "sending", "dead", "delivered"):
        hooks.labels(state=state).set(0)
    measures = {
        name: Gauge("blackbox_" + suffix, description, registry=registry)
        for name, suffix, description in (
            ("lag_ms", "queue_lag_seconds", "Age of the oldest currently claimable workflow step"),
            ("due_runs", "due_runs", "Workflow steps currently claimable"),
            ("retries", "run_retries", "Accumulated retries in stored runs"),
            ("review_ms", "approval_age_seconds", "Age of the oldest unexpired pending review"),
            ("overdue", "overdue_approvals", "Expired pending approvals not yet swept"),
            (
                "session_lag_ms",
                "session_queue_lag_seconds",
                "Oldest claimable session step including simulations",
            ),
            (
                "due_sessions",
                "due_sessions",
                "Immediately claimable session steps including simulations",
            ),
            (
                "session_review_ms",
                "session_approval_age_seconds",
                "Oldest unexpired pending session review",
            ),
            (
                "session_input_ms",
                "controller_wait_seconds",
                "Oldest unexpired wait for an SDK proposal",
            ),
            (
                "session_overdue",
                "overdue_session_waits",
                "Expired review or SDK waits awaiting cleanup",
            ),
            (
                "session_retries",
                "session_retries",
                "Accumulated retries of retained business sessions",
            ),
            (
                "session_recoveries",
                "session_recoveries",
                "Accumulated lease recoveries of retained business sessions",
            ),
            ("outbox_ms", "outbox_lag_seconds", "Age of the oldest due webhook delivery"),
            (
                "evaluation_ms",
                "evaluation_queue_lag_seconds",
                "Age of the oldest unstarted evaluation",
            ),
        )
    }
    timestamp = now_ms()
    statement = (
        "SELECT * FROM public.blackbox_metrics(:at)"
        if db.managed_api
        else snapshot_query(managed=False)
    )
    with db.transaction() as session:
        for category, label, amount in session.execute(text(statement), {"at": timestamp}):
            if category == "runs" and label in Status:
                totals.labels(status=label).set(amount)
            elif category in sessions and label in session_states:
                sessions[category].labels(status=label).set(amount)
            elif category == "webhooks" and label in ("pending", "sending", "dead", "delivered"):
                hooks.labels(state=label).set(amount)
            elif category in measures:
                measures[category].set(amount / 1000 if category.endswith("_ms") else amount)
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
