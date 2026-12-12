from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import func, select

from blackbox.audit import verify_chain
from blackbox.db import run_for
from blackbox.domain import (
    Actor,
    Fault,
    Intent,
    Policy,
    Problem,
    Receipt,
    Role,
    Snapshot,
    Status,
    Step,
    Tool,
    now_ms,
)
from blackbox.ports import Uncertain
from blackbox.schema import Approval, Event, LedgerEntry, Order, Run
from blackbox.worker import Worker


def balance(platform):
    with platform.db.transaction() as session:
        return session.get(Order, ("alpha", "ORD-7829")).refunded_cents


def test_refund_from_approval_to_verified_receipt(platform):
    p = platform
    run = p.drain(p.submit())
    assert run.status == Status.WAITING
    assert run.simulation == {
        "before_cents": 850_000,
        "delta_cents": -500_000,
        "after_cents": 350_000,
        "version": 1,
        "currency": "CNY",
        "writes": 0,
    }
    assert balance(p) == 0
    p.approve(run)
    # Fresh process with only database state, no in-memory continuation.
    p.worker = Worker(p.db, p.settings)
    done = p.drain(run)
    assert done.status == Status.SUCCEEDED
    assert done.output["verified"] and done.receipt["operation_id"] == done.id
    assert balance(p) == 500_000
    with p.db.transaction() as session:
        assert verify_chain(session, "alpha")["valid"]
        assert list(
            session.scalars(
                select(Event.kind).where(Event.tenant == "alpha").order_by(Event.sequence)
            )
        ) == [
            "run.queued",
            "order.read",
            "plan.created",
            "policy.checked",
            "simulation.completed",
            "approval.requested",
            "approval.approved",
            "gateway.executed",
            "run.succeeded",
        ]
    with p.db.transaction(write=True) as session:
        session.get(Event, ("alpha", 4)).data = {"edited": True}
    with p.db.transaction() as session:
        assert verify_chain(session, "alpha") == {"valid": False, "checked": 3, "first_invalid": 4}


def test_same_order_split_refund_and_reject(platform):
    p = platform
    first = p.drain(p.submit(60_000))
    assert first.status == Status.SUCCEEDED
    split = p.drain(p.submit(60_000, "second"))
    assert split.status == Status.WAITING
    rejected = p.cmd.review(p.reviewer, split.approval_id, p.choice(split, "reject"))
    assert rejected.status == Status.REJECTED and balance(p) == 60_000
    with pytest.raises(Problem, match="no longer pending"):
        p.approve(split)


@pytest.mark.parametrize("operation", [Tool.DELETE, Tool.EXPORT])
def test_forbidden_capability_never_reads_order(platform, operation):
    p = platform
    run, _ = p.cmd.submit(p.operator, Intent(tool=operation, order_id="ORD-7829"), "forbidden")
    final = p.drain(run)
    assert final.status == Status.BLOCKED and final.error == "tool.denied"
    assert not final.snapshot and balance(p) == 0


def test_read_and_deny(platform):
    p = platform
    run, _ = p.cmd.submit(p.operator, Intent(tool=Tool.LOOKUP, order_id="ORD-7829"), "read")
    assert p.drain(run).output["paid_cents"] == 850_000
    assert p.drain(p.submit(999_999)).error == "payment.insufficient"
    frozen, _ = p.cmd.submit(p.operator, Intent(order_id="ORD-4190", amount_cents=1), "locked")
    assert p.drain(frozen).error == "order.unavailable"
    unknown, _ = p.cmd.submit(p.operator, Intent(order_id="unknown", amount_cents=1), "missing")
    assert p.drain(unknown).error == "order.not_found"
    assert balance(p) == 0


def test_tenant_isolation_and_approval_binding(platform):
    p = platform
    run = p.drain(p.submit())
    for bad_actor in [
        Actor(tenant="beta", subject="stranger", role=Role.ADMIN),
        Actor(tenant="alpha", subject=p.operator.subject, role=Role.ADMIN),
        p.operator,
    ]:
        with pytest.raises(Problem) as error:
            p.cmd.review(bad_actor, run.approval_id, p.choice(run))
        assert error.value.code in {"approval_not_found", "separation_of_duties", "forbidden"}
    with pytest.raises(Problem, match="Reload"):
        p.cmd.review(
            p.reviewer, run.approval_id, p.choice(run).model_copy(update={"fingerprint": "0" * 64})
        )
    with p.db.transaction() as session, pytest.raises(Problem, match="Run not found"):
        run_for(session, "beta", run.id)
    assert p.get(run).status == Status.WAITING and balance(p) == 0


