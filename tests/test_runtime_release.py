"""A reviewed remote model can plan only the bound graph while its proof is current."""

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_agent_runtime import REQUEST, SESSIONS, principal
from test_tool_benchmarks import REMOTE, ROOT, drain, get, job
from test_tool_benchmarks import env as env

from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.domain import DecisionInput, Problem, Role, now_ms
from blackbox.runtime import gateway, promotion
from blackbox.runtime.catalog import DEFAULTS, update_profile
from blackbox.runtime.commands import Runtime
from blackbox.runtime.contracts import GrantChange, SessionRequest
from blackbox.runtime.worker import Executor
from blackbox.schema import AgentSession, Event, ToolBenchmark

STATUS = "/v1/runtime/releases"
LIVE = SessionRequest(**REQUEST, model="remote")
remote = pytest.mark.parametrize("env", ["remote"], indirect=True)


def path(identifier):
    return ROOT + "/" + identifier + "/release-pin"


def release(h):
    row = job(h)
    drain(h)
    result = get(h, row["id"])
    assert result["gate"]["passed"]
    res = h.api.post(path(row["id"]), json={"min_cases": 4}, headers=h.admin_auth)
    assert res.status_code == 200, res.text
    return res.json()


def promoted(*pins, **changes):
    return Settings(
        _env_file=None,
        mode="self-hosted",
        **{
            **REMOTE,
            "runtime_remote_benchmarks": False,
            "candidate_model": None,
            "model_name": "new-agent",
            "input_price_per_million": 2,
            "output_price_per_million": 3,
            "runtime_release_required": True,
            "runtime_releases": list(pins),
            "model_release_required": True,
            **changes,
        },
    )


def status(h, cfg):
    with h.db.transaction() as s:
        return promotion.inspect(s, cfg, h.reviewer)


def rejected(h, cfg, reason, req=LIVE):
    runtime = Runtime(h.db, cfg)
    with pytest.raises(Problem) as error:
        runtime.preview(h.operator, req)
    assert error.value.code == "runtime.release_" + reason
    with pytest.raises(Problem) as error:
        runtime.submit(h.operator, req, "do-not-run")
    assert error.value.code == "runtime.release_" + reason


@remote
def test_a_release_verifies_the_exact_graph_and_still_requires_review(env):
    h = env
    assert h.api.get(STATUS, headers=h.review_auth).json()["state"] == "open"
    pin = release(h)
    assert len(h.sent) == 8
    assert pin["agent"] == LIVE.agent and pin["target"] == LIVE.target and pin["observations"] == []
    # Exporting this configuration does not switch the provider or unlock any account.
    assert h.api.get(STATUS, headers=h.admin_auth).json()["model"] == "pinned-reasoner"
    assert status(h, promoted()).state == "pending"
    rejected(h, promoted(), "missing")
    additional = LIVE.model_copy(update={"observations": ["inventory.check"]})
    rejected(h, promoted(pin), "missing", additional)
    cfg = promoted(pin, model_key="rotated-key")
    stage = status(h, cfg)
    assert stage.state == "approved" and stage.entries[0].allowed
    assert stage.entries[0].expires_at > now_ms()
    assert "rotated-key" not in stage.model_dump_json()
    with TestClient(create_app(cfg, h.db), base_url=cfg.public_url) as api:
        assert api.get(STATUS, headers=h.review_auth).json() == stage.model_dump()
        assert api.get(STATUS).status_code == 401
        _, scoped = principal(h.db, "machine", Role.OPERATOR, agent="fulfillment")
        assert api.get(STATUS, headers=scoped).status_code == 403
        _, beta = principal(h.db, "neighbor", Role.ADMIN, tenant="beta")
        assert api.get(STATUS, headers=beta).json() == {
            "required": False,
            "model": None,
            "state": "unconfigured",
            "entries": [],
        }
        plan = (
            api.post(SESSIONS + "/preview", headers=h.op_auth, json=LIVE.model_dump())
            .raise_for_status()
            .json()
        )
        assert plan["remote_model"] == "new-agent" and len(h.sent) == 8
    h.runtime = Runtime(h.db, cfg)
    h.executor = Executor(h.db, cfg, planner=h.models["candidate"])
    item = h.submit("live", model="remote", inputs={**LIVE.inputs, "quantity": 2})
    review = h.drain(item)
    assert review.status == "awaiting_approval" and len(h.sent) == 12
    assert all(call["model"] == "new-agent" for call in h.sent[8:])
    assert h.stock() == 120 and h.receipts() == 0
    h.approve(review)
    assert h.drain(item).status == "succeeded" and h.stock() == 118 and h.receipts() == 1


