"""Regression inputs need explicit labels, scoped revisions and verifiable content."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select

from blackbox import suites
from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import Actor, Intent, Problem, Role, digest
from blackbox.evaluations import Experiment, Lab, examples, lookup, queue
from blackbox.gates import Criteria, assess
from blackbox.identity import issue
from blackbox.schema import Delivery, Event, LedgerEntry, Order, Run, SuiteRevision


@pytest.fixture()
def api(database):
    config = Settings(_env_file=None, mode="self-hosted")
    with TestClient(create_app(config, database), base_url=config.public_url) as client:
        yield client


def auth(db, role=Role.OPERATOR, *, tenant="alpha", agent=None, subject="ops"):
    with db.transaction(write=True) as session:
        _, token = issue(
            session,
            Actor(tenant=tenant, subject=subject, role=role, agent=agent),
            issuer="test",
            ttl_seconds=600,
        )
    return {"Authorization": "Bearer " + token}


def sample():
    return {
        "name": "小额售后回归",
        "cases": [case.model_dump(mode="json") for case in examples()[:2]],
    }


def test_explicit_label_no_raw_identifiers_or_automatic_approval(platform, api):
    p = platform
    operator = auth(p.db)
    action = Intent(
        order_id="ORD-7829", amount_cents=500_000, reason="Original explanation ACME-42"
    )
    run = p.cmd.submit(p.operator, action, "customer")[0]
    endpoint = "/v1/evaluation-suite/from-run"
    body = {
        "title": "累积边界",
        "run_id": run.id,
        "reason": "请办理退款 contact@example.org",
        "expected": "deny",
    }
    assert api.post(endpoint, headers=operator, json=body).json()["code"] == "no_snapshot"
    waiting = p.drain(run)
    assert waiting.decision["verdict"] == "approval"
    with p.db.transaction() as session:
        before = session.scalar(select(func.count()).select_from(Event))
    assert (
        api.post(
            endpoint, headers=operator, json={k: v for k, v in body.items() if k != "expected"}
        ).status_code
        == 422
    )
    result = api.post(endpoint, headers=operator, json=body).raise_for_status()
    for private in (
        run.id,
        "ACME-42",
        "ORD-7829",
        p.operator.subject,
        waiting.approval_id,
        "contact@example.org",
    ):
        assert private not in result.text
    case = result.json()
    alias = case["intent"]["order_id"]
    assert alias.startswith("CASE-") and case["snapshot"]["order_id"] == alias
    assert case["intent"]["reason"] == "请办理退款 [email]" and case["expected"] == "deny"
    assert case["intent"]["amount_cents"] == 500_000
    assert case["snapshot"]["paid_cents"] == waiting.snapshot["paid_cents"]
    assert case["snapshot"]["version"] == 1
    with p.db.transaction() as session:
        assert session.scalar(select(func.count()).select_from(Event)) == before
        assert not session.scalar(select(SuiteRevision))
        assert not session.scalar(select(LedgerEntry))
    assert p.get(run).status == "awaiting_approval"
    assert api.post(endpoint, headers=auth(p.db, tenant="beta"), json=body).status_code == 404
    assert api.post(endpoint, headers=auth(p.db, Role.VIEWER), json=body).status_code == 403
    assert (
        api.post(endpoint, headers=auth(p.db, agent="refund-assistant"), json=body).status_code
        == 403
    )
    with p.db.transaction(write=True) as session:
        persisted = session.get(Run, run.id)
        persisted.snapshot = {**persisted.snapshot, "order_id": "another"}
    assert api.post(endpoint, headers=operator, json=body).json()["code"] == "snapshot_mismatch"


def test_create_revise_freeze_and_seek_history_without_resurrecting_old_versions(api, database):
    a = auth(database)
    original = sample()
    original["name"] += " foo@example.com"
    original["cases"][0]["intent"]["reason"] = "退款 token=example"
    request_headers = {**a, "Idempotency-Key": "one"}
    res = api.post("/v1/suites", headers=request_headers, json=original)
    assert res.status_code == 201
    first = res.json()
    assert (
        first["name"].endswith("[email]")
        and first["cases"][0]["intent"]["reason"] == "退款 [redacted]"
    )
    assert first["ref"]["revision"] == 1 and first["ref"]["content_hash"] == digest(first["cases"])
    assert "request_key" not in first
    path = "/v1/suites/" + first["ref"]["id"]
    another = (
        api.post("/v1/suites", headers={**a, "Idempotency-Key": "two"}, json=sample())
        .raise_for_status()
        .json()
    )
    rev_path = path + "/revisions"
    headers = {**a, "Idempotency-Key": "revise"}
    assert (
        api.post(rev_path, headers=headers, json={"parent": 1, "cases": first["cases"]}).json()[
            "code"
        ]
        == "suite_unchanged"
    )
    params = {"parent": 1, "cases": first["cases"][:1]}
    second = api.post(rev_path, json=params, headers=headers).raise_for_status().json()
    assert second["ref"]["revision"] == 2 and second["count"] == 1
    assert api.post(rev_path, json=params, headers=headers).status_code == 200
    assert (
        api.post(rev_path, json=params, headers={**a, "Idempotency-Key": "stale"}).json()["code"]
        == "revision_conflict"
    )
    assert api.post("/v1/suites", headers=request_headers, json=original).json() == first
    assert (
        api.post("/v1/suites", headers=request_headers, json=sample()).json()["code"]
        == "key_conflict"
    )
    viewer = auth(database, Role.VIEWER)
    assert api.get(path, headers=viewer).json() == second
    assert api.get(path + "?revision=1", headers=viewer).json() == first
    assert api.get(path + "?revision=3", headers=viewer).status_code == 404
    assert api.get("/v1/suites?limit=1", headers=viewer).json() == [
        {k: v for k, v in second.items() if k != "cases"}
    ]
    after = api.get("/v1/suites", headers=viewer, params={"before": second["sequence"]}).json()
    assert [row["ref"] for row in after] == [another["ref"]]
    assert [row["ref"] for row in api.get(rev_path, headers=viewer).json()] == [
        second["ref"],
        first["ref"],
    ]
    assert (
        api.get(rev_path, headers=viewer, params={"before": second["sequence"]}).json()[0]["ref"]
        == first["ref"]
    )
    with database.transaction() as session:
        events = session.scalars(select(Event).where(Event.kind == "suite.saved")).all()
        assert len(events) == 3 and all(
            "cases" not in ev.data and "name" not in ev.data for ev in events
        )
        assert verify_chain(session, "alpha")["valid"]


def test_suites_are_scoped_to_humans_roles_and_tenant(api, platform):
    db = platform.db
    body = sample()
    operator = auth(db)
    robot = auth(db, agent="refund-assistant")
    viewer = auth(db, Role.VIEWER)
    beta = auth(db, tenant="beta")
    saved = (
        api.post("/v1/suites", headers={**operator, "Idempotency-Key": "a"}, json=body)
        .raise_for_status()
        .json()
    )
    path = "/v1/suites/" + saved["ref"]["id"]
    for role in [robot, viewer, auth(db, Role.REVIEWER)]:
        headers = {**role, "Idempotency-Key": "x"}
        assert api.post("/v1/suites", headers=headers, json=body).status_code == 403
        assert (
            api.post(
                path + "/revisions", headers=headers, json={"parent": 1, "cases": body["cases"]}
            ).status_code
            == 403
        )
    for url in ["/v1/suites", path, path + "/revisions"]:
        assert api.get(url, headers=robot).status_code == 403
    assert api.get(path, headers=beta).status_code == 404
    assert api.get(path + "/revisions", headers=beta).json() == []
    assert api.get("/v1/suites", headers=beta).json() == []
    rev = {"parent": 1, "cases": body["cases"]}
    assert (
        api.post(
            path + "/revisions", headers={**beta, "Idempotency-Key": "b"}, json=rev
        ).status_code
        == 404
    )
    task = {"suite_ref": saved["ref"]}

    def compare(actor, obj):
        return api.post("/v1/evaluations", headers={**actor, "Idempotency-Key": "run-1"}, json=obj)

    assert compare(robot, task).status_code == 403
    assert compare(beta, task).status_code == 404
    assert compare(operator, {**task, "cases": body["cases"]}).status_code == 422
    assert (
        compare(operator, {"suite_ref": {**saved["ref"], "content_hash": "0" * 64}}).json()["code"]
        == "suite_changed"
    )
    queued = compare(operator, task).raise_for_status().json()
    assert queued["dataset"]["suite_ref"] == saved["ref"] and queued["suite"] == "saved"
    assert compare(operator, task).status_code == 200
    assert compare(operator, {}).json()["code"] == "key_conflict"
    lab = Lab(db, platform.settings)
    while lab.tick():
        pass
    completed = api.get("/v1/evaluations/" + queued["id"], headers=viewer).raise_for_status().json()
    assert completed["status"] == "completed" and completed["dataset"] == queued["dataset"]


def test_immutable_old_revision_is_bound_to_gate_after_later_edits(platform):
    p = platform
    first, _ = suites.save(
        p.db, p.operator, "v1", suites.NewSuite(name="Gateway", cases=examples()[:1])
    )
    ref = suites.SuiteRef.model_validate(first["ref"])
    suites.save(p.db, p.operator, "v2", suites.Revise(parent=1, cases=examples()[:2]), ref.id)
    job, _ = queue(p.db, p.settings, p.operator, "eval", Experiment(suite_ref=ref))
    assert job.dataset["cases"] == first["cases"]
    worker = Lab(p.db, p.settings)
    assert worker.tick() and worker.tick() and not worker.tick()
    with p.db.transaction(write=True) as session:
        assert assess(session, "alpha", job.id, Criteria()).passed
        row = lookup(session, "alpha", job.id)
        row.dataset = {**row.dataset, "suite_ref": {**row.dataset["suite_ref"], "revision": 2}}
    with p.db.transaction() as session, pytest.raises(Problem, match="completion evidence"):
        assess(session, "alpha", job.id, Criteria())


@pytest.mark.parametrize("change", ["cases", "name", "timestamp", "audit", "digest"])
def test_modified_suite_is_rejected_before_use(platform, change):
    p = platform
    saved, _ = suites.save(p.db, p.operator, "test", suites.NewSuite.model_validate(sample()))
    ref = suites.SuiteRef.model_validate(saved["ref"])
    with p.db.transaction(write=True) as session:
        row = session.get(SuiteRevision, ("alpha", ref.id, 1))
        if change == "cases":
            row.cases = list(reversed(row.cases))
        elif change == "name":
            row.name = "edited"
        elif change == "timestamp":
            row.created_at += 1
        elif change == "audit":
            event = session.get(Event, ("alpha", row.sequence))
            event.data = {**event.data, "count": 3}
        else:
            row.content_hash = "f" * 64
    with pytest.raises(Problem, match="audit event"):
        queue(p.db, p.settings, p.operator, "eval", Experiment(suite_ref=ref))


def test_concurrent_revisions_only_one_can_extend_the_same_parent(platform):
    p = platform
    first, _ = suites.save(p.db, p.operator, "initial", suites.NewSuite.model_validate(sample()))
    suite_id = first["ref"]["id"]

    def revise(index):
        try:
            result, created = suites.save(
                p.db,
                p.operator,
                f"v{index}",
                suites.Revise(parent=1, cases=examples()[index : index + 1]),
                suite_id,
            )
            return result["ref"]["revision"] if created else None
        except Problem as exc:
            return exc.code

    with ThreadPoolExecutor(2) as pool:
        outputs = list(pool.map(revise, [0, 1]))
    assert 2 in outputs and "revision_conflict" in outputs
    with p.db.transaction() as session:
        assert len(suites.list_revisions(session, "alpha", 25, None, suite_id)) == 2


@pytest.mark.parametrize(
    "body",
    [
        {"name": " ", "cases": [{}]},
        {"name": "test", "cases": []},
        {"name": "x", "cases": sample()["cases"] * 17},
    ],
)
def test_invalid_saved_suite_is_rejected(body):
    with pytest.raises(ValidationError):
        suites.NewSuite.model_validate(body)


def _point(p, run, kind):
    with p.db.transaction() as session:
        e = session.scalar(
            select(Event).where(
                Event.tenant == run.tenant, Event.run_id == run.id, Event.kind == kind
            )
        )
        assert e is not None
        return {"sequence": e.sequence, "hash": e.hash}


def test_replay_and_case_pin_the_same_reviewed_observation(platform, api):
    p = platform
    operator = auth(p.db)
    first = p.drain(p.submit())
    point = _point(p, first, "order.read")
    p.approve(first)
    with p.db.transaction(write=True) as session:
        order = session.get(Order, ("alpha", "ORD-7829"))
        order.version += 1
        order.refunded_cents = 32_100
    second = p.drain(first)
    assert second.status == "awaiting_approval" and second.approval_id != first.approval_id
    changed = _point(p, second, "evidence.changed")
    url = f"/v1/runs/{first.id}/replay"
    for reference, version, refunded in [(point, 1, 0), (changed, 2, 32_100), (None, 2, 32_100)]:
        key = "snapshot-" + str(reference["sequence"] if reference else "latest")
        headers = {**operator, "Idempotency-Key": key}
        body = {"snapshot_event": reference} if reference else {}
        result = api.post(url, headers=headers, json=body).raise_for_status().json()
        assert result["snapshot"]["version"] == version
        assert result["source_run"] == first.id and result["sandbox"]
        with p.db.transaction() as session:
            fork = session.get(Run, result["id"])
            queued = session.scalar(select(Event).where(Event.run_id == fork.id))
            assert queued.data.get("snapshot_event") == reference
        done = p.drain(fork)
        assert done.status == "succeeded"
        assert done.simulation["before_cents"] == first.snapshot["paid_cents"] - refunded
        assert done.decision["verdict"] == "approval"
        assert api.post(url, headers=headers, json=body).json()["id"] == result["id"]
        other = {"snapshot_event": point if reference != point else changed}
        assert api.post(url, headers=headers, json=other).json()["code"] == "key_conflict"
        draft = (
            api.post(
                "/v1/evaluation-suite/from-run",
                headers=operator,
                json={
                    **body,
                    "run_id": first.id,
                    "title": "Test",
                    "reason": "Refund",
                    "expected": "approval",
                },
            )
            .raise_for_status()
            .json()
        )
        assert draft["snapshot"]["refunded_cents"] == refunded
        assert draft["snapshot"]["version"] == 1
        assert "snapshot_event" not in draft and first.id not in str(draft)
    assert p.get(first).approval_id == second.approval_id
    with p.db.transaction() as session:
        assert session.scalar(select(LedgerEntry)) is None
        assert session.scalar(select(Delivery)) is None
        assert session.get(Order, ("alpha", "ORD-7829")).refunded_cents == 32_100
        assert verify_chain(session, "alpha")["valid"]


def test_final_gate_snapshot_explains_a_new_refusal(platform, api):
    p = platform
    source = p.drain(p.submit())
    p.approve(source)
    with p.db.transaction(write=True) as session:
        order = session.get(Order, ("alpha", "ORD-7829"))
        order.version, order.state = 2, "frozen"
    blocked = p.drain(source)
    assert blocked.error == "order.unavailable" and blocked.simulation is None
    assert blocked.snapshot["version"] == 2 and blocked.snapshot["state"] == "frozen"
    for kind, expected in [("order.read", "succeeded"), ("policy.blocked", "blocked")]:
        point = _point(p, blocked, kind)
        body = {"snapshot_event": point}
        result = (
            api.post(
                f"/v1/runs/{source.id}/replay",
                headers={**auth(p.db), "Idempotency-Key": kind},
                json=body,
            )
            .raise_for_status()
            .json()
        )
        with p.db.transaction() as session:
            fork = session.get(Run, result["id"])
        assert p.drain(fork).status == expected


def test_snapshot_reference_fails_closed_for_unrelated_or_edited_events(platform, api):
    p = platform
    source = p.drain(p.submit())
    other = p.drain(p.submit(key="other"))
    ref = _point(p, source, "order.read")
    url = f"/v1/runs/{source.id}/replay"
    headers = {**auth(p.db), "Idempotency-Key": "isolated"}
    for invalid in [
        {**ref, "hash": "0" * 64},
        {**ref, "sequence": 2**63 - 1},
        _point(p, source, "run.queued"),
        _point(p, source, "approval.requested"),
        _point(p, other, "order.read"),
    ]:
        body = {"snapshot_event": invalid}
        assert api.post(url, headers=headers, json=body).json()["code"] == "snapshot_event_invalid"
        case = {
            **body,
            "run_id": source.id,
            "title": "Risk",
            "reason": "Refund",
            "expected": "approval",
        }
        assert (
            api.post("/v1/evaluation-suite/from-run", headers=headers, json=case).json()["code"]
            == "snapshot_event_invalid"
        )
    for invalid in [
        {"sequence": 1},
        {**ref, "hash": "invalid"},
        {**ref, "sequence": False},
        {**ref, "sequence": 2**63},
        {**ref, "sequence": "1"},
        {**ref, "snapshot": source.snapshot},
    ]:
        assert api.post(url, headers=headers, json={"snapshot_event": invalid}).status_code == 422
    for foreign in (auth(p.db, tenant="beta"), auth(p.db, agent="refund-assistant")):
        assert (
            api.post(url, headers={**headers, **foreign}, json={"snapshot_event": ref}).status_code
            == 404
        )
    with p.db.transaction(write=True) as session:
        original = session.get(Run, source.id)
        original.intent = {**original.intent, "amount_cents": 100}
    assert (
        api.post(url, headers=headers, json={"snapshot_event": ref}).json()["code"]
        == "snapshot_event_invalid"
    )
    with p.db.transaction() as session:
        assert not session.scalar(select(Run).where(Run.source_run == source.id))


def test_snapshot_checks_the_bytes_of_both_events(platform):
    from sqlalchemy.orm.attributes import set_committed_value

    from blackbox.domain import SnapshotEvent
    from blackbox.evidence import captured_snapshot

    p = platform
    source = p.drain(p.submit())
    ref = SnapshotEvent.model_validate(_point(p, source, "order.read"))
    with pytest.raises(Problem, match="source run"):
        p.submit(key="impossible", sandbox=True, snapshot_event=ref)
    with pytest.raises(Problem, match="Run not found"):
        p.cmd.submit(
            p.operator.model_copy(update={"agent": "refund-assistant", "subject": "elsewhere"}),
            Intent.model_validate(source.intent),
            "forbidden",
            sandbox=True,
            source_run=source.id,
            snapshot_event=ref,
        )
    for kind in ("run.queued", "order.read"):
        old = _point(p, source, kind)
        with p.db.transaction() as session:
            event = session.get(Event, (source.tenant, old["sequence"]))
            set_committed_value(event, "data", {**event.data, "unrecorded": "bad"})
            with pytest.raises(Problem, match="observation"):
                captured_snapshot(session, source, ref)
