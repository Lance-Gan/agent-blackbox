"""Workspace-level business deduplication independent of HTTP retries or submitter identity."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import Actor, Intent, Policy, Problem, Role, Status, Tool, reference_hash
from blackbox.identity import issue
from blackbox.impact import Candidate, preview
from blackbox.schema import Approval, Event, LedgerEntry, Order, Run

REF = "returns-opaque-f7d461"
PATH = "/v1/refunds/resolve"


def test_concurrent_handover_accepts_one_request_and_one_ledger_effect(platform):
    p = platform
    barrier = Barrier(8)

    def submit(i):
        actor = p.operator.model_copy(update={"subject": f"service-{i}"})
        barrier.wait(timeout=10)
        try:
            return p.cmd.submit(
                actor,
                Intent(order_id="ORD-7829", amount_cents=10_000),
                f"key-{i}",
                refund_reference=REF,
            )[0]
        except Problem as exc:
            assert exc.code == "refund_reference_taken" and exc.status == 409
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        winners = [run for run in pool.map(submit, range(8)) if run]
    assert len(winners) == 1
    settled = p.drain(winners[0])
    assert settled.status == Status.SUCCEEDED
    with p.db.transaction() as session:
        assert session.scalar(select(func.count()).select_from(Run)) == 1
        assert session.scalar(select(func.count()).select_from(LedgerEntry)) == 1
        assert session.get(Order, ("alpha", "ORD-7829")).refunded_cents == 10_000
        assert verify_chain(session, "alpha")["valid"]
        queued = session.scalar(
            select(Event).where(Event.run_id == settled.id, Event.kind == "run.queued")
        )
        assert queued.data["refund_reference_hash"] == reference_hash("alpha", REF)
        assert REF not in json.dumps([e.data for e in session.scalars(select(Event))])


@pytest.mark.parametrize(
    "state", ["review", "approved", "cancelled", "rejected", "succeeded", "blocked"]
)
def test_reservation_does_not_expire_with_status_or_identity(platform, state):
    p = platform
    amount = 900_000 if state == "blocked" else 500_000
    first = p.drain(p.submit(amount, refund_reference=REF))
    if state in ("approved", "succeeded"):
        p.approve(first)
    if state == "succeeded":
        assert p.drain(first).status == Status.SUCCEEDED
    if state == "rejected":
        p.cmd.review(p.reviewer, first.approval_id, p.choice(first, "reject"))
    if state == "cancelled":
        p.cmd.cancel(p.operator, first.id)
    if state == "blocked":
        assert first.status == Status.BLOCKED
    assert p.submit(amount, refund_reference=REF).id == first.id
    with pytest.raises(Problem) as changed:
        p.submit(amount, refund_reference="different")
    assert changed.value.code == "key_conflict"
    for actor in (p.operator, p.admin):
        with pytest.raises(Problem) as conflict:
            p.cmd.submit(
                actor, Intent(order_id="ORD-9042", amount_cents=1), "new-key", refund_reference=REF
            )
        assert conflict.value.code == "refund_reference_taken"


def test_opt_in_reference_enforcement_blocks_old_approval_and_exempts_sandbox_and_read(platform):
    p = platform
    original = p.drain(p.submit())
    p.approve(original)
    strict = Policy(require_refund_reference=True)
    report = preview(p.db, p.admin, Candidate(policy=strict, revision=1))
    assert report.tightened == 1 and report.rows[0].after.rule == "reference.required"
    assert report.changes[0].field == "without_reference"
    p.cmd.update_policy(p.admin, strict, 1)
    assert p.submit().id == original.id  # idempotent retry still resolves
    blocked = p.drain(original)
    assert blocked.status == "blocked" and blocked.error == "reference.required"
    with pytest.raises(Problem) as missing:
        p.submit(10, key="missing")
    assert missing.value.code == "refund_reference_required"
    with pytest.raises(Problem) as omitted:
        p.cmd.update_policy(p.admin, Policy(), 2)
    assert omitted.value.code == "reference_setting_required"
    replay = p.drain(p.submit(key="replay", sandbox=True, source_run=original.id))
    assert replay.status == Status.SUCCEEDED and replay.refund_reference_hash is None
    lookup = Intent(order_id="ORD-7829", tool=Tool.LOOKUP)
    assert p.drain(p.cmd.submit(p.operator, lookup, "read")[0]).status == "succeeded"
    with pytest.raises(Problem, match="Only live"):
        p.cmd.submit(p.operator, lookup, "invalid", refund_reference=REF)
    with pytest.raises(Problem, match="Only live"):
        p.submit(100, key="fake", sandbox=True, refund_reference=REF)
    with pytest.raises(Problem, match="Invalid refund"):
        p.submit(100, key="blank", refund_reference="")
    valid = p.drain(p.submit(100, key="new", refund_reference=REF))
    assert valid.status == "succeeded"
    p.cmd.update_policy(p.admin, Policy(require_refund_reference=False), 2)
    assert p.drain(p.submit(10, key="permitted")).status == "succeeded"


def test_approval_binds_the_exact_reservation(platform):
    p = platform
    waiting = p.drain(p.submit(refund_reference=REF))
    original_hash = reference_hash("alpha", REF)
    with p.db.transaction(write=True) as session:
        approval = session.get(Approval, waiting.approval_id)
        assert approval.evidence["refund_reference_hash"] == original_hash
        assert REF not in json.dumps(approval.evidence)
        session.get(Run, waiting.id).refund_reference_hash = reference_hash("alpha", "substituted")
    with pytest.raises(Problem) as mismatch:
        p.approve(waiting)
    assert mismatch.value.code == "approval_integrity"


def test_partial_unique_index_enforces_reservation_at_database_boundary(platform):
    p = platform
    one = p.submit(refund_reference=REF)
    two = p.submit(key="two")
    p.submit(key="three")
    with pytest.raises(IntegrityError), p.db.transaction(write=True) as session:
        session.get(Run, two.id).refund_reference_hash = one.refund_reference_hash
    assert p.get(two).refund_reference_hash is None


def test_reference_lookup_does_not_broaden_machine_or_tenant_scope(platform):
    p = platform

    def token(subject, tenant="alpha", role=Role.OPERATOR, agent="refund-assistant"):
        actor = Actor(tenant=tenant, subject=subject, role=role, agent=agent)
        with p.db.transaction(write=True) as session:
            _, raw = issue(session, actor, issuer="test", ttl_seconds=1200)
        return {"Authorization": "Bearer " + raw}

    config = Settings(_env_file=None, mode="self-hosted")
    owner = token("robot-1")
    other = token("robot-2")
    foreign = token("robot-1", tenant="beta")
    reader = token("reviewer", role=Role.REVIEWER, agent=None)
    wrong_agent = token("robot-1", agent="other-agent")
    reference = {"refund_reference": REF}
    body = {**reference, "intent": {"order_id": "ORD-7829", "amount_cents": 500_000}}
    with TestClient(create_app(config, p.db), base_url=config.public_url) as api:
        assert api.post(PATH, json=reference).status_code == 403
        assert (
            api.post(PATH, headers={"X-Blackbox-Client": "console"}, json=reference).status_code
            == 401
        )
        for invalid in ("", "path/fragment", "a" * 65, "a b", 123, False):
            assert (
                api.post(PATH, headers=owner, json={"refund_reference": invalid}).status_code == 422
            )

        def submit(headers, key):
            return api.post("/v1/runs", headers={**headers, "Idempotency-Key": key}, json=body)

        origin = submit(owner, "ticket-key").raise_for_status().json()
        assert origin["refund_reference_hash"] == reference_hash("alpha", REF)
        assert submit(owner, "ticket-key").status_code == 200
        assert api.post(PATH, headers=owner, json=reference).json() == origin
        assert api.post(PATH, headers=reader, json=reference).json() == origin
        assert REF not in json.dumps(origin)
        for outsider in (other, wrong_agent, foreign):
            missing = api.post(PATH, headers=outsider, json=reference)
            assert missing.status_code == 404 and origin["id"] not in missing.text
        conflict = submit(other, "separate-key")
        assert conflict.status_code == 409 and conflict.json()["code"] == "refund_reference_taken"
        for private in (origin["id"], origin["submitter"], origin["refund_reference_hash"], REF):
            assert private not in conflict.text
        independent = submit(foreign, "ticket-key").raise_for_status().json()
        assert independent["id"] != origin["id"]
        assert independent["refund_reference_hash"] != origin["refund_reference_hash"]
        assert api.post(PATH, headers=foreign, json=reference).json() == independent


def test_migration_preserves_only_known_ids_and_refuses_to_drop_reservations(platform):
    p = platform
    old = p.drain(p.submit())
    config = Config("alembic.ini")
    config.attributes["database_url"] = p.db.engine.url.render_as_string(hide_password=False)
    command.stamp(config, "0012")
    command.downgrade(config, "0011")
    command.upgrade(config, "head")
    assert p.get(old).refund_reference_hash is None
    assert p.drain(p.approve(old)).status == "succeeded"
    newer = p.submit(100, key="new", refund_reference=REF)
    with pytest.raises(RuntimeError, match="discard reserved"):
        command.downgrade(config, "0011")
    assert p.get(newer).refund_reference_hash == reference_hash("alpha", REF)