def test_policy_drift_invalidates_approval_and_emergency_stop(platform):
    p = platform
    before = p.drain(p.submit())
    p.approve(before)
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=600_000), 1)
    after = p.drain(before)
    assert after.status == Status.WAITING and after.approval_id != before.approval_id
    with p.db.transaction() as session:
        assert session.get(Approval, before.approval_id).state == "invalidated"
    p.approve(after)
    p.cmd.update_policy(p.admin, Policy(suspended=True), 2)
    assert p.drain(after).status == Status.BLOCKED and balance(p) == 0
    with pytest.raises(Problem, match="Policy has changed"):
        p.cmd.update_policy(p.admin, Policy(), 2)


def test_order_changed_after_review(platform):
    p = platform
    waiting = p.drain(p.submit())
    p.approve(waiting)
    with p.db.transaction(write=True) as session:
        order = session.get(Order, ("alpha", "ORD-7829"))
        order.state, order.version = "frozen", 2
    result = p.drain(waiting)
    assert result.status == Status.BLOCKED and result.error == "order.unavailable"
    assert balance(p) == 0


@pytest.mark.parametrize("approved", [True, False])
def test_approval_expires_even_after_click(platform, approved):
    p = platform
    run = p.drain(p.submit())
    if approved:
        p.approve(run)
    with p.db.transaction(write=True) as session:
        session.get(Approval, run.approval_id).expires_at = now_ms() - 1
        session.get(Run, run.id).due_at = now_ms() - 1
    if not approved:
        with pytest.raises(Problem, match="expired"):
            p.approve(run)
    assert p.drain(run).status == Status.EXPIRED and balance(p) == 0


def test_idempotent_create_and_double_decision(platform):
    p = platform
    with ThreadPoolExecutor(max_workers=5) as pool:
        ids = list(pool.map(lambda _: p.submit().id, range(10)))
    assert len(set(ids)) == 1
    with pytest.raises(Problem, match="another request"):
        p.submit(1)
    waiting = p.drain(p.submit())

    def decide(_):
        try:
            return p.approve(waiting).status
        except Problem as error:
            return error.code

    with ThreadPoolExecutor(max_workers=4) as pool:
        decisions = list(pool.map(decide, range(4)))
    assert decisions.count("already_decided") == 3
    assert p.drain(waiting).status == Status.SUCCEEDED and balance(p) == 500_000


def test_expired_worker_is_fenced_and_cancel_is_final(platform):
    p = platform
    run = p.submit(100)
    stale = p.worker.claim()
    with p.db.transaction(write=True) as session:
        session.get(Run, run.id).lease_until = 0
    current = p.worker.claim()
    p.worker.process(stale)
    assert p.get(run).step == Step.OBSERVE
    p.worker.process(current)
    assert p.get(run).step == Step.PLAN
    next_claim = p.worker.claim()
    p.cmd.cancel(p.operator, run.id)
    p.worker.process(next_claim)
    assert p.drain(run).status == Status.CANCELLED
    assert balance(p) == 0


def test_concurrent_workers_do_not_overdraw(platform):
    p = platform
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=1_000_000), 1)
    runs = [p.submit(200_000, key=f"k{i}") for i in range(7)]

    def work(_):
        worker = Worker(p.db, p.settings)
        for _ in range(150):
            if not worker.tick():
                break

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(work, range(4)))
    p.drain(runs[0])
    assert sum(p.get(run).status == Status.SUCCEEDED for run in runs) == 4
    assert sum(p.get(run).status == Status.BLOCKED for run in runs) == 3
    assert balance(p) == 800_000
    with p.db.transaction() as session:
        assert session.scalar(select(func.count()).select_from(LedgerEntry)) == 4
        assert verify_chain(session, "alpha")["valid"]


