"""Non-executing planning and optional compare-and-submit contract."""

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from test_agent_runtime import INPUT, REQUEST, SESSIONS, Harness, principal
from test_runtime_adapters import CONFIG

from blackbox.api import create_app
from blackbox.domain import Problem, Role, digest
from blackbox.runtime.catalog import DEFAULTS, update_profile
from blackbox.runtime.contracts import Grant, GrantChange, SessionRequest
from blackbox.schema import AgentSession, Credential, Event, Inventory, Reservation, Tenant

PREVIEW = SESSIONS + "/preview"
HEADER = "X-Blackbox-Preview"


@pytest.fixture
def h(database):
    env = Harness(database)
    with TestClient(create_app(env.settings, env.db), base_url=env.settings.public_url) as client:
        env.api = client
        yield env


def snapshot(h):
    with h.db.transaction() as session:
        return (
            *(
                session.scalar(select(func.count()).select_from(model))
                for model in (AgentSession, Reservation, Event)
            ),
            [
                (i.sku, i.version, i.available)
                for i in session.scalars(
                    select(Inventory).order_by(Inventory.tenant, Inventory.sku)
                )
            ],
        )


def test_no_inventory_or_model_read_no_mutation_and_one_start(h):
    before = snapshot(h)
    body = {
        **REQUEST,
        "objective": "contact help@example.org token=fake",
        "inputs": {**INPUT, "sku": "missing"},
    }
    res = h.api.post(PREVIEW, headers=h.op_auth, json=body).raise_for_status()
    assert "example.org" not in res.text and "fake" not in res.text
    plan = res.json()
    assert plan["request"]["objective"] == "contact [email] [redacted]"
    assert plan["fingerprint"] == digest([plan["request"], plan["binding"]])
    assert plan["requires_approval"] and not plan["warnings"]
    assert plan["minimum_units"] == 10 and len(plan["required"]) == 4
    assert plan["candidates"] == [
        {"tool": "catalog.lookup", "arguments": {"sku": "missing"}, "effect": "read", "units": 1}
    ]
    assert snapshot(h) == before and not h.executor.tick()
    headers = {**h.op_auth, HEADER: plan["fingerprint"], "Idempotency-Key": "plan-a"}
    bad_request = {**body, "max_units": 9}
    assert (
        h.api.post(SESSIONS, headers=headers, json=bad_request).json()["code"]
        == "runtime.preview_changed"
    )
    assert snapshot(h) == before
    started = h.api.post(SESSIONS, headers=headers, json=plan["request"]).raise_for_status().json()
    assert started["fingerprint"] == plan["fingerprint"] and started["request"] == plan["request"]
    assert h.api.post(SESSIONS, headers=headers, json=plan["request"]).status_code == 200
    assert (
        h.api.post(
            SESSIONS, headers={**headers, HEADER: "0" * 64}, json=plan["request"]
        ).status_code
        == 409
    )
    assert snapshot(h)[0] == 1


def test_required_path_excludes_optional_observations_and_preserves_effective_budget(h):
    read = {
        **REQUEST,
        "target": "catalog.lookup",
        "observations": ["delivery.quote"],
        "model": "sdk",
        "max_steps": 16,
        "timeout_seconds": 86400,
        "max_units": 1,
    }
    p = h.api.post(PREVIEW, headers=h.op_auth, json=read).raise_for_status().json()
    assert [t["name"] for t in p["binding"]["tools"]] == ["catalog.lookup", "delivery.quote"]
    assert p["required"] == ["catalog.lookup"] and p["minimum_units"] == 1
    assert p["binding"]["limits"] == {"steps": 8, "units": 1, "seconds": 1800}
    assert not p["warnings"] and not p["requires_approval"] and not p["external_reads"]
    assert not p["remote_model"]
    warn = {**REQUEST, "max_units": 9, "max_steps": 3, "inputs": {**INPUT, "quantity": 51}}
    p = h.api.post(PREVIEW, headers=h.op_auth, json=warn).raise_for_status().json()
    assert p["warnings"] == ["runtime.step_limit", "runtime.unit_limit", "runtime.quantity_limit"]
    assert h.drain(h.submit(inputs=warn["inputs"])).error == "runtime.quantity_limit"


def test_same_authorization_and_schema_as_submission(h):
    actor, headers = principal(h.db, "scoped", Role.OPERATOR, agent="stock-reader")
    assert h.api.post(PREVIEW, headers=headers, json=REQUEST).json()["code"] == "agent_scope"
    assert h.api.post(PREVIEW, headers=h.review_auth, json=REQUEST).status_code == 403
    assert (
        h.api.post(
            PREVIEW, headers=h.op_auth, json={**REQUEST, "inputs": {**INPUT, "quantity": True}}
        ).status_code
        == 422
    )
    scoped = {
        **REQUEST,
        "agent": "stock-reader",
        "target": "catalog.lookup",
        "inputs": {"sku": "SKU-1002"},
    }
    assert h.api.post(PREVIEW, headers=headers, json=scoped).is_success
    assert (
        h.api.post(PREVIEW, headers=headers, json={**REQUEST, "agent": "stock-reader"}).status_code
        == 403
    )
    with h.db.transaction(write=True) as s:
        s.get(Credential, actor.credential).revoked_at = 1
        tenant = s.get(Tenant, "alpha")
        tenant.policy = {**tenant.policy, "suspended": True}
    with pytest.raises(Problem) as rejected:
        h.runtime.preview(actor, SessionRequest(**scoped))
    assert rejected.value.code == "runtime.actor_revoked"
    assert (
        h.api.post(PREVIEW, headers=h.op_auth, json=REQUEST).json()["code"] == "runtime.suspended"
    )


