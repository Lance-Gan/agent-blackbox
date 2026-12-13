from fastapi.testclient import TestClient
from prometheus_client.parser import text_string_to_metric_families
from test_agent_runtime import Harness

from blackbox.api import create_app
from blackbox.audit import record
from blackbox.config import Settings
from blackbox.domain import Status, now_ms
from blackbox.evaluations import Experiment, queue
from blackbox.schema import AgentSession, Approval, Delivery, Evaluation, Run, WorkerHeartbeat


def observe(platform):
    config = Settings(_env_file=None, mode="self-hosted", metrics_token="separate-secret")
    with TestClient(create_app(config, platform.db), base_url=config.public_url) as client:
        response = client.get("/metrics", headers={"Authorization": "Bearer separate-secret"})
    assert response.status_code == 200
    assert "alpha" not in response.text and "ORD-" not in response.text
    assert "separate-secret" not in response.text and "private-" not in response.text
    result = {}
    for metric in text_string_to_metric_families(response.text):
        for sample in metric.samples:
            assert set(sample.labels) <= {"status", "state"}
            result[sample.name + ":" + "".join(sample.labels.values())] = sample.value
    return result


def test_review_age_expiration_and_worker_liveness(platform, monkeypatch):
    pending = platform.drain(platform.submit())
    assert pending.status == Status.WAITING
    instant = now_ms()
    monkeypatch.setattr("blackbox.telemetry.now_ms", lambda: instant)
    with platform.db.transaction(write=True) as session:
        item = session.get(Approval, pending.approval_id)
        item.created_at, item.expires_at = instant - 30250, instant + 1000
        session.add_all(
            [
                WorkerHeartbeat(id="private-worker", last_seen=instant - 59999),
                WorkerHeartbeat(id="private-worker-old", last_seen=instant - 60000),
            ]
        )
    current = observe(platform)
    assert current["blackbox_workers:"] == 1
    assert current["blackbox_runs:awaiting_approval"] == 1
    assert current["blackbox_approval_age_seconds:"] == 30.25
    assert current["blackbox_overdue_approvals:"] == 0
    assert current["blackbox_due_runs:"] == 0
    assert current["blackbox_runs:needs_reconciliation"] == 0
    instant += 1000
    expired = observe(platform)
    assert expired["blackbox_workers:"] == 0
    assert expired["blackbox_overdue_approvals:"] == 1
    assert expired["blackbox_approval_age_seconds:"] == 0
    assert expired["blackbox_queue_lag_seconds:"] == 0


def test_aggregate_only_counts_due_work_across_queues(platform, monkeypatch):
    first = platform.submit()
    second = platform.submit(key="two")
    third = platform.submit(key="three")
    trial, _ = queue(platform.db, platform.settings, platform.operator, "suite", Experiment())
    instant = now_ms()
    monkeypatch.setattr("blackbox.telemetry.now_ms", lambda: instant)
    with platform.db.transaction(write=True) as session:
        immediate = session.get(Run, first.id)
        immediate.due_at, immediate.retries = instant - 45125, 2
        busy = session.get(Run, second.id)
        busy.lease_until, busy.due_at = instant + 2000, instant - 90000
        session.get(Run, third.id).due_at = instant + 1
        session.get(Evaluation, trial.id).created_at = instant - 120500
        for i, (state, delta) in enumerate(
            [("dead", -80000), ("pending", -10500), ("sending", -12000), ("sending", 40000)]
        ):
            event = record(session, "alpha", "test.event", "private-worker", {})
            session.add(
                Delivery(
                    tenant="alpha",
                    id=f"private-{i}",
                    sequence=event.sequence,
                    destination="private-url",
                    state=state,
                    due_at=instant + delta,
                )
            )
    current = observe(platform)
    assert current["blackbox_runs:queued"] == 3
    assert current["blackbox_due_runs:"] == 1
    assert current["blackbox_queue_lag_seconds:"] == 45.125
    assert current["blackbox_run_retries:"] == 2
    assert current["blackbox_outbox_lag_seconds:"] == 12
    assert current["blackbox_webhooks:dead"] == 1
    assert current["blackbox_webhooks:delivered"] == 0
    assert current["blackbox_evaluation_queue_lag_seconds:"] == 120.5
    with platform.db.transaction(write=True) as session:
        session.get(Evaluation, trial.id).status = "running"
        session.get(Run, first.id).status = Status.REVIEW
        session.get(Delivery, "private-0").state = "delivered"
    updated = observe(platform)
    assert updated["blackbox_due_runs:"] == 0
    assert updated["blackbox_queue_lag_seconds:"] == 0
    assert updated["blackbox_evaluation_queue_lag_seconds:"] == 0
    assert updated["blackbox_runs:needs_reconciliation"] == 1
    assert updated["blackbox_webhooks:dead"] == 0


