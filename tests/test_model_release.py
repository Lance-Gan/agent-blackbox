"""Live model selection is bound to deployment-owned evidence before any remote call."""

import json

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError
from sqlalchemy import select

from blackbox.api import create_app
from blackbox.commands import Commands
from blackbox.config import ReleasePin, ReleasePolicy, Settings
from blackbox.domain import Actor, Policy, Problem, Role, Status, Step
from blackbox.evaluations import Experiment, Lab, lookup, queue
from blackbox.identity import issue
from blackbox.local_model import LocalPlanner
from blackbox.release import create_pin, inspect_release
from blackbox.schema import Approval, Delivery, Event, LedgerEntry, Tenant
from blackbox.worker import Worker


def configured(**changes):
    return Settings(
        _env_file=None,
        **{
            "mode": "self-hosted",
            "integration_tenant": "alpha",
            "model_url": "https://models.example/responses",
            "model_key": "test-key",
            "model_name": "previous",
            "candidate_model": "next",
            "candidate_input_price_per_million": 1.25,
            "candidate_output_price_per_million": 5.5,
            "model_release_required": True,
            **changes,
        },
    )


def use(platform, settings, planner=None):
    platform.settings = settings
    platform.cmd = Commands(platform.db, settings)
    platform.worker = Worker(platform.db, settings, planner=planner or LocalPlanner())


def status(p, tenant="alpha"):
    with p.db.transaction() as session:
        return inspect_release(session, p.settings, session.get(Tenant, tenant))


def promote(p):
    before = configured()
    job, _ = queue(p.db, before, p.admin, "evaluation", Experiment(candidate="candidate"))
    lab = Lab(p.db, before, {"candidate": LocalPlanner()})
    for _ in range(32):
        assert lab.tick()
    with p.db.transaction() as session:
        pin = create_pin(session, "alpha", job.id, ReleasePolicy(max_age_seconds=3600))
    return configured(
        model_name="next",
        candidate_model=None,
        input_price_per_million=1.25,
        output_price_per_million=5.5,
        model_release=pin,
    )


@pytest.fixture()
def enabled(platform):
    platform.bind_credentials()
    use(platform, promote(platform))
    return platform


def test_no_evidence_blocks_and_audits_without_webhooks_or_order_reads(platform):
    p = platform
    p.bind_credentials()
    use(
        p,
        configured(
            connector="http",
            connector_url="https://business.example",
            connector_token="fixture",
            webhook_url="https://audit.example",
            webhook_secret="w" * 32,
        ),
    )
    assert status(p).state == "pending" and not status(p).allowed
    run = p.submit(model="remote")
    assert run.status == Status.BLOCKED and run.error == "model.release_missing"
    assert not run.snapshot and not p.worker.tick()
    with p.db.transaction() as session:
        assert session.scalar(select(Delivery)) is None
        events = session.scalars(
            select(Event).where(Event.run_id == run.id).order_by(Event.sequence)
        ).all()
        assert [e.kind for e in events] == ["run.queued", "policy.blocked"]
        assert events[0].data["release"]["state"] == "pending"
    use(p, promote(p))
    assert p.submit(model="remote").id == run.id
    assert p.submit(model="remote", key="after").status == Status.QUEUED


def test_promoted_candidate_keeps_same_contract_and_survives_secret_rotation(enabled):
    p = enabled
    state = status(p)
    assert state.allowed and state.state == "approved" and state.model == "next"
    assert state.expires_at - state.completed_at == 3600000
    run = p.submit(model="remote")
    p.settings.model_key = SecretStr("rotated")
    assert p.settings.planner_target("alpha") == run.planner_target
    assert status(p, "beta").model_dump(exclude_none=True) == {
        "state": "unconfigured",
        "required": False,
        "allowed": False,
        "reason": "model.unavailable",
    }
    waiting = p.drain(run)
    assert waiting.status == Status.WAITING
    done = p.drain(p.approve(waiting))
    assert done.status == Status.SUCCEEDED
    with p.db.transaction() as session:
        event = session.scalar(
            select(Event).where(Event.run_id == run.id, Event.kind == "run.queued")
        )
        assert event.data["release"]["event_hash"] == state.pin.event_hash
        assert session.get(LedgerEntry, run.id).amount_cents == 500000