def test_changed_grant_fails_closed_but_identical_retry_finds_original_session(h):
    preview = h.api.post(PREVIEW, headers=h.op_auth, json=REQUEST).raise_for_status().json()
    headers = {**h.op_auth, "Idempotency-Key": "original", HEADER: preview["fingerprint"]}
    prior = h.api.post(SESSIONS, headers=headers, json=REQUEST).raise_for_status().json()
    update_profile(
        h.db,
        h.settings,
        h.admin,
        "fulfillment",
        GrantChange(revision=1, grant=DEFAULTS["fulfillment"]),
    )
    retried = h.api.post(SESSIONS, headers=headers, json=REQUEST)
    assert retried.status_code == 200 and retried.json()["id"] == prior["id"]
    headers["Idempotency-Key"] = "new"
    assert (
        h.api.post(SESSIONS, headers=headers, json=REQUEST).json()["code"]
        == "runtime.preview_changed"
    )
    for malformed in ("abc", "", "0" * 63, "F" * 64):
        assert (
            h.api.post(SESSIONS, headers={**headers, HEADER: malformed}, json=REQUEST).status_code
            == 422
        )
    double = [*headers.items(), (HEADER, preview["fingerprint"])]
    assert h.api.post(SESSIONS, headers=double, json=REQUEST).status_code == 422
    assert snapshot(h)[0] == 1
    updated = h.api.post(PREVIEW, headers=h.op_auth, json=REQUEST).raise_for_status().json()
    assert updated["fingerprint"] != preview["fingerprint"]
    assert (
        h.api.post(
            SESSIONS, headers={**headers, HEADER: updated["fingerprint"]}, json=REQUEST
        ).status_code
        == 201
    )


def test_external_routes_hide_secrets_pin_prices_and_allow_key_rotation(database):
    h = Harness(database, **CONFIG)
    update_profile(
        h.db,
        h.settings,
        h.admin,
        "crm-agent",
        GrantChange(
            revision=0, grant=Grant(tools=["pricing.discount", "crm.lookup"], allow_remote=True)
        ),
    )
    spec = SessionRequest(
        agent="crm-agent",
        model="remote",
        objective="quote",
        target="pricing.discount",
        inputs={"customer": "buyer"},
    )
    p = h.runtime.preview(h.operator, spec)
    assert p.external_reads == ["crm.lookup", "pricing.discount"]
    assert p.remote_model == "pinned-reasoner" and p.minimum_units == 4
    assert "secret" not in p.model_dump_json() and "https://" not in json.dumps(p.model_dump())
    for field, value in (
        ("input_price_per_million", 3),
        ("runtime_tools_url", "https://rotated.example/read"),
        ("model_name", "other"),
    ):
        h.runtime.settings = h.settings.model_copy(update={field: value})
        with pytest.raises(Problem) as exc:
            h.runtime.submit(h.operator, spec, "job", preview_hash=p.fingerprint)
        assert exc.value.code == "runtime.preview_changed" and snapshot(h)[0] == 0
    h.runtime.settings = h.settings.model_copy(update={"runtime_tools_key": "new-key"})
    row, created = h.runtime.submit(h.operator, spec, "job", preview_hash=p.fingerprint)
    assert created and row.fingerprint == p.fingerprint


def test_redaction_converges_before_pin_and_remains_inside_wire_contract(h):
    broken = {**REQUEST, "objective": "tok\nen=VALUE alpha"}
    preview = h.api.post(PREVIEW, headers=h.op_auth, json=broken).raise_for_status().json()
    assert preview["request"]["objective"] == "[redacted] alpha"
    headers = {**h.op_auth, "Idempotency-Key": "sanitized", HEADER: preview["fingerprint"]}
    row = h.api.post(SESSIONS, headers=headers, json=preview["request"]).raise_for_status().json()
    assert row["fingerprint"] == preview["fingerprint"]
    before = snapshot(h)
    too_long = {**REQUEST, "objective": "token=x " * 60}
    assert h.api.post(PREVIEW, headers=h.op_auth, json=too_long).status_code == 422
    assert (
        h.api.post(
            SESSIONS, headers={**h.op_auth, "Idempotency-Key": "oversize"}, json=too_long
        ).status_code
        == 422
    )
    assert snapshot(h) == before
    sdk = h.submit(model="sdk")
    url = SESSIONS + "/" + sdk.id + "/proposals"
    candidate = sdk.candidates[0]
    first = {"turn": sdk.turn, "tool": candidate.tool, "arguments": candidate.arguments}
    assert (
        h.api.post(url, headers=h.op_auth, json={**first, "rationale": "token=x " * 30}).status_code
        == 422
    )
    ok = (
        h.api.post(url, headers=h.op_auth, json={**first, "rationale": "tok\nen=VALUE ready"})
        .raise_for_status()
        .json()
    )
    assert ok["pending"]["rationale"] == "[redacted] ready"