def test_only_an_admin_can_propose_a_completed_remote_release(env):
    h = env
    item = job(h)
    url = path(item["id"])
    for auth in (h.op_auth, h.review_auth):
        assert h.api.post(url, headers=auth, json={}).status_code == 403
    assert (
        h.api.post(url, headers=h.admin_auth, json={}).json()["code"] == "runtime.release_evidence"
    )
    drain(h)
    assert h.api.post(url, headers=h.admin_auth, json={"min_cases": True}).status_code == 422
    if h.mode == "local":
        assert (
            h.api.post(url, headers=h.admin_auth, json={}).json()["code"]
            == "runtime.release_evidence"
        )
        return
    assert (
        h.api.post(url, headers=h.admin_auth, json={"min_cases": 5}).json()["code"]
        == "runtime.release_criteria"
    )
    _, other = principal(h.db, "promoter", Role.ADMIN)
    assert h.api.post(url, headers=other, json={}).status_code == 200
    _, other = principal(h.db, "promoter", Role.ADMIN, tenant="beta")
    assert h.api.post(url, headers=other, json={}).status_code == 404


@remote
def test_a_first_read_cannot_qualify_a_graph_with_a_write(env):
    h = env
    h.spec["cases"] = h.spec["cases"][:1]
    row = job(h)
    drain(h)
    assert get(h, row["id"])["gate"]["passed"]
    res = h.api.post(path(row["id"]), headers=h.admin_auth, json={})
    assert res.status_code == 403 and res.json()["code"] == "runtime.release_coverage"


@remote
def test_pin_is_fail_closed_on_tampering_drift_or_unknown_age(env, monkeypatch):
    h = env
    pin = release(h)
    for prop in [
        "dataset_hash",
        "event_hash",
        "report_hash",
        "scope_hash",
        "benchmark_id",
        "max_age_seconds",
    ]:
        value = {"benchmark_id": "bench_nosuch", "max_age_seconds": 100}.get(prop, "0" * 64)
        cfg = promoted({**pin, prop: value})
        reason = (
            "evidence"
            if prop == "benchmark_id"
            else "scope"
            if prop in {"scope_hash", "max_age_seconds"}
            else "integrity"
        )
        assert status(h, cfg).state == "blocked"
        rejected(h, cfg, reason)
    for change in [
        {"model_url": "https://elsewhere.example/responses"},
        {"model_name": "other"},
        {"input_price_per_million": 1},
        {"output_price_per_million": 0},
    ]:
        cfg = promoted(pin, **change)
        assert status(h, cfg).state == "blocked"
        rejected(h, cfg, "route")
    good = promoted(pin)
    expiry = status(h, good).entries[0].expires_at
    for when in [expiry, expiry - 1000 * pin["max_age_seconds"] - 1]:
        with monkeypatch.context() as patch:
            patch.setattr(promotion, "now_ms", lambda when=when: when)
            assert status(h, good).state == "blocked"
            rejected(h, good, "expired")
    with h.db.transaction(write=True) as s:
        row = s.get(ToolBenchmark, pin["benchmark_id"])
        result = deepcopy(row.results)
        result["predictions"][-1]["choice"] = "stop"
        row.results = result
    assert status(h, good).state == "blocked"
    rejected(h, good, "integrity")
    assert len(h.sent) == 8 and h.stock() == 120 and h.receipts() == 0