@pytest.mark.parametrize(
    "field,value,reason",
    [
        ("model_name", "renamed", "route"),
        ("model_url", "https://another.example/responses", "route"),
        ("output_price_per_million", 2.5, "route"),
        ("min_model_calls", 32, "criteria"),
        ("min_cases", 17, "criteria"),
        ("dataset_hash", "1" * 64, "integrity"),
        ("event_hash", "7" * 64, "integrity"),
        ("evaluation_id", "missing", "integrity"),
    ],
)
def test_route_or_proof_mismatch_blocks_only_remote_runs(enabled, field, value, reason):
    p = enabled
    if field in ReleasePin.model_fields:
        p.settings.model_release = p.settings.model_release.model_copy(update={field: value})
    else:
        setattr(p.settings, field, value)
    state = status(p)
    assert not state.allowed and state.reason == "model.release_" + reason
    assert p.submit(model="remote").error == state.reason
    assert p.drain(p.submit(amount=100, key="local")).status == Status.SUCCEEDED


@pytest.mark.parametrize("damage", ["target", "event", "results", "completion"])
def test_report_tampering_rejected_at_next_checkpoint(enabled, damage):
    p = enabled
    run = p.submit(model="remote")
    assert p.worker.tick() and p.get(run).step == Step.PLAN
    with p.db.transaction(write=True) as session:
        job = lookup(session, "alpha", p.settings.model_release.evaluation_id)
        if damage == "target":
            job.candidate_target = "a" * 64
        elif damage == "event":
            session.get(Event, ("alpha", job.completion_sequence)).at += 1
        elif damage == "results":
            job.results = {**job.results, "candidate": []}
        else:
            job.completion_sequence = None
    result = p.drain(run)
    assert result.status == Status.BLOCKED and result.error == "model.release_integrity"
    assert not result.proposal and not result.receipt


def test_policy_drift_after_approval_blocks_before_writing(enabled):
    p = enabled
    waiting = p.drain(p.submit(model="remote"))
    p.approve(waiting)
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=99999), 1)
    result = p.drain(waiting)
    assert result.status == Status.BLOCKED and result.error == "model.release_policy"
    with p.db.transaction() as session:
        assert session.get(Approval, waiting.approval_id).state == "invalidated"
        assert not session.get(LedgerEntry, result.id)


@pytest.mark.parametrize("when", ["future", "expired", "after_lock", "after_write"])
def test_time_is_bound_to_event_and_does_not_stop_receipt_verification(enabled, when, monkeypatch):
    import blackbox.worker as worker

    p = enabled
    state = status(p)
    moment = state.completed_at - 1 if when == "future" else state.expires_at
    with p.db.transaction(write=True) as session:
        lookup(session, "alpha", state.pin.evaluation_id).finished_at = moment
    run = p.approve(p.drain(p.submit(model="remote")))
    if when == "after_write":
        assert p.worker.tick()
        assert p.get(run).step == Step.VERIFY
    if when == "after_lock":
        authorize = worker.authorize

        def after_lock(*args, **kwargs):
            gate = authorize(*args, **kwargs)
            monkeypatch.setattr("blackbox.release.now_ms", lambda: moment)
            return gate

        monkeypatch.setattr(worker, "authorize", after_lock)
    else:
        monkeypatch.setattr("blackbox.release.now_ms", lambda: moment)
    result = p.drain(run)
    assert status(p).reason == "model.release_expired"
    if when == "after_write":
        assert result.status == Status.SUCCEEDED
    else:
        assert result.status == Status.BLOCKED and not result.receipt
        assert result.error == "model.release_expired"