@pytest.mark.parametrize(
    ("fault", "expected", "retries"),
    [
        (Fault.NONE, Status.SUCCEEDED, 0),
        (Fault.TIMEOUT_ONCE, Status.SUCCEEDED, 1),
        (Fault.TIMEOUT_ALWAYS, Status.FAILED, 2),
        (Fault.ORDER_FROZEN, Status.BLOCKED, 0),
        (Fault.VERIFY_MISMATCH, Status.FAILED, 0),
    ],
)
def test_isolated_replay_and_faults(platform, fault, expected, retries):
    p = platform
    live = p.drain(p.submit(50_000))
    replay = p.submit(50_000, "again", source_run=live.id, sandbox=True, fault=fault)
    final = p.drain(replay)
    assert final.status == expected and final.retries == retries
    assert balance(p) == 50_000
    assert final.snapshot["version"] == 1
    with pytest.raises(Problem, match="require sandbox"):
        p.submit(50_000, "wrong", source_run=live.id)


class LostResponse:
    def __init__(self):
        self.writes = 0
        self.settled = None
        self.available = False

    def read(self, order_id):
        return Snapshot(order_id=order_id, version=1, paid_cents=850000, refunded_cents=0)

    def refund(self, intent, snapshot, operation_id):
        self.writes += 1
        self.settled = Receipt(
            operation_id=operation_id,
            order_id=intent.order_id,
            amount_cents=intent.amount_cents,
            version=2,
        )
        raise Uncertain("lost")

    def receipt(self, operation_id):
        return self.settled if self.available else None


def test_unknown_remote_outcome_never_reissues_write(platform):
    p = platform
    remote = LostResponse()
    settings = p.settings.model_copy(
        update={
            "mode": "self-hosted",
            "connector": "http",
            "connector_url": "https://business.example",
            "integration_tenant": "alpha",
        }
    )
    p.bind_credentials()
    p.cmd.config = settings
    p.worker = Worker(p.db, settings, connector=remote)
    run = p.drain(p.submit(10_000))
    assert run.status == Status.REVIEW and remote.writes == 1
    with pytest.raises(Problem, match="write boundary"):
        p.cmd.cancel(p.operator, run.id)
    remote.available = True
    p.cmd.reconcile(p.reviewer, run.id)
    result = p.drain(run)
    assert result.status == Status.SUCCEEDED and result.output["verified"]
    assert remote.writes == 1 and balance(p) == 0


def test_individual_agent_ceilings_and_read_only_at_write(platform):
    from blackbox.domain import AgentGrant

    p = platform
    name = "refund-assistant"
    grant = AgentGrant(auto_limit_cents=1_000, hard_limit_cents=3_000)
    p.cmd.update_policy(p.admin, Policy(agent_grants={name: grant}), 1)
    first = p.drain(p.submit(1_000))
    assert first.status == Status.SUCCEEDED
    elevated = p.drain(p.submit(1, "over-auto"))
    assert elevated.status == Status.WAITING
    blocked = p.drain(p.submit(2_001, "over-hard"))
    assert blocked.status == Status.BLOCKED and blocked.error == "refund.hard_limit"
    p.approve(elevated)
    with pytest.raises(Problem, match="Preserve per-agent grants"):
        p.cmd.update_policy(p.admin, Policy(suspended=True), 2)
    p.cmd.update_policy(p.admin, Policy(agent_grants={name: AgentGrant(allow_refunds=False)}), 2)
    restricted = p.drain(elevated)
    assert restricted.status == Status.BLOCKED and restricted.error == "agent.read_only"
    assert balance(p) == 1_000
    denied = p.drain(p.submit(1, "read-only"))
    assert denied.error == "agent.read_only" and denied.snapshot is None and not denied.proposal
    lookup, _ = p.cmd.submit(
        p.operator, Intent(order_id="ORD-7829", tool=Tool.LOOKUP), "read-allowed"
    )
    assert p.drain(lookup).output["refunded_cents"] == 1000
    p.cmd.update_policy(p.admin, Policy(agent_grants={}), 3)
    assert p.drain(p.submit(1, "reset")).status == Status.SUCCEEDED


def test_expiry_during_the_ledger_checkpoint_rolls_back_every_write(platform, monkeypatch):
    import blackbox.worker as worker

    p = platform
    run = p.submit(10_000)
    for _ in range(4):
        assert p.worker.tick()
    claim = p.worker.claim()
    assert claim.step == Step.EXECUTE
    original = p.worker._apply

    def delayed(*args):
        result = original(*args)
        # The ledger, event and order are now staged but not committed.
        patch.setattr(worker, "now_ms", lambda: claim.lease_until + 1)
        return result

    with monkeypatch.context() as patch:
        patch.setattr(p.worker, "_apply", delayed)
        p.worker.process(claim)
        assert balance(p) == 0
        with p.db.transaction(write=True) as session:
            assert not session.scalar(select(LedgerEntry))
            assert not session.scalar(select(Event).where(Event.kind == "gateway.executed"))
            locked = session.get(Run, run.id)
            assert locked.step == Step.EXECUTE and locked.lease == claim.lease
            locked.lease_until = 0
    result = p.drain(run)
    assert result.status == Status.SUCCEEDED and balance(p) == 10_000
    with p.db.transaction() as session:
        assert session.scalar(select(func.count()).select_from(LedgerEntry)) == 1
        assert verify_chain(session, "alpha")["valid"]