def test_session_claims_expired_waits_and_sandbox_counts_are_separate(database, monkeypatch):
    h = Harness(database)
    review = h.drain(h.submit())
    sdk = h.submit(key="proposal", model="sdk")
    due = h.submit(key="due")
    busy = h.submit(key="busy")
    future = h.submit(key="future")
    experiment = h.submit(key="experiment")
    instant = now_ms()
    monkeypatch.setattr("blackbox.telemetry.now_ms", lambda: instant)
    with database.transaction(write=True) as s:
        item = s.get(AgentSession, review.id)
        item.updated_at, item.due_at = instant - 70000, instant + 1000
        item = s.get(AgentSession, sdk.id)
        item.updated_at, item.due_at, item.deadline = (
            instant - 22000,
            instant + 4000,
            instant + 4000,
        )
        item = s.get(AgentSession, due.id)
        item.due_at, item.retries, item.recoveries = instant - 15050, 2, 1
        item = s.get(AgentSession, busy.id)
        item.due_at, item.lease_until = instant - 60000, instant + 1000
        item = s.get(AgentSession, future.id)
        item.due_at, item.deadline = instant + 60000, instant + 400
        item = s.get(AgentSession, experiment.id)
        item.source, item.retries, item.recoveries = review.id, 7, 8
        item.due_at = instant
    now = observe(h)
    assert (
        now["blackbox_sessions:awaiting_input"] == now["blackbox_sessions:awaiting_approval"] == 1
    )
    assert now["blackbox_sessions:queued"] == 3
    assert now["blackbox_sandbox_sessions:queued"] == 1
    assert now["blackbox_sessions:expired"] == now["blackbox_sandbox_sessions:running"] == 0
    assert now["blackbox_due_sessions:"] == 2 and now["blackbox_due_runs:"] == 0
    assert now["blackbox_session_queue_lag_seconds:"] == 15.05
    assert now["blackbox_session_retries:"] == 2 and now["blackbox_session_recoveries:"] == 1
    assert now["blackbox_controller_wait_seconds:"] == 22
    assert now["blackbox_session_approval_age_seconds:"] == 70
    assert now["blackbox_overdue_session_waits:"] == 0
    instant += 1000
    overdue = observe(h)
    assert (
        overdue["blackbox_overdue_session_waits:"] == 1 and overdue["blackbox_due_sessions:"] == 5
    )
    assert overdue["blackbox_session_queue_lag_seconds:"] == 61
    assert overdue["blackbox_session_approval_age_seconds:"] == 0
    assert overdue["blackbox_controller_wait_seconds:"] == 23
    instant += 3000
    assert observe(h)["blackbox_overdue_session_waits:"] == 2
    with database.transaction(write=True) as s:
        for item in s.query(AgentSession):
            item.status = "expired"
    cleaned = observe(h)
    assert cleaned["blackbox_due_sessions:"] == cleaned["blackbox_overdue_session_waits:"] == 0
    assert (
        cleaned["blackbox_controller_wait_seconds:"]
        == cleaned["blackbox_session_queue_lag_seconds:"]
        == 0
    )
    assert (
        cleaned["blackbox_sessions:expired"] == 5
        and cleaned["blackbox_sandbox_sessions:expired"] == 1
    )
