"""Check rolling cross-order exposure with real ledger, leases and concurrent workers."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select

from blackbox import budgets
from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import (
    Actor,
    Decline,
    Intent,
    Policy,
    Problem,
    Receipt,
    Role,
    Snapshot,
    Status,
    Tool,
)
from blackbox.identity import issue
from blackbox.ports import Uncertain
from blackbox.schema import Approval, Event, LedgerEntry, Tenant
from blackbox.worker import Worker


def limit(p, workspace=None, agents=None, *, revision=1, names=None):
    budget = {"workspace_cents": workspace, "agent_cents": agents or {}}
    policy = Policy(refund_budget=budget, allowed_agents=names or ["refund-assistant"])
    return p.cmd.update_policy(p.admin, policy, revision)


def submit(p, order, amount, *, key, agent="refund-assistant", **options):
    intent = Intent(order_id=order, amount_cents=amount, agent=agent)
    return p.cmd.submit(p.operator, intent, key, **options)[0]


def current(p, tenant="alpha"):
    with p.db.transaction() as session:
        return budgets.report(session, session.get(Tenant, tenant))


@pytest.mark.parametrize(
    "budget",
    [
        {},
        {"workspace_cents": True},
        {"workspace_cents": -1},
        {"workspace_cents": 0.5},
        {"agent_cents": {"unlisted": 12}},
        {"agent_cents": {"refund-assistant": "50000"}},
    ],
)
def test_budgets_require_declared_agents_and_strict_nonnegative_cents(budget):
    with pytest.raises(ValidationError):
        Policy(refund_budget=budget)
    assert "refund_budget" not in Policy().model_dump()


@pytest.mark.parametrize("scope", ["workspace", "agent"])
def test_two_approved_orders_contend_for_one_remaining_budget(platform, scope):
    p = platform
    if scope == "workspace":
        limit(p, 500000)
    else:
        limit(p, 1000000, {"refund-assistant": 500000})
    first = p.drain(p.submit())
    second = p.drain(submit(p, "ORD-9042", 500000, key="second"))
    assert first.status == second.status == Status.WAITING
    assert current(p).workspace.reserved_cents == 0
    p.approve(first)
    p.approve(second)
    jobs = [p.worker.claim(), p.worker.claim()]
    assert {job.id for job in jobs} == {first.id, second.id}
    both = Barrier(2, timeout=10)

    def execute(job):
        worker = Worker(p.db, p.settings)
        both.wait()
        worker.process(job)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(execute, jobs))
    assert current(p).workspace.reserved_cents == 500000
    assert current(p).workspace.confirmed_cents == 0
    p.drain(first)
    done = [p.get(first), p.get(second)]
    assert {r.status for r in done} == {Status.SUCCEEDED, Status.BLOCKED}
    denied = next(r for r in done if r.status == Status.BLOCKED)
    assert denied.error == "budget." + scope
    assert current(p).workspace.reserved_cents == 0
    assert current(p).workspace.confirmed_cents == 500000
    assert current(p, "beta").workspace.confirmed_cents == 0
    with p.db.transaction() as session:
        assert session.scalar(select(func.count()).select_from(LedgerEntry)) == 1
        event = session.scalar(
            select(Event).where(Event.kind == "policy.blocked", Event.run_id == denied.id)
        )
        assert event.data["budget"][scope]["remaining_cents"] == 0
        assert event.data["budget"][scope]["reserved_cents"] == 500000
        assert (
            session.scalar(select(Approval).where(Approval.run_id == denied.id)).state
            == "invalidated"
        )
        assert verify_chain(session, "alpha")["valid"]


def test_adding_or_toggling_a_budget_preserves_spend_across_policy_changes(platform, monkeypatch):
    p = platform
    first = p.drain(p.submit(50000))
    assert first.status == Status.SUCCEEDED
    assert current(p).workspace.limit_cents is None
    limit(p, 50000)
    new = submit(p, "ORD-9042", 1, key="later")
    assert p.drain(new).error == "budget.workspace" and p.get(new).snapshot is None
    with pytest.raises(Problem, match="Preserve budget"):
        p.cmd.update_policy(p.admin, Policy(), 2)
    p.cmd.update_policy(p.admin, Policy(refund_budget=None), 2)
    assert current(p).workspace.confirmed_cents == 50000
    limit(p, 50000, revision=3)
    assert p.submit(50000).id == first.id
    assert current(p).workspace.remaining_cents == 0
    boundary = first.finished_at + budgets.WINDOW_MS
    monkeypatch.setattr(budgets, "now_ms", lambda: boundary - 1)
    assert current(p).workspace.remaining_cents == 0
    monkeypatch.setattr(budgets, "now_ms", lambda: boundary)
    assert current(p).workspace.remaining_cents == 50000
    assert p.drain(submit(p, "ORD-9042", 1, key="renewed")).status == Status.SUCCEEDED


def test_removed_agents_keep_consuming_shared_headroom(platform):
    p = platform
    agent = "refund-assistant"
    limit(p, 10000, {agent: 8000, "specialist": 9000}, names=[agent, "specialist"])
    assert p.drain(p.submit(8000)).status == Status.SUCCEEDED
    assert p.drain(submit(p, "ORD-9042", 1, key="p2")).error == "budget.agent"
    limit(p, 10000, revision=2, names=["specialist"])
    report = current(p)
    assert agent not in report.agents and report.workspace.remaining_cents == 2000
    assert (
        p.drain(submit(p, "ORD-9042", 2001, key="p3", agent="specialist")).error
        == "budget.workspace"
    )
    assert (
        p.drain(submit(p, "ORD-9042", 2000, key="p4", agent="specialist")).status
        == Status.SUCCEEDED
    )
    limit(p, 10000, {agent: 8000}, revision=3, names=[agent, "specialist"])
    assert current(p).agents[agent].remaining_cents == 0


def test_simulation_replay_and_read_operations_do_not_draw_funds(platform):
    p = platform
    limit(p, 20000)
    first = p.drain(p.submit(20000))
    assert (
        p.drain(p.submit(20000, key="replay", sandbox=True, source_run=first.id)).status
        == Status.SUCCEEDED
    )
    assert p.drain(p.submit(20000, key="shadow", sandbox=True)).status == Status.SUCCEEDED
    lookup = p.cmd.submit(p.operator, Intent(order_id="ORD-7829", tool=Tool.LOOKUP), "lookup")[0]
    assert p.drain(lookup).status == Status.SUCCEEDED
    assert current(p).workspace.confirmed_cents == 20000
    limit(p, 0, revision=2)
    assert p.drain(p.submit(1, key="blocked")).error == "budget.workspace"


class Merchant:
    def __init__(self):
        self.reads = 0
        self.writes = 0
        self.outcome = None

    def read(self, order_id):
        self.reads += 1
        return Snapshot(order_id=order_id, version=1, paid_cents=500000, refunded_cents=0)

    def refund(self, intent, snapshot, operation_id):
        self.writes += 1
        raise Uncertain("lost")

    def receipt(self, operation_id):
        base = {
            "operation_id": operation_id,
            "order_id": "ORD-7829",
            "amount_cents": 20000,
            "currency": "CNY",
        }
        if self.outcome == "settled":
            return Receipt(**base, version=2)
        if self.outcome == "declined":
            return Decline(
                **base,
                status="declined",
                reason="operation_closed",
                decision_id="closed",
                finality="permanently_closed",
                expected_version=1,
            )
        return None


def external(p):
    p.bind_credentials()
    settings = Settings(
        _env_file=None,
        mode="self-hosted",
        integration_tenant="alpha",
        connector="http",
        connector_token="test",
        connector_url="https://merchant.example",
        backoff_ms=0,
    )
    merchant = Merchant()
    p.cmd.config = settings
    p.worker = Worker(p.db, settings, connector=merchant)
    return merchant


@pytest.mark.parametrize("outcome", ["settled", "declined"])
def test_late_resolution_is_held_indefinitely_then_released_or_converted(
    platform, monkeypatch, outcome
):
    p = platform
    merchant = external(p)
    limit(p, 25000)
    unresolved = p.drain(p.submit(20000))
    assert unresolved.status == Status.REVIEW
    with monkeypatch.context() as patch:
        patch.setattr(budgets, "now_ms", lambda: unresolved.created_at + 10 * budgets.WINDOW_MS)
        assert current(p).workspace.reserved_cents == 20000
        assert current(p).workspace.remaining_cents == 5000
        assert p.drain(submit(p, "ORD-9042", 5001, key="other")).error == "budget.workspace"
        assert merchant.writes == 1 and merchant.reads == 2
    merchant.outcome = outcome
    final = p.drain(p.cmd.reconcile(p.reviewer, unresolved.id))
    assert merchant.writes == 1
    assert current(p).workspace.reserved_cents == 0
    if outcome == "settled":
        assert final.status == Status.SUCCEEDED and current(p).workspace.confirmed_cents == 20000
        assert final.exposure_until == final.finished_at + budgets.WINDOW_MS
    else:
        assert final.error == "refund.declined" and current(p).workspace.remaining_cents == 25000
        assert final.exposure_until is None


def test_migration_backfills_only_business_effects_and_preserves_pending_review(platform):
    p = platform
    local = p.drain(p.submit(15000))
    assert p.drain(p.submit(10000, key="sandbox", sandbox=True)).status == Status.SUCCEEDED
    pending = p.drain(p.submit(key="pending"))
    merchant = external(p)
    closed = p.drain(p.submit(20000, key="closed"))
    merchant.outcome = "declined"
    p.drain(p.cmd.reconcile(p.reviewer, closed.id))
    merchant.outcome = None
    uncertain = p.drain(p.submit(20000, key="uncertain"))
    merchant.outcome = "settled"
    done = p.drain(p.submit(20000, key="confirmed"))
    cfg = Config("alembic.ini")
    cfg.attributes["database_url"] = p.db.engine.url.render_as_string(hide_password=False)
    command.stamp(cfg, "0010")
    command.downgrade(cfg, "0009")
    command.upgrade(cfg, "0010")
    assert current(p).workspace.confirmed_cents == 35000
    assert current(p).workspace.reserved_cents == 20000
    assert p.get(pending).exposure_until is None and p.get(closed).exposure_until is None
    assert p.get(uncertain).exposure_until == budgets.RESERVED
    assert p.get(local).exposure_until == local.finished_at + budgets.WINDOW_MS
    assert p.get(done).exposure_until == done.finished_at + budgets.WINDOW_MS


def test_budget_report_is_human_only_and_tenant_local(platform):
    p = platform
    limit(p, 60000)
    p.drain(p.submit(15000))
    settings = Settings(_env_file=None, mode="self-hosted")

    def auth(tenant="alpha", agent=None):
        with p.db.transaction(write=True) as session:
            _, token = issue(
                session,
                Actor(tenant=tenant, subject="operator", role=Role.OPERATOR, agent=agent),
                issuer="fixture",
                ttl_seconds=600,
            )
        return {"Authorization": "Bearer " + token}

    with TestClient(create_app(settings, p.db), base_url=settings.public_url) as client:
        path = "/v1/refund-budget"
        assert client.get(path).status_code == 401
        assert client.get(path, headers=auth(agent="refund-assistant")).status_code == 403
        data = client.get(path, headers=auth()).raise_for_status().json()
        assert data["workspace"]["remaining_cents"] == 45000 and data["window_seconds"] == 86400
        assert data["agents"]["refund-assistant"]["confirmed_cents"] == 15000
        assert client.get(path, headers=auth("beta")).json()["workspace"]["confirmed_cents"] == 0