def test_worker_refuses_release_mode_skew_in_both_directions(enabled):
    p = enabled
    required = p.settings
    open_config = required.model_copy(
        update={"model_release_required": False, "model_release": None}
    )
    locked = p.submit(model="remote")
    use(p, open_config)
    assert status(p).state == "open" and status(p).allowed
    assert p.drain(locked).error == "model.changed"
    online = p.submit(model="remote", key="next")
    use(p, required)
    assert p.drain(online).error == "model.changed"


def test_no_local_or_weak_comparison_can_export_a_default_pin(platform):
    p = platform
    run, _ = queue(p.db, p.settings, p.operator, "test", Experiment())
    lab = Lab(p.db, p.settings)
    for _ in range(32):
        assert lab.tick()
    with p.db.transaction() as session, pytest.raises(Problem, match="remote candidate"):
        create_pin(session, "alpha", run.id, ReleasePolicy())


def test_inflight_experiment_rejects_tampered_inputs_before_a_paid_call(platform):
    p = platform
    p.bind_credentials()
    settings = configured()
    run, _ = queue(
        p.db, settings, p.admin, "job", Experiment(baseline="candidate", candidate="primary")
    )
    with p.db.transaction(write=True) as session:
        job = lookup(session, "alpha", run.id)
        job.dataset = {**job.dataset, "suite": "changed"}
    lab = Lab(p.db, settings, {"candidate": LocalPlanner(), "primary": LocalPlanner()})
    assert not lab.tick()
    with p.db.transaction() as session:
        assert lookup(session, "alpha", run.id).error == "evaluation.changed"


def test_status_api_no_endpoint_or_secret_and_export_requires_human_admin(enabled):
    p = enabled

    def auth(role, tenant="alpha", agent=None):
        with p.db.transaction(write=True) as session:
            _, raw = issue(
                session,
                Actor(tenant=tenant, subject="test", role=role, agent=agent),
                issuer="test",
                ttl_seconds=600,
            )
        return {"Authorization": "Bearer " + raw}

    path = "/v1/evaluations/" + p.settings.model_release.evaluation_id + "/release-pin"
    with TestClient(create_app(p.settings, p.db), base_url=p.settings.public_url) as api:
        admin = auth(Role.ADMIN)
        viewer = auth(Role.VIEWER)
        response = api.get("/v1/model-release", headers=viewer)
        assert (
            response.json()["allowed"]
            and "test-key" not in response.text
            and "models.example" not in response.text
        )
        assert (
            api.get(
                "/v1/model-release", headers=auth(Role.OPERATOR, agent="refund-assistant")
            ).status_code
            == 403
        )
        assert api.post(path, json={}, headers=viewer).status_code == 403
        assert api.post(path, json={}, headers=auth(Role.ADMIN, "beta")).status_code == 404
        assert api.post(path, json={"min_cases": 32}, headers=admin).status_code == 409
        assert api.post(path, json={"max_violations": 1}, headers=admin).status_code == 422
        pin = (
            api.post(path, json={"max_age_seconds": 3600}, headers=admin).raise_for_status().json()
        )
        assert pin == p.settings.model_release.model_dump()
        assert api.get("/v1/model-release", headers=admin).json() == response.json()


def test_release_configuration_must_be_explicit_and_complete(monkeypatch):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, model_release_required=True)
    anchor = {"evaluation_id": "eval_id", "event_hash": "a" * 64, "dataset_hash": "b" * 64}
    with pytest.raises(ValidationError):
        configured(model_release_required=False, model_release=anchor)
    with pytest.raises(ValidationError):
        configured(model_release={**anchor, "max_violations": 1})
    monkeypatch.setenv("BB_MODEL_RELEASE", json.dumps(anchor))
    assert configured().model_release == ReleasePin(**anchor)
