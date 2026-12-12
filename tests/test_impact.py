"""A preview only reasons over capabilities and evidence available to this workspace."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.domain import Actor, AgentGrant, Intent, Policy, RefundBudget, Role, Tool, digest
from blackbox.identity import issue
from blackbox.impact import Candidate, changes, preview
from blackbox.schema import Delivery, Event, LedgerEntry, Tenant


@pytest.fixture()
def client(database):
    config = Settings(_env_file=None, mode="self-hosted")
    with TestClient(create_app(config, database), base_url=config.public_url) as api:
        yield api


def auth(db, role=Role.ADMIN, agent=None):
    actor = Actor(tenant="alpha", subject="test-user", role=role, agent=agent)
    with db.transaction(write=True) as session:
        _, raw = issue(session, actor, issuer="test", ttl_seconds=600)
    return {"Authorization": "Bearer " + raw}


def test_preview_is_read_only_bounded_and_excludes_other_tenants_and_sandboxes(platform, client):
    p = platform
    admin = auth(p.db)
    review = p.drain(p.submit())
    frozen = p.drain(
        p.cmd.submit(p.operator, Intent(order_id="ORD-4190", amount_cents=123), "frozen")[0]
    )
    sandbox = p.drain(p.submit(2000, key="fake", sandbox=True))
    foreign = p.drain(
        p.cmd.submit(
            p.operator.model_copy(update={"tenant": "beta"}),
            Intent.model_validate(review.intent),
            "foreign",
        )[0]
    )
    before = client.get("/v1/audit/verify", headers=admin).json()
    body = {"revision": 1, "policy": {"auto_limit_cents": 500_000}}
    response = client.post("/v1/policy/preview", headers=admin, json=body).raise_for_status()
    for private in [
        foreign.id,
        sandbox.id,
        "ORD-7829",
        review.approval_id,
        review.submitter,
        review.intent["reason"],
    ]:
        assert private not in response.text
    result = response.json()
    assert result["examined"] == 2 and not result["more"]
    assert result["relaxed"] == result["newly_automatic"] == result["unchanged"] == 1
    assert result["tightened"] == result["unknown"] == 0
    rows = {item["run_id"]: item for item in result["rows"]}
    assert rows[review.id]["before"] == {"verdict": "approval", "rule": "refund.approval_required"}
    assert rows[review.id]["after"] == {"verdict": "allow", "rule": "refund.within_limit"}
    assert rows[frozen.id]["after"]["verdict"] == "deny"
    limited = client.post("/v1/policy/preview", headers=admin, json={**body, "limit": 1}).json()
    assert (
        limited["more"]
        and limited["examined"] == 1
        and limited["sample_hash"] != result["sample_hash"]
    )
    assert limited["proposed_hash"] == result["proposed_hash"]
    assert client.get("/v1/audit/verify", headers=admin).json() == before
    assert p.get(review).status == "awaiting_approval"
    with p.db.transaction() as session:
        assert session.get(Tenant, "alpha").revision == 1
        assert session.scalar(select(LedgerEntry)) is None
        assert session.scalar(select(Delivery)) is None


def test_unknown_if_prior_denial_never_observed_order_or_plan(platform):
    p = platform
    action = Intent(order_id="ORD-7829", amount_cents=3000, agent="new-agent")
    blocked = p.drain(p.cmd.submit(p.operator, action, "deny")[0])
    assert blocked.error == "agent.not_allowed"
    running = p.submit(key="not-started")
    candidate = Candidate(
        revision=1, policy=Policy(allowed_agents=["refund-assistant", "new-agent"])
    )
    report = preview(p.db, p.admin, candidate)
    assert report.unknown == 2 and report.relaxed == report.newly_automatic == 0
    assert {r.run_id for r in report.rows} == {blocked.id, running.id}
    assert all(
        row.after.rule == "evidence.missing" and row.after.verdict is None for row in report.rows
    )
    assert any(item.field == "access" and item.effect == "relaxed" for item in report.changes)
    assert p.get(running).status == "queued"


def test_current_revision_is_recomputed_as_a_new_request_not_a_historical_verdict(platform):
    p = platform
    original = p.drain(p.submit())
    assert original.decision["verdict"] == "approval"
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=500_000), 1)
    candidate = Candidate(
        revision=2, policy=Policy(refund_budget=RefundBudget(workspace_cents=3000))
    )
    report = preview(p.db, p.admin, candidate)
    assert report.rows[0].before.verdict == "allow"
    assert report.rows[0].after.rule == "budget.workspace"
    assert report.tightened == 1 and not report.unknown
    assert p.get(original).decision == original.decision


def test_preview_preserves_lookup_and_permanent_tool_denial(platform):
    p = platform
    for tool in (Tool.LOOKUP, Tool.DELETE, Tool.EXPORT):
        p.drain(p.cmd.submit(p.operator, Intent(order_id="ORD-7829", tool=tool), tool.value)[0])
    report = preview(
        p.db, p.admin, Candidate(revision=1, policy=Policy(hard_limit_cents=0, auto_limit_cents=0))
    )
    assert report.unchanged == 3 and not report.newly_automatic
    assert {row.tool: row.after.rule for row in report.rows} == {
        Tool.LOOKUP: "read.only",
        Tool.DELETE: "tool.denied",
        Tool.EXPORT: "tool.denied",
    }


def test_permission_diffs_cover_suspension_ttl_effective_limits_and_budget_removal():
    old = Policy(
        allowed_agents=["a", "b", "c"],
        suspended=True,
        agent_grants={
            "a": AgentGrant(hard_limit_cents=50_000),
            "b": AgentGrant(allow_refunds=False),
        },
        refund_budget=RefundBudget(workspace_cents=300_000, agent_cents={"a": 10_000}),
    )
    new = Policy(
        allowed_agents=["a", "b", "d"],
        auto_limit_cents=80_000,
        approval_ttl_seconds=600,
        agent_grants={"d": AgentGrant(allow_refunds=False)},
    )
    effects = {
        (item.agent, item.field): (item.before, item.after, item.effect)
        for item in changes(old, new)
    }
    assert effects == {
        (None, "execution"): (0, 1, "relaxed"),
        (None, "auto_cents"): (100_000, 80_000, "tightened"),
        (None, "approval_seconds"): (3600, 600, "tightened"),
        (None, "budget_cents"): (300_000, None, "relaxed"),
        ("a", "auto_cents"): (50_000, 80_000, "relaxed"),
        ("a", "hard_cents"): (50_000, 1_000_000, "relaxed"),
        ("a", "budget_cents"): (10_000, None, "relaxed"),
        ("b", "access"): ("lookup", "refund", "relaxed"),
        ("c", "access"): ("refund", "none", "tightened"),
        ("d", "access"): ("none", "lookup", "relaxed"),
    }
    assert changes(new, new) == []
    assert all(item.effect != effects[item.agent, item.field][2] for item in changes(new, old))


def test_reviewed_hash_pins_content_and_audit_entry_but_not_sample(platform, client):
    p = platform
    admin = auth(p.db)
    proposed = {"auto_limit_cents": 500_000}
    body = {"revision": 1, "policy": proposed}
    report = client.post("/v1/policy/preview", headers=admin, json=body).json()
    assert not report["rows"] and report["examined"] == 0
    assert report["changes"]
    assert report["current_hash"] == digest(Policy().model_dump())
    assert report["proposed_hash"] == digest(Policy.model_validate(proposed).model_dump())
    guarded = {**body, "expected_hash": report["proposed_hash"]}
    changed = {**guarded, "policy": {**proposed, "auto_limit_cents": 500_001}}
    assert (
        client.put("/v1/policy", headers=admin, json=changed).json()["code"]
        == "policy_hash_mismatch"
    )
    with p.db.transaction() as session:
        assert not session.scalar(
            select(func.count()).select_from(Event).where(Event.kind == "policy.updated")
        )
    p.drain(p.submit())
    refreshed = client.post("/v1/policy/preview", headers=admin, json=body).json()
    assert refreshed["sample_hash"] != report["sample_hash"]
    assert client.put("/v1/policy", headers=admin, json=guarded).json()["revision"] == 2
    assert (
        client.post("/v1/policy/preview", headers=admin, json=body).json()["code"]
        == "revision_conflict"
    )
    with p.db.transaction() as session:
        event = session.scalar(select(Event).where(Event.kind == "policy.updated"))
        assert event.data["before_hash"] == report["current_hash"]
        assert event.data["after_hash"] == report["proposed_hash"]


@pytest.mark.parametrize(
    "role,agent",
    [
        (Role.VIEWER, None),
        (Role.REVIEWER, None),
        (Role.OPERATOR, None),
        (Role.OPERATOR, "refund-assistant"),
    ],
)
def test_only_human_admin_can_compare_business_samples(client, database, role, agent):
    headers = auth(database, role, agent)
    assert (
        client.post(
            "/v1/policy/preview", headers=headers, json={"revision": 1, "policy": {}}
        ).status_code
        == 403
    )


@pytest.mark.parametrize("invalid", [0, 201, True, "45", 1.3])
def test_preview_limit_is_strict(client, database, invalid):
    assert (
        client.post(
            "/v1/policy/preview",
            headers=auth(database),
            json={"revision": 1, "policy": {}, "limit": invalid},
        ).status_code
        == 422
    )


def test_preview_and_save_share_guard_against_silently_clearing_controls(client, platform):
    p = platform
    admin = auth(p.db)
    p.cmd.update_policy(
        p.admin,
        Policy(
            refund_budget=RefundBudget(workspace_cents=1000),
            agent_grants={"refund-assistant": AgentGrant(allow_refunds=False)},
        ),
        1,
    )
    for policy, error in [
        ({}, "budget_required"),
        ({"refund_budget": None}, "agent_grants_required"),
    ]:
        body = {"revision": 2, "policy": policy}
        assert client.post("/v1/policy/preview", headers=admin, json=body).json()["code"] == error
        assert client.put("/v1/policy", headers=admin, json=body).json()["code"] == error