@remote
@pytest.mark.parametrize("when", ["before_model", "at_review", "at_apply"])
def test_expiry_is_enforced_by_workers_and_during_review(env, monkeypatch, when):
    h = env
    cfg = promoted(release(h))
    expiry = status(h, cfg).entries[0].expires_at
    h.runtime = Runtime(h.db, cfg)
    h.executor = Executor(h.db, cfg, planner=h.models["candidate"])
    item = h.submit("needs-proof", model="remote")
    if when != "before_model":
        review = h.drain(item)
        assert review.review.state == "pending"
        if when == "at_apply":
            h.approve(review)
    monkeypatch.setattr(promotion, "now_ms", lambda: expiry)
    if when == "at_review":
        with pytest.raises(Problem, match="expired"):
            h.runtime.review(
                h.reviewer,
                item.id,
                DecisionInput(decision="approve", fingerprint=review.review.fingerprint),
            )
    else:
        result = h.drain(item)
        assert result.error == "runtime.release_expired" and result.status == "blocked"
    assert len(h.sent) == (8 if when == "before_model" else 12)
    assert h.receipts() == 0 and h.stock() == 120


@remote
def test_release_scope_and_deployment_validation(env):
    h = env
    pin = release(h)
    with pytest.raises(ValidationError):
        promoted(pin, pin)
    with pytest.raises(ValidationError):
        promoted(pin, runtime_release_required=False, model_release_required=False)
    with pytest.raises(ValidationError):
        promoted(runtime_model_enabled=False)
    cfg = promoted(pin, {**pin, "agent": "different"})
    assert status(h, cfg).state == "partial"
    update_profile(
        h.db,
        cfg,
        h.admin,
        "fulfillment",
        GrantChange(
            revision=2,
            grant=DEFAULTS["fulfillment"].model_copy(
                update={"allow_remote": True, "max_units": 15}
            ),
        ),
    )
    assert status(h, cfg).state == "blocked"
    rejected(h, cfg, "scope")
    with h.db.transaction(write=True) as s:
        row = s.get(ToolBenchmark, pin["benchmark_id"])
        event = s.get(Event, ("alpha", row.event_sequence))
        event.actor = "not-the-worker"
    rejected(h, cfg, "integrity")


@remote
def test_changed_source_is_rejected_by_inspection_and_the_execution_boundary(env):
    h = env
    cfg = promoted(release(h))
    with h.db.transaction(write=True) as s:
        original = s.get(AgentSession, h.task.id)
        original.request = {**original.request, "objective": "changed after review"}
    assert status(h, cfg).state == "blocked"
    rejected(h, cfg, "integrity")
    assert len(h.sent) == 8


@remote
@pytest.mark.parametrize("during_transaction", [True, False])
def test_commit_is_the_boundary_for_expiry(env, monkeypatch, during_transaction):
    h = env
    cfg = promoted(release(h))
    expiry = status(h, cfg).entries[0].expires_at
    h.runtime = Runtime(h.db, cfg)
    h.executor = Executor(h.db, cfg, planner=h.models["candidate"])
    item = h.submit("bounded", model="remote")
    h.approve(h.drain(item))
    reserve = gateway.reserve

    def then_expire(session, row, pending):
        reserve(session, row, pending)
        monkeypatch.setattr(promotion, "now_ms", lambda: expiry)

    if during_transaction:
        monkeypatch.setattr(gateway, "reserve", then_expire)
    assert h.executor.tick()
    if during_transaction:
        assert h.get(item).error == "runtime.release_expired"
        assert h.stock() == 120 and h.receipts() == 0
    else:
        assert h.get(item).step == "verify" and h.receipts() == 1
        monkeypatch.setattr(promotion, "now_ms", lambda: expiry)
        assert status(h, cfg).state == "blocked"
        assert h.drain(item).status == "succeeded"
        assert h.stock() == 117 and h.receipts() == 1
    assert len(h.sent) == 12