def test_expired_remote_dispatch_skips_network_and_only_reconciles(platform, monkeypatch):
    p = platform
    merchant = LostResponse()
    settings = p.settings.model_copy(
        update={
            "mode": "self-hosted",
            "connector": "http",
            "connector_url": "https://business.example",
            "integration_tenant": "alpha",
        }
    )
    p.bind_credentials()
    p.cmd.config = settings
    p.worker = Worker(p.db, settings, connector=merchant)
    dispatch = p.worker._dispatch

    def lose_lease(run):
        with p.db.transaction(write=True) as session:
            row = session.get(Run, run.id)
            assert row.step == Step.VERIFY and row.dispatched_at
            row.lease_until = 0
        dispatch(run)

    monkeypatch.setattr(p.worker, "_dispatch", lose_lease)
    result = p.drain(p.submit(10_000))
    assert result.status == Status.REVIEW and merchant.writes == 0
    p.cmd.reconcile(p.reviewer, result.id)
    assert p.drain(result).status == Status.REVIEW and merchant.writes == 0


def test_multiple_policy_changes_cannot_erase_a_required_reapproval(platform):
    p = platform
    waiting = p.drain(p.submit())
    p.approve(waiting)
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=600_000), 1)
    assert p.worker.tick()
    staged = p.get(waiting)
    assert staged.step == Step.SIMULATE and staged.approval_id is None
    assert staged.decision["verdict"] == "approval"
    p.cmd.update_policy(p.admin, Policy(auto_limit_cents=700_000), 2)
    next_review = p.drain(waiting)
    assert next_review.status == Status.WAITING and balance(p) == 0
    assert next_review.approval_id != waiting.approval_id
    assert next_review.decision["version"] == 3
    p.approve(next_review)
    assert p.drain(waiting).status == Status.SUCCEEDED and balance(p) == 500_000


@pytest.mark.parametrize(
    "field",
    ["simulation", "submitter", "intent", "snapshot", "proposal", "target", "policy", "decision"],
)
@pytest.mark.parametrize("phase", ["before", "after"])
def test_approval_display_and_execution_evidence_must_agree(platform, field, phase):
    p = platform
    run = p.drain(p.submit())
    if phase == "after":
        p.approve(run)
    with p.db.transaction(write=True) as session:
        approval = session.get(Approval, run.approval_id)
        altered = {
            "simulation": {**run.simulation, "after_cents": 1},
            "submitter": "other-principal",
            "intent": {**run.intent, "amount_cents": 1},
            "snapshot": {**run.snapshot, "paid_cents": 999_999},
            "proposal": {**run.proposal, "rationale": "alternate"},
            "target": "different",
            "policy": {**approval.evidence["policy"], "auto_limit_cents": 1},
            "decision": {**run.decision, "version": 0},
        }
        approval.evidence = {**approval.evidence, field: altered[field]}
    if phase == "before":
        with pytest.raises(Problem) as error:
            p.approve(run)
        assert error.value.code == "approval_integrity"
        assert p.get(run).status == Status.WAITING
    else:
        result = p.drain(run)
        assert result.status == Status.BLOCKED and result.error == "approval.integrity"
    assert balance(p) == 0


def test_swapping_a_valid_reviewers_token_after_approval_cannot_authorize(platform):
    p = platform
    p.bind_credentials()
    waiting = p.drain(p.submit())
    p.approve(waiting)
    p.bind_credentials()  # Still the same actor, but a different live credential.
    with p.db.transaction(write=True) as session:
        approval = session.get(Approval, waiting.approval_id)
        assert approval.reviewer_credential != p.reviewer.credential
        approval.reviewer_credential = p.reviewer.credential
    assert p.drain(waiting).error == "approval.integrity" and balance(p) == 0


