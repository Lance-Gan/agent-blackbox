"""Time-bound branches must run on the durable queues, never on a live tool or payment rail."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from test_agent_runtime import Harness, principal
from test_runtime_adapters import PLANNER, reply, setup, submit

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.commands import Commands
from blackbox.domain import Intent, Role, Status
from blackbox.schema import (
    AgentSession,
    Approval,
    Delivery,
    Event,
    Inventory,
    LedgerEntry,
    Order,
    Run,
    SimulationBranch,
    Tenant,
)
from blackbox.simulation import SessionScenario
from blackbox.worker import Worker

ROOT = "/v1/simulations"


@pytest.fixture
def env(database):
    h = Harness(database, step_delay_ms=0)
    h.cmd = Commands(h.db, h.settings)
    h.worker = Worker(h.db, h.settings)
    h.headers = {**h.op_auth, "Idempotency-Key": "experiment-01"}
    with TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as c:
        h.api = c
        yield h


def drain(h):
    for _ in range(32):
        if not h.worker.tick():
            return
    pytest.fail("Queue did not settle")


def ref(event):
    return {"sequence": event.sequence, "hash": event.hash}


def source_order(h):
    row, _ = h.cmd.submit(
        h.operator,
        Intent(order_id="ORD-7829", amount_cents=500_000, reason="申请原路退款"),
        "source",
    )
    drain(h)
    with h.db.transaction() as s:
        assert s.get(Run, row.id).status == Status.WAITING
        observation = s.scalar(
            select(Event).where(Event.run_id == row.id, Event.kind == "order.read")
        )
        body = {"label": "对照分支", "revision": 1, "event": ref(observation)}
    return row.id, body


def source_session(h):
    source = h.drain(h.submit())
    assert source.status == "awaiting_approval"
    with h.db.transaction() as s:
        point = ref(s.get(Event, ("alpha", source.events[-1])))
    return source, {"label": "库存分支", "revision": 1, "event": point}


def fork(h, kind, source, body, key="experiment-01"):
    return h.api.post(
        ROOT + "/" + kind + "/" + source, json=body, headers={**h.headers, "Idempotency-Key": key}
    )


def detail(h, child):
    return h.api.get(ROOT + "/" + child, headers=h.op_auth).raise_for_status().json()


def assert_order_intact(h, source):
    with h.db.transaction() as s:
        assert not s.scalar(select(func.count()).select_from(LedgerEntry))
        assert not s.scalar(select(func.count()).select_from(Delivery))
        assert s.scalar(select(func.count()).select_from(Approval)) == 1
        assert s.get(Order, ("alpha", "ORD-7829")).refunded_cents == 0
        assert s.get(Run, source).status == Status.WAITING
        assert verify_chain(s, "alpha")["valid"]


@pytest.mark.parametrize(
    ("thresholds", "expected"),
    [
        (None, "approval"),
        ({"auto_limit_cents": 500_000, "hard_limit_cents": 800_000}, "allow"),
        ({"auto_limit_cents": 0, "hard_limit_cents": 499_999}, "deny"),
    ],
)
def test_pinned_policy_preview_execution_idempotency_and_no_live_approval(
    env, thresholds, expected
):
    h = env
    source, body = source_order(h)
    body.update(model="local-v1", thresholds=thresholds)
    preview = (
        h.api.post(f"{ROOT}/orders/{source}/preview", headers=h.op_auth, json=body)
        .raise_for_status()
        .json()
    )
    assert preview["writes"] == 0
    assert preview["baseline"]["verdict"] == "approval"
    assert preview["candidate"]["verdict"] == expected
    with h.db.transaction() as s:
        assert s.scalar(select(func.count()).select_from(Run)) == 1
        assert not s.scalar(select(func.count()).select_from(SimulationBranch))
    result = fork(h, "orders", source, body)
    assert result.status_code == 201, result.text
    branch = result.json()
    assert branch["input_hash"] == preview["input_hash"]
    with h.db.transaction(write=True) as s:
        tenant = s.get(Tenant, "alpha")
        tenant.revision = 2
        tenant.policy = {**tenant.policy, "auto_limit_cents": 1, "hard_limit_cents": 2}
    assert fork(h, "orders", source, body).status_code == 200
    assert fork(h, "orders", source, body, "stale").json()["code"] == "simulation.stale"
    assert fork(h, "orders", source, {**body, "label": "changed"}).status_code == 409
    drain(h)
    view = detail(h, branch["id"])
    assert view["verdict"] == expected and view["verified"] == (expected != "deny")
    assert view["status"] == ("blocked" if expected == "deny" else "succeeded")
    assert view["limits"] == (
        thresholds or {"auto_limit_cents": 100000, "hard_limit_cents": 1000000}
    )
    run = h.api.get("/v1/runs/" + branch["id"], headers=h.op_auth).raise_for_status().json()
    assert run["usage"]["model"] == "local-v1" and run["sandbox"]
    assert run["decision"]["version"] == 1
    assert_order_intact(h, source)


def test_lineage_survives_recursive_forks_and_filters(env):
    h = env
    source, body = source_order(h)
    first = fork(h, "orders", source, {**body, "fault": "timeout_once"}).json()
    drain(h)
    with h.db.transaction() as s:
        event = ref(
            s.scalar(select(Event).where(Event.run_id == first["id"], Event.kind == "order.read"))
        )
    second = (
        fork(h, "orders", first["id"], {**body, "event": event, "fault": "order_frozen"}, "second")
        .raise_for_status()
        .json()
    )
    drain(h)
    assert second["depth"] == 2 and second["root"] == source
    rows = (
        h.api.get(ROOT, params={"kind": "order", "root": source}, headers=h.op_auth)
        .raise_for_status()
        .json()
    )
    assert [r["id"] for r in rows] == [second["id"], first["id"]]
    assert rows[1]["retries"] == 1 and rows[1]["verified"]
    assert rows[0]["reason"] == "order.unavailable" and rows[0]["verdict"] == "deny"
    assert rows[0]["input_hash"] == rows[1]["input_hash"]
    assert "configuration" not in rows[0]
    assert len(h.api.get(ROOT, params={"source": source}, headers=h.op_auth).json()) == 1
    assert_order_intact(h, source)


@pytest.mark.parametrize("kind", ["orders", "sessions"])
def test_event_scope_and_role_guards(env, kind):
    h = env
    source, body = source_order(h) if kind == "orders" else source_session(h)
    if kind == "sessions":
        source = source.id
    path = ROOT + "/" + kind + "/" + source
    _, other = principal(h.db, "outside", Role.ADMIN, tenant="beta")
    _, machine = principal(h.db, "machine", Role.OPERATOR, agent="fulfillment")
    for auth, status in ((other, 404), (h.review_auth, 403), (machine, 403)):
        response = h.api.post(path, json=body, headers={**auth, "Idempotency-Key": "a"})
        assert response.status_code == status, response.text
    assert h.api.get(ROOT, headers=machine).status_code == 403
    assert fork(h, kind, source, {**body, "model": "remote"}).status_code == 422
    assert fork(h, kind, source, {**body, "inputs": {}}).status_code == 422
    point = {**body["event"], "hash": "f" * 64}
    assert fork(h, kind, source, {**body, "event": point}).status_code in (409, 422)
    branch = fork(h, kind, source, body).raise_for_status().json()
    assert h.api.get(ROOT + "/" + branch["id"], headers=other).status_code == 404
    assert h.api.get(ROOT, headers=other).json() == []
    assert h.api.get(ROOT + "/" + branch["id"], headers=machine).status_code == 403


@pytest.mark.parametrize("kind", ["orders", "sessions"])
@pytest.mark.parametrize(
    "fault", ["lease_loss", "timeout_once", "timeout_always", "verify_mismatch"]
)
def test_isolated_faults_on_both_leased_queues(env, kind, fault):
    h = env
    if kind == "orders":
        source, body = source_order(h)
    else:
        original, body = source_session(h)
        source = original.id
    child = fork(h, kind, source, {**body, "fault": fault}).raise_for_status().json()["id"]

    def execute():
        if kind == "orders":
            drain(h)
        else:
            for _ in range(30):
                if not h.executor.tick():
                    return
            pytest.fail("Executor did not settle")

    execute()
    model = Run if kind == "orders" else AgentSession
    if fault == "lease_loss":
        with h.db.transaction(write=True) as s:
            item = s.get(model, child)
            assert item.lease
            item.lease_until = 0
        execute()
    result = detail(h, child)
    assert result["recoveries"] == (1 if fault == "lease_loss" else 0)
    if fault == "timeout_once":
        assert result["retries"] == 1
    if fault == "timeout_always":
        assert result["retries"] == h.settings.max_attempts - 1
    good = fault in ("lease_loss", "timeout_once")
    assert result["verified"] == good
    assert result["has_snapshot"] == (fault != "timeout_always")
    assert result["status"] == ("succeeded" if good else "failed")
    if good:
        assert result["verdict"] == "approval"
    if kind == "orders":
        assert_order_intact(h, source)
    else:
        assert h.get(original).status == "awaiting_approval"
        assert h.stock() == 120 and h.receipts() == 0
        with h.db.transaction() as s:
            assert verify_chain(s, "alpha")["valid"]


def test_session_branch_compares_early_stop_budget_and_never_reads_current_stock(env, monkeypatch):
    h = env
    original, body = source_session(h)
    with h.db.transaction(write=True) as s:
        s.get(Inventory, ("alpha", "SKU-1001")).available = 2
    monkeypatch.setattr(
        "blackbox.runtime.gateway.read_native", lambda *_: pytest.fail("Business read")
    )
    monkeypatch.setattr(
        "blackbox.runtime.gateway.reserve", lambda *_: pytest.fail("Business reservation")
    )
    monkeypatch.setattr(
        "blackbox.runtime.gateway.receipt", lambda *_: pytest.fail("Business receipt")
    )
    for i, settings in enumerate(
        ({}, {"model": "local-v1", "available": 0}, {"available": 0}, {"max_units": 1})
    ):
        branch = (
            fork(h, "sessions", original.id, {**body, **settings}, f"scenario-{i}")
            .raise_for_status()
            .json()
        )
        child, created = h.runtime.fork(
            h.operator, original.id, SessionScenario(**{**body, **settings}), f"scenario-{i}"
        )
        assert not created and child.id == branch["id"]
        h.drain(child)
    rows = (
        h.api.get(ROOT, params={"root": original.id}, headers=h.op_auth).raise_for_status().json()
    )
    assert len({r["input_hash"] for r in rows}) == 1
    budget, v2, v1, control = rows
    assert control["verified"] and control["units"] == 10 and control["result"]["remaining"] == 117
    assert budget["reason"] == "runtime.unit_limit"
    assert v1["reason"] == v2["reason"] == "runtime.stock_insufficient"
    assert v1["units"] == 5 and v2["units"] == 3
    assert "delivery.quote" not in v2["calls"] and v1["calls"][1] == "delivery.quote"
    assert h.stock() == 2 and h.receipts() == 0


def test_no_look_ahead_and_no_invented_inputs(env):
    h = env
    row, body = source_session(h)
    with h.db.transaction() as s:
        first = ref(s.get(Event, ("alpha", row.events[0])))
        observed = ref(s.get(Event, ("alpha", row.events[2])))
    assert (
        fork(h, "sessions", row.id, {**body, "event": first}).json()["code"]
        == "simulation.no_observation"
    )
    assert (
        fork(h, "sessions", row.id, {**body, "event": observed, "available": 10}).json()["code"]
        == "simulation.no_stock"
    )
    assert (
        fork(h, "sessions", row.id, {**body, "max_steps": 16}).json()["code"] == "simulation.limit"
    )
    assert fork(h, "sessions", row.id, {**body, "revision": 0}).json()["code"] == "simulation.stale"
    branch, _ = h.runtime.fork(
        h.operator, row.id, SessionScenario(**{**body, "event": observed}), "fork"
    )
    after = h.drain(branch)
    assert after.status == "blocked" and after.error == "simulation.unobserved"
    assert [entry.tool for entry in after.history] == ["catalog.lookup"]


def test_recorded_https_tools_and_remote_session_replay_do_not_escape(database):
    calls = []

    def handler(request):
        calls.append(str(request.url))
        body = json.loads(request.content)
        if str(request.url) == PLANNER:
            return httpx.Response(200, json=reply(json.loads(body["input"])["options"][0]["name"]))
        output = {"tier": "gold"} if body["tool"] == "crm.lookup" else {"percent": 15}
        return httpx.Response(200, json={"call_id": body["call_id"], "output": output})

    h = setup(database, handler)
    original = h.drain(submit(h))
    assert original.status == "succeeded" and len(calls) == 4
    with h.db.transaction() as s:
        event = ref(s.get(Event, ("alpha", original.events[-1])))
    branch, _ = h.runtime.fork(
        h.operator, original.id, SessionScenario(label="local", event=event, revision=1), "local"
    )
    result = h.drain(branch)
    assert result.status == "succeeded" and result.result == {"percent": 15}
    assert result.model_calls == 0 and len(calls) == 4


@pytest.mark.parametrize("kind", ["orders", "sessions"])
def test_mutating_a_pinned_configuration_fails_closed(env, kind):
    h = env
    row, body = source_order(h) if kind == "orders" else source_session(h)
    source = row if kind == "orders" else row.id
    child = fork(h, kind, source, body).raise_for_status().json()["id"]
    with h.db.transaction(write=True) as s:
        item = s.get(SimulationBranch, child)
        item.configuration = {**item.configuration, "label": "mutated"}
    if kind == "orders":
        drain(h)
    else:
        h.executor.tick()
    with h.db.transaction() as s:
        item = s.get(Run if kind == "orders" else AgentSession, child)
        assert item.error == "simulation.integrity" and item.status in ("failed", "blocked")
    assert h.api.get(ROOT + "/" + child, headers=h.op_auth).status_code == 409


@pytest.mark.parametrize(
    ("kind", "expected"), [("orders", "credential.inactive"), ("sessions", "runtime.actor_revoked")]
)
def test_real_revocation_wins_over_pending_simulation(env, kind, expected):
    from blackbox.schema import Credential

    h = env
    value, body = source_order(h) if kind == "orders" else source_session(h)
    source = value if kind == "orders" else value.id
    branch = fork(h, kind, source, body).raise_for_status().json()
    with h.db.transaction(write=True) as s:
        s.get(Credential, h.operator.credential).revoked_at = 1
    if kind == "orders":
        drain(h)
    else:
        h.executor.tick()
    result = h.api.get(ROOT + "/" + branch["id"], headers=h.admin_auth).raise_for_status().json()
    assert result["status"] == "blocked" and result["reason"] == expected
    assert not h.receipts()


def test_stale_write_privilege_cannot_be_restored_by_an_experimental_grant(env):
    h = env
    source, body = source_order(h)
    requested = {**body, "agent_grant": {"allow_refunds": True}}
    child = fork(h, "orders", source, requested).raise_for_status().json()["id"]
    with h.db.transaction(write=True) as s:
        tenant = s.get(Tenant, "alpha")
        tenant.revision += 1
        tenant.policy = {
            **tenant.policy,
            "agent_grants": {"refund-assistant": {"allow_refunds": False}},
        }
    drain(h)
    assert detail(h, child)["reason"] == "agent.read_only"
    preview = (
        h.api.post(
            f"{ROOT}/orders/{source}/preview", headers=h.op_auth, json={**requested, "revision": 2}
        )
        .raise_for_status()
        .json()
    )
    assert preview["candidate"]["rule"] == "agent.read_only"
    assert_order_intact(h, source)


def test_nested_session_branch_only_reuses_observed_values_and_binds_its_new_origin(env):
    h = env
    original, body = source_session(h)
    a, _ = h.runtime.fork(h.operator, original.id, SessionScenario(**body, available=9), "first")
    first = h.drain(a)
    assert first.result["remaining"] == 6
    with h.db.transaction() as s:
        point = ref(s.get(Event, ("alpha", first.events[-1])))
    b, _ = h.runtime.fork(
        h.operator, first.id, SessionScenario(**{**body, "event": point}), "second"
    )
    second = h.drain(b)
    assert second.result["remaining"] == 6
    assert second.result["reservation_id"] != first.result["reservation_id"]
    details = detail(h, second.id)
    assert (
        details["source"] == first.id and details["root"] == original.id and details["depth"] == 2
    )
    assert details["input_hash"] != detail(h, first.id)["input_hash"]
    assert h.receipts() == 0 and h.stock() == 120


def test_preview_and_execution_bind_the_same_frozen_state_and_separate_keys(env):
    h = env
    source, body = source_order(h)
    body["fault"] = "order_frozen"
    body["label"] = "replay test@example.com"
    preview = (
        h.api.post(f"{ROOT}/orders/{source}/preview", headers=h.op_auth, json=body)
        .raise_for_status()
        .json()
    )
    assert (
        preview["baseline"]["verdict"] == "approval" and preview["candidate"]["verdict"] == "deny"
    )
    child = fork(h, "orders", source, body).raise_for_status().json()
    assert "test@example" not in json.dumps(child)
    assert fork(h, "orders", source, {**body, "fault": "none"}).status_code == 409
    drain(h)
    assert detail(h, child["id"])["reason"] == preview["candidate"]["rule"]
    assert_order_intact(h, source)


def test_session_search_keeps_tenant_and_cursor_scope_for_replay(env):
    h = env
    source, body = source_session(h)
    fork(h, "sessions", source.id, body).raise_for_status()
    h.drain(source)

    def search(auth, **query):
        return (
            h.api.post("/v1/runtime/sessions/search", headers=auth, json=query)
            .raise_for_status()
            .json()
        )

    live = search(h.op_auth, sandbox=False, q="SKU-1001")
    assert len(live["items"]) == 1 and live["items"][0]["id"] == source.id
    first = search(h.op_auth, limit=1, q="库存")
    assert first["items"][0]["sandbox"]
    second = search(h.op_auth, limit=1, q="库存", before=first["next_cursor"])
    assert second["items"] == live["items"] and second["next_cursor"] is None
    assert not search(h.op_auth, q="%")["items"]
    _, foreign = principal(h.db, "other", Role.ADMIN, tenant="beta")
    assert not search(foreign, q="SKU-1001")["items"]
    _, scoped = principal(h.db, "agent-limit", Role.OPERATOR, agent="fulfillment")
    assert not search(scoped, q="SKU-1001")["items"]
