"""End-to-end safety invariants for non-financial tool sessions on both SQL dialects."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import Actor, DecisionInput, Problem, Role
from blackbox.identity import issue
from blackbox.runtime.catalog import DEFAULTS, update_profile
from blackbox.runtime.commands import Runtime
from blackbox.runtime.contracts import GrantChange, SessionRequest
from blackbox.runtime.state import describe, integrity
from blackbox.runtime.worker import Executor
from blackbox.schema import AgentSession, Credential, Inventory, Reservation, Tenant

INPUT = {"sku": "SKU-1001", "quantity": 3, "region": "east"}
REQUEST = {
    "agent": "fulfillment",
    "target": "inventory.reserve",
    "objective": "确认库存，计算运费并申请预留",
    "inputs": INPUT,
}
ROOT = "/v1/runtime"
SESSIONS = ROOT + "/sessions"


def principal(db, subject, role, *, tenant="alpha", agent=None):
    identity = Actor(subject=subject, role=role, agent=agent, tenant=tenant)
    with db.transaction(write=True) as s:
        cred, key = issue(s, identity, issuer="test", ttl_seconds=3600)
    return identity.model_copy(update={"credential": cred.id}), {"Authorization": "Bearer " + key}


class Harness:
    def __init__(self, db, **kwargs):
        self.db = db
        self.settings = Settings(_env_file=None, mode="self-hosted", backoff_ms=0, **kwargs)
        self.runtime = Runtime(db, self.settings)
        self.executor = Executor(db, self.settings)
        self.admin, self.admin_auth = principal(db, "manager", Role.ADMIN)
        self.operator, self.op_auth = principal(db, "planner", Role.OPERATOR)
        self.reviewer, self.review_auth = principal(db, "reviewer", Role.REVIEWER)
        for agent, grant in DEFAULTS.items():
            update_profile(
                db, self.settings, self.admin, agent, GrantChange(revision=0, grant=grant)
            )

    def submit(self, key="order-123", **overrides):
        return self.runtime.submit(self.operator, SessionRequest(**{**REQUEST, **overrides}), key)[
            0
        ]

    def get(self, item):
        with self.db.transaction() as s:
            row = s.get(AgentSession, item.id)
            integrity(s, row)
            return describe(row)

    def drain(self, item):
        for _ in range(50):
            if not self.executor.tick():
                return self.get(item)
        pytest.fail("Session failed to settle")

    def approve(self, item):
        return self.runtime.review(
            self.reviewer,
            item.id,
            DecisionInput(decision="approve", fingerprint=item.review.fingerprint),
        )

    def stock(self, sku="SKU-1001"):
        with self.db.transaction() as s:
            return s.get(Inventory, ("alpha", sku)).available

    def receipts(self):
        with self.db.transaction() as s:
            return s.scalar(select(func.count()).select_from(Reservation))


@pytest.fixture
def env(database):
    return Harness(database)


@pytest.fixture
def api(env):
    with TestClient(create_app(env.settings, env.db), base_url=env.settings.public_url) as c:
        yield c


def test_full_lifecycle_has_bound_evidence_and_verified_business_receipt(env, api):
    headers = {**env.op_auth, "Idempotency-Key": "one"}
    catalog = api.get(ROOT + "/catalog", headers=headers).raise_for_status().json()
    assert len(catalog["tools"]) == 4 and catalog["remote_model"] is None
    assert all(not item["input_schema"]["additionalProperties"] for item in catalog["tools"])
    start = api.post(SESSIONS, headers=headers, json=REQUEST)
    assert start.status_code == 201
    assert api.post(SESSIONS, headers=headers, json=REQUEST).status_code == 200
    assert (
        api.post(SESSIONS, headers=headers, json={**REQUEST, "objective": "different"}).status_code
        == 409
    )
    item = env.drain(env.submit(key="one"))
    assert item.status == "awaiting_approval" and item.spent == 5 and env.receipts() == 0
    assert item.pending.arguments == {
        "sku": "SKU-1001",
        "warehouse": "SHA-01",
        "quantity": 3,
        "available": 120,
        "stock_version": 1,
        "fee_cents": 1000,
    }
    endpoint = SESSIONS + "/" + item.id
    assert api.get(endpoint, headers=headers).json() == item.model_dump()
    assert (
        api.get(SESSIONS + "?status=awaiting_approval", headers=env.review_auth).json()[0]["id"]
        == item.id
    )
    body = {"decision": "approve", "fingerprint": item.review.fingerprint}
    assert api.post(endpoint + "/decision", headers=env.op_auth, json=body).status_code == 403
    assert (
        api.post(
            endpoint + "/decision", headers=env.review_auth, json={**body, "fingerprint": "0" * 64}
        ).status_code
        == 409
    )
    assert api.post(endpoint + "/decision", headers=env.review_auth, json=body).status_code == 200
    assert api.post(endpoint + "/decision", headers=env.review_auth, json=body).status_code == 409
    assert env.executor.tick()
    assert env.stock() == 117 and env.receipts() == 1
    assert api.post(endpoint + "/cancel", headers=headers).status_code == 409
    final = env.drain(item)
    assert final.result == {
        "reserved": 3,
        "remaining": 117,
        "version": 2,
        "reservation_id": item.id,
    }
    assert final.spent == 10 and final.count == 4 and final.status == "succeeded"
    log = api.get(endpoint + "/events", headers=headers).raise_for_status().json()
    assert [e["sequence"] for e in log] == final.events
    assert [e["kind"] for e in log[-4:]] == [
        "runtime.approval_requested",
        "runtime.approved",
        "runtime.committed",
        "runtime.succeeded",
    ]
    assert not {"credential", "reviewer_credential", "lease", "request_hash"} & start.json().keys()
    assert api.get(ROOT + "/inventory", headers=headers).json()[0]["available"] == 117
    with env.db.transaction() as s:
        assert verify_chain(s, "alpha")["valid"]
        assert s.get(Inventory, ("beta", "SKU-1001")).available == 120


def test_role_scope_tenant_and_profile_concurrency(env, api):
    _, foreign = principal(env.db, "planner", Role.ADMIN, tenant="beta")
    _, viewer = principal(env.db, "visitor", Role.VIEWER)
    _, scoped = principal(env.db, "reader", Role.OPERATOR, agent="stock-reader")
    item = env.submit()
    for headers in (scoped, foreign):
        assert api.get(SESSIONS, headers=headers).json() == []
        assert api.get(SESSIONS + "/" + item.id, headers=headers).status_code == 404
    assert api.get(ROOT + "/inventory", headers=scoped).status_code == 403
    catalog = api.get(ROOT + "/catalog", headers=scoped).json()
    assert [p["agent"] for p in catalog["profiles"]] == ["stock-reader"]
    assert all(tool["manifest"]["effect"] == "read" for tool in catalog["tools"])
    assert api.get(ROOT + "/catalog", headers=foreign).json()["profiles"] == []
    for who in (scoped, viewer, env.review_auth):
        assert (
            api.post(
                SESSIONS, headers={**who, "Idempotency-Key": "denied"}, json=REQUEST
            ).status_code
            == 403
        )
    read = {
        **REQUEST,
        "agent": "stock-reader",
        "target": "inventory.check",
        "inputs": {"sku": "SKU-1001"},
    }
    assert (
        api.post(SESSIONS, headers={**scoped, "Idempotency-Key": "read"}, json=read).status_code
        == 201
    )
    grant = ROOT + "/agents/stock-reader"
    body = {"revision": 1, "grant": {"tools": ["catalog.lookup"]}}
    assert api.put(grant, headers=env.op_auth, json=body).status_code == 403
    assert api.put(grant, headers=env.admin_auth, json=body).json()["revision"] == 2
    assert api.put(grant, headers=env.admin_auth, json=body).status_code == 409
    env.drain(item)
    assert api.get(SESSIONS, headers=scoped).json()[0]["error"] == "runtime.grant_changed"
    assert (
        api.post(SESSIONS, headers={**foreign, "Idempotency-Key": "read"}, json=read).status_code
        == 403
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"inputs": {**INPUT, "quantity": True}},
        {"inputs": {**INPUT, "quantity": "3"}},
        {"inputs": {**INPUT, "quantity": 0}},
        {"inputs": {**INPUT, "stock_version": 1}},
        {"inputs": {**INPUT, "region": "unknown"}},
        {"inputs": {**INPUT, "sku": "password=secret"}},
        {"target": "payments.refund"},
        {"target": "inventory.reserve", "agent": "stock-reader"},
        {"target": "inventory.check", "observations": ["inventory.reserve"]},
        {"inputs": {"sku": "SKU-1001"}},
        {"model": "remote"},
    ],
)
def test_typed_inputs_never_grant_authority(env, changes):
    with pytest.raises(Problem):
        env.submit(**changes)
    assert not env.executor.tick() and env.stock() == 120


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"max_steps": 1}, "runtime.step_limit"),
        ({"max_units": 4}, "runtime.unit_limit"),
        ({"inputs": {**INPUT, "sku": "SKU-1002", "quantity": 10}}, "runtime.stock_insufficient"),
        ({"inputs": {**INPUT, "quantity": 51}}, "runtime.quantity_limit"),
        ({"inputs": {**INPUT, "sku": "missing"}}, "runtime.product_missing"),
    ],
)
def test_deterministic_limits_and_observations(env, change, reason):
    row = env.drain(env.submit(**change))
    assert row.status == "blocked" and row.error == reason and env.receipts() == 0
    if reason == "runtime.stock_insufficient":
        assert [t.tool for t in row.history] == ["catalog.lookup", "inventory.check"]
        v1 = env.drain(env.submit(key="old", model="local-v1", **change))
        assert v1.count == 3 and v1.error == reason and v1.spent > row.spent


def test_sessions_and_financial_runs_share_the_same_capacity(env):
    from blackbox.commands import Commands
    from blackbox.domain import Intent

    env.settings.max_active_runs = 1
    commands = Commands(env.db, env.settings)
    row = env.submit()
    with pytest.raises(Problem) as capped:
        commands.submit(env.operator, Intent(order_id="ORD-7829", amount_cents=100), "refund")
    assert capped.value.status == 429
    env.runtime.cancel(env.operator, row.id)
    commands.submit(env.operator, Intent(order_id="ORD-7829", amount_cents=100), "refund")
    with pytest.raises(Problem) as capped:
        env.submit(key="second")
    assert capped.value.status == 429


def test_two_replicas_cannot_consume_one_version_twice(env):
    first = env.submit()
    second = env.submit(key="other")
    env.approve(env.drain(first))
    env.approve(env.get(second))
    a, b = env.executor.claim(), env.executor.claim()
    assert {a.id, b.id} == {first.id, second.id}
    rendezvous = Barrier(2)

    def execute(row):
        rendezvous.wait(timeout=10)
        Executor(env.db, env.settings).process(row)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(execute, [a, b]))
    results = [env.drain(first), env.get(second)]
    assert {r.status for r in results} == {"succeeded", "blocked"}
    assert {r.error for r in results} == {None, "runtime.stock_changed"}
    assert env.stock() == 117 and env.receipts() == 1


def test_machine_identifiers_with_long_numeric_components_remain_verifiable(env, monkeypatch):
    from blackbox.runtime.contracts import Port

    generated = "ses_de544dc81ec347629442905d42806ead"
    assert Port(kind="session_id").accepts(generated)
    assert not Port(kind="session_id").accepts("ses_13512341234")
    assert not Port(kind="string").accepts("13512341234")
    monkeypatch.setattr("blackbox.runtime.commands.uid", lambda _prefix: generated)
    row = env.drain(env.approve(env.drain(env.submit())))
    assert row.status == "succeeded" and row.result["reservation_id"] == generated
    assert env.stock() == 117 and env.receipts() == 1


def test_crash_before_and_after_write_recovers_without_redispatch(env):
    item = env.approve(env.drain(env.submit()))
    stale = env.executor.claim()
    assert stale.step == "apply"
    with env.db.transaction(write=True) as s:
        s.get(AgentSession, item.id).lease_until = 0
    replacement = Executor(env.db, env.settings)
    current = replacement.claim()
    env.executor.process(stale)
    assert env.stock() == 120
    replacement.process(current)
    assert env.receipts() == 1 and env.stock() == 117
    verify = replacement.claim()
    assert verify.step == "verify"
    with env.db.transaction(write=True) as s:
        s.get(AgentSession, item.id).lease_until = 0
        s.get(Credential, env.operator.credential).revoked_at = 1
    row = env.drain(item)
    assert row.status == "succeeded" and row.recoveries == 2
    replacement.process(verify)
    assert env.receipts() == 1 and env.stock() == 117


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ("operator", "runtime.actor_revoked"),
        ("reviewer", "runtime.reviewer_revoked"),
        ("grant", "runtime.grant_changed"),
        ("workspace", "runtime.approval_changed"),
        ("payload", "runtime.checkpoint_changed"),
        ("suspend", "runtime.suspended"),
    ],
)
def test_gateway_rechecks_evidence_after_review(env, change, reason):
    item = env.approve(env.drain(env.submit()))
    if change == "grant":
        update_profile(
            env.db,
            env.settings,
            env.admin,
            "fulfillment",
            GrantChange(revision=1, grant=DEFAULTS["stock-reader"]),
        )
    else:
        with env.db.transaction(write=True) as s:
            if change in ("operator", "reviewer"):
                s.get(Credential, getattr(env, change).credential).revoked_at = 1
            if change == "workspace":
                s.get(Tenant, "alpha").revision += 1
            if change == "suspend":
                row = s.get(Tenant, "alpha")
                row.policy = {**row.policy, "suspended": True}
            if change == "payload":
                target = s.get(AgentSession, item.id)
                payload = deepcopy(target.pending)
                payload["arguments"]["quantity"] = 12
                target.pending = payload
    result = env.drain(item)
    assert result.status == "blocked" and result.error == reason and env.receipts() == 0


def test_explicit_sdk_turn_accepts_only_matching_facts_and_exact_duplicates(env, api):
    row = env.submit(model="sdk", target="inventory.check", inputs={"sku": "SKU-1001"})

    def propose(item, **updates):
        candidate = item.candidates[0]
        body = {
            "turn": item.turn,
            "arguments": candidate.arguments,
            "tool": candidate.tool,
            "rationale": "use authorized data",
            **updates,
        }
        return api.post(SESSIONS + "/" + row.id + "/proposals", headers=env.op_auth, json=body)

    assert row.status == "awaiting_input" and row.candidates[0].tool == "catalog.lookup"
    assert propose(row).json()["step"] == "invoke"
    second = env.drain(row)
    assert propose(row).json()["turn"] == second.turn
    assert propose(row, rationale="a competing turn").status_code == 409
    assert second.candidates[0].arguments == {"sku": "SKU-1001", "warehouse": "SHA-01"}
    assert propose(second).status_code == 200
    assert env.drain(row).status == "succeeded"
    row = env.submit(key="bad", model="sdk")
    wrong = propose(row, arguments={"sku": "SKU-1002"}).json()
    assert wrong["status"] == "blocked" and wrong["error"] == "runtime.arguments_changed"
    assert env.receipts() == 0


def test_review_independence_rejection_cancellation_and_expiry(env, monkeypatch):
    own, _ = principal(env.db, "planner", Role.ADMIN)
    waiting = env.drain(env.submit())
    reject = DecisionInput(decision="reject", fingerprint=waiting.review.fingerprint)
    with pytest.raises(Problem, match="Independent"):
        env.runtime.review(own, waiting.id, reject)
    assert env.runtime.review(env.reviewer, waiting.id, reject).status == "rejected"
    another = env.submit(key="cancel")
    claim = env.executor.claim()
    env.runtime.cancel(env.operator, another.id)
    env.executor.process(claim)
    assert env.get(another).status == "cancelled"
    timeout = env.drain(env.submit(key="timeout"))
    monkeypatch.setattr("blackbox.runtime.worker.now_ms", lambda: timeout.deadline + 1)
    assert env.drain(timeout).status == "expired"
    assert env.receipts() == 0