@pytest.mark.parametrize("kind", ["approval.requested", "approval.approved"])
def test_missing_or_inconsistent_approval_audit_cannot_authorize(platform, kind):
    p = platform
    waiting = p.drain(p.submit())
    p.approve(waiting)
    with p.db.transaction(write=True) as session:
        event = session.scalar(select(Event).where(Event.kind == kind))
        event.hash = "0" * 64
    assert p.drain(waiting).error == "approval.integrity" and balance(p) == 0


@pytest.mark.parametrize("remote", [False, True])
@pytest.mark.parametrize("expiry", ["operator", "reviewer", "approval", "automatic"])
def test_authority_expiring_while_waiting_for_audit_lock_discards_staged_effect(
    platform, monkeypatch, expiry, remote
):
    import threading

    import blackbox.worker as worker
    from blackbox.config import Settings
    from blackbox.schema import AuditHead, Credential, Delivery

    p = platform
    p.bind_credentials()
    config = Settings(
        _env_file=None,
        mode="self-hosted",
        integration_tenant="alpha",
        connector="http" if remote else "ledger",
        connector_url="https://merchant.example" if remote else None,
        connector_token="test" if remote else None,
        webhook_url="https://events.example",
        webhook_secret="f" * 32,
        lease_ms=120000,
        backoff_ms=0,
    )
    connector = LostResponse()
    p.cmd.config = config
    p.worker = Worker(p.db, config, connector=connector if remote else None)
    p.cmd.update_policy(p.admin, Policy(approval_ttl_seconds=30), 1)
    run = p.submit(10000 if expiry == "automatic" else 500000)
    for _ in range(4):
        assert p.worker.tick()
    waiting = p.get(run)
    if expiry != "automatic":
        p.approve(waiting)
    claim = p.worker.claim()
    assert claim.step == Step.EXECUTE
    with p.db.transaction(write=True) as session:
        if expiry == "approval":
            deadline = session.get(Approval, waiting.approval_id).expires_at
        else:
            deadline = now_ms() + 15000
            key = p.reviewer.credential if expiry == "reviewer" else p.operator.credential
            session.get(Credential, key).expires_at = deadline
        previous = session.get(AuditHead, "alpha").sequence
    assert deadline < claim.lease_until
    reached = threading.Event()
    original = p.worker._event

    def observe_lock(session, run, kind, **data):
        if kind in ("gateway.executed", "gateway.dispatched"):
            reached.set()
            original(session, run, kind, **data)
            # Advance only this worker's clock, once the business writes are staged.
            monkeypatch.setattr(worker, "now_ms", lambda: deadline)
        else:
            original(session, run, kind, **data)

    monkeypatch.setattr(p.worker, "_event", observe_lock)
    if p.db.sqlite:
        p.worker.process(claim)
    else:
        # PostgreSQL permits independent writers. Hold the actual audit row
        # until the worker has locked the authorizations and reached the event.
        with ThreadPoolExecutor(max_workers=1) as pool:
            with p.db.transaction(write=True) as lock:
                lock.get(AuditHead, "alpha", with_for_update=True)
                future = pool.submit(p.worker.process, claim)
                assert reached.wait(10)
            future.result(timeout=15)
    assert reached.is_set()
    result = p.get(run)
    assert result.status == (Status.EXPIRED if expiry == "approval" else Status.BLOCKED)
    assert (
        result.error
        == {
            "automatic": "credential.inactive",
            "operator": "credential.inactive",
            "reviewer": "approval.credential_inactive",
            "approval": "approval.expired",
        }[expiry]
    )
    assert not result.dispatched_at and not result.receipt
    assert balance(p) == connector.writes == 0
    with p.db.transaction() as session:
        assert session.scalar(select(LedgerEntry)) is None
        if waiting.approval_id:
            assert session.get(Approval, waiting.approval_id).state == (
                "expired" if expiry == "approval" else "invalidated"
            )
        check = verify_chain(session, "alpha")
        assert check["valid"] and check["checked"] == previous + 1
        final = session.get(Event, ("alpha", previous + 1))
        assert final.kind == ("approval.expired" if expiry == "approval" else "policy.blocked")
        assert (
            session.scalar(
                select(func.count()).select_from(Delivery).where(Delivery.sequence > previous)
            )
            == 1
        )
        assert (
            session.scalar(
                select(Event).where(Event.kind.in_(("gateway.executed", "gateway.dispatched")))
            )
            is None
        )
