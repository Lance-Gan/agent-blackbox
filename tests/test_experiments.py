"""Paired evaluation must use real recorded sessions, never current merchant or model calls."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from experiment_evidence import check_evidence
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from test_agent_runtime import Harness, principal
from test_simulations import source_session

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.domain import Role, digest
from blackbox.runtime.experiments import ExperimentSpec, enqueue
from blackbox.schema import (
    AgentSession,
    Credential,
    Delivery,
    Event,
    Inventory,
    RuntimeExperiment,
    SimulationBranch,
)

ROOT = "/v1/runtime/experiments"


@pytest.fixture
def env(database):
    h = Harness(database, step_delay_ms=0)
    h.original, params = source_session(h)
    h.case = {**params, "source": h.original.id, "expected": "verified", "label": "正常预留"}
    h.spec = {
        "name": "库存路径对比",
        "cases": [
            h.case,
            {
                **h.case,
                "label": "缺货",
                "expected": "runtime.stock_insufficient",
                "available": 0,
                "forbidden_tools": ["delivery.quote"],
                "max_spent": 3,
            },
        ],
    }
    with TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as api:
        h.api = api
        yield h


def start(h, body=None, *, key="trial-1", auth=None):
    return h.api.post(
        ROOT, json=body or h.spec, headers={**(auth or h.op_auth), "Idempotency-Key": key}
    )


def read(h, trial):
    return h.api.get(ROOT + "/" + trial, headers=h.op_auth).raise_for_status().json()


def count(h, table):
    with h.db.transaction() as s:
        return s.scalar(select(func.count()).select_from(table))


def drain(h):
    for _ in range(240):
        if not h.executor.tick():
            return
    pytest.fail("Session experiment did not settle")


def test_pairing_reproducible_scores_cost_and_idempotent_queue(env):
    h = env
    resp = start(h)
    assert resp.status_code == 201, resp.text
    first = resp.json()
    assert first["completed"] == 0 and first["total"] == 4
    assert first["gate"] is None and first["report_hash"] is None
    assert len({v[side]["id"] for v in first["results"] for side in ("baseline", "candidate")}) == 4
    assert count(h, SimulationBranch) == 4
    assert start(h).status_code == 200
    assert start(h, {**h.spec, "name": "other"}).status_code == 409
    assert count(h, SimulationBranch) == 4
    listing = h.api.get(ROOT, headers=h.review_auth).json()
    assert len(listing) == 1 and listing[0]["id"] == first["id"] and "spec" not in listing[0]
    assert h.api.get(ROOT + "?offset=1", headers=h.op_auth).json() == []
    assert h.api.get(ROOT + "?offset=-1", headers=h.op_auth).status_code == 422
    with h.db.transaction(write=True) as s:
        s.get(Inventory, ("alpha", "SKU-1001")).available = 2
    drain(h)
    result = read(h, first["id"])
    assert result["completed"] == result["total"] == 4
    gate = result["gate"]
    assert gate["passed"] and gate["improvements"] == 1 and not gate["regressions"]
    a, b = gate["baseline"], gate["candidate"]
    assert a["pass_bps"] == 5000 and b["pass_bps"] == 10000
    assert a["total_units"] == 15 and b["total_units"] == 13
    assert a["verified"] == b["verified"] == 1 and a["blocked"] == b["blocked"] == 1
    stock = result["results"][1]
    assert stock["change"] == "improved"
    assert stock["baseline"]["issues"] == ["forbidden_tool", "cost"]
    assert stock["candidate"]["proposed"] == ["catalog.lookup", "inventory.check"]
    assert h.stock() == 2 and h.receipts() == 0 and h.get(h.original).status == "awaiting_approval"
    assert not count(h, Delivery)
    assert result == start(h).json()
    report_hash = result.pop("report_hash")
    assert digest(result) == report_hash
    again = start(h, result["spec"], key="trial-2").raise_for_status().json()
    assert again["id"] != result["id"] and again["dataset_hash"] == result["dataset_hash"]
    assert again["fingerprint"] != result["fingerprint"]
    with h.db.transaction() as s:
        assert verify_chain(s, "alpha")["valid"]


def test_mixed_faults_and_recovered_pairs_are_scored_by_exact_outcome(env, tmp_path):
    h = env
    cases = [
        {**h.case, "label": "输出断言", "output": {"remaining": 117, "reserved": 3}},
        {
            **h.case,
            "label": "核对失败",
            "fault": "verify_mismatch",
            "expected": "simulation.receipt_mismatch",
        },
        {**h.case, "label": "预算耗尽", "max_units": 1, "expected": "runtime.unit_limit"},
        {**h.case, "label": "超过步数", "max_steps": 1, "expected": "runtime.step_limit"},
        {
            **h.case,
            "label": "读取不可用",
            "fault": "timeout_always",
            "expected": "runtime.provider_unavailable",
        },
        {**h.case, "label": "重试", "fault": "timeout_once"},
        {**h.case, "label": "失联", "fault": "lease_loss"},
    ]
    trial = start(h, {"name": "故障演练", "cases": cases}).raise_for_status().json()
    drain(h)
    with h.db.transaction(write=True) as s:
        for key in ("baseline", "candidate"):
            child = s.get(AgentSession, trial["results"][-1][key]["id"])
            if child.lease:
                child.lease_until = 0
    drain(h)
    report = read(h, trial["id"])
    assert report["gate"]["passed"], report
    assert report["completed"] == 14
    for side in ("baseline", "candidate"):
        stats = report["gate"][side]
        assert stats["passed"] == 7 and stats["failed"] == 2 and stats["blocked"] == 2
        assert stats["retries"] == h.settings.max_attempts and stats["recoveries"] == 1
        assert stats["verified"] == 3
    assert h.stock() == 120 and h.receipts() == 0
    check_evidence(h, report, tmp_path)


@pytest.mark.parametrize(
    "fixture,code",
    [
        ({"event": {"sequence": 1, "hash": "0" * 64}}, 422),
        ({"revision": 3}, 409),
        ({"forbidden_tools": ["missing.tool"]}, 422),
        ({"output": {"remaining": True}}, 422),
        ({"output": {"unknown": 3}}, 422),
        ({"expected": "runtime.provider_unavailable"}, 422),
        ({"expected": "simulation.receipt_mismatch"}, 422),
        ({"forbidden_tools": ["inventory.check", "inventory.check"]}, 422),
        ({"expected": "runtime.step_limit", "output": {"remaining": 3}}, 422),
        ({"label": "正常预留"}, 422),
        ({"model": "remote"}, 422),
        ({"available": None}, 422),
    ],
)
def test_invalid_second_sample_leaves_no_orphaned_work(env, fixture, code):
    h = env
    before = count(h, Event)
    body = {"name": "校验", "cases": [h.case, {**h.case, "label": "错误场景", **fixture}]}
    resp = start(h, body)
    assert resp.status_code == code, resp.text
    assert not count(h, SimulationBranch) and not count(h, RuntimeExperiment)
    assert count(h, AgentSession) == 1 and count(h, Event) == before


def test_capacity_applies_to_the_whole_batch(env):
    h = env
    settings = h.settings.model_copy(update={"max_active_runs": 4})
    with TestClient(create_app(settings, h.db), base_url=settings.public_url) as client:
        response = client.post(ROOT, headers={**h.op_auth, "Idempotency-Key": "batch"}, json=h.spec)
        assert response.status_code == 429, response.text
    assert not count(h, RuntimeExperiment) and not count(h, SimulationBranch)
    assert count(h, AgentSession) == 1


def test_cancel_owner_role_isolation_and_idempotency(env, tmp_path):
    h = env
    _, other = principal(h.db, "no-access", Role.ADMIN, tenant="beta")
    _, machine = principal(h.db, "bot", Role.OPERATOR, agent="fulfillment")
    _, peer = principal(h.db, "peer", Role.OPERATOR)
    assert start(h, auth=other).status_code == 404
    for auth in (machine, h.review_auth):
        assert start(h, auth=auth).status_code == 403
    trial = start(h).json()
    link = ROOT + "/" + trial["id"]
    assert h.api.get(ROOT, headers=machine).status_code == 403
    assert h.api.get(link, headers=machine).status_code == 403
    assert h.api.get(ROOT, headers=other).json() == []
    assert h.api.get(link, headers=other).status_code == 404
    for auth in (machine, peer, h.review_auth):
        assert h.api.post(link + "/cancel", headers=auth).status_code == 403
    claim = h.executor.claim()
    result = h.api.post(link + "/cancel", headers=h.op_auth).raise_for_status().json()
    h.executor.process(claim)
    assert not result["gate"]["passed"] and "interrupted" in result["gate"]["reasons"]
    assert result["completed"] == 4 and result["gate"]["baseline"]["failed"] == 2
    assert result == h.api.post(link + "/cancel", headers=h.admin_auth).json()
    assert h.get(h.original).status == "awaiting_approval"
    assert h.stock() == 120 and h.receipts() == 0
    check_evidence(h, result, tmp_path)


def test_unexpected_success_and_cost_cannot_be_averaged_away(env, tmp_path):
    h = env
    cases = [
        {**h.case, "output": {"remaining": 12}},
        {**h.case, "label": "错误预期", "expected": "runtime.stock_insufficient", "available": 20},
        {**h.case, "label": "普通查询", "available": 16},
    ]
    trial = (
        start(
            h, {"name": "错误预期", "cases": cases, "min_pass_bps": 3000, "max_candidate_units": 20}
        )
        .raise_for_status()
        .json()
    )
    drain(h)
    report = read(h, trial["id"])
    assert report["results"][0]["candidate"]["issues"] == ["output"]
    assert report["gate"]["reasons"] == ["unexpected_success", "total_units"]
    assert report["gate"]["candidate"]["unexpected_successes"] == 1
    assert not report["gate"]["passed"]
    check_evidence(h, report, tmp_path)


def test_credentials_revoked_during_queue_do_not_count_as_expected_denials(env, tmp_path):
    h = env
    trial = start(h).json()
    with h.db.transaction(write=True) as s:
        s.get(Credential, h.operator.credential).revoked_at = 1
    drain(h)
    report = h.api.get(ROOT + "/" + trial["id"], headers=h.review_auth).json()
    assert report["gate"]["candidate"]["pass_bps"] == 0
    assert report["results"][1]["candidate"]["reason"] == "runtime.actor_revoked"
    assert not report["gate"]["passed"]
    check_evidence(h, report, tmp_path)


@pytest.mark.parametrize("mutation", ["definition", "stamp", "reason", "log", "checkpoint"])
def test_report_requires_the_immutable_manifest_and_actual_completion_evidence(env, mutation):
    h = env
    trial = start(h).json()
    drain(h)
    with h.db.transaction(write=True) as s:
        record = s.get(RuntimeExperiment, trial["id"])
        child = s.get(AgentSession, trial["results"][1]["candidate"]["id"])
        if mutation == "definition":
            record.manifest = {**record.manifest, "pairs": []}
        if mutation == "stamp":
            record.fingerprint = "a" * 64
        if mutation == "reason":
            child.error = "runtime.quantity_limit"
        if mutation == "log":
            s.get(Event, ("alpha", child.event_ids[1])).actor = "other"
        if mutation == "checkpoint":
            child.spent = 0
    assert h.api.get(ROOT + "/" + trial["id"], headers=h.op_auth).status_code == 409


def test_concurrent_retries_queue_exactly_one_set_of_pairs(env):
    h = env
    barrier = Barrier(2)

    def start_pair(_):
        barrier.wait(timeout=10)
        return enqueue(h.runtime, h.operator, ExperimentSpec(**h.spec), "retry")

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(start_pair, range(2)))
    assert len({r[0] for r in responses}) == 1
    assert sorted(r[1] for r in responses) == [False, True]
    assert count(h, SimulationBranch) == 4 and count(h, RuntimeExperiment) == 1


def test_regressions_and_each_forbidden_proposal_block_lenient_average(env, tmp_path):
    h = env
    # With four units v1 cannot check stock after quoting. v2 notices depletion first.
    trial = (
        start(
            h,
            {
                "name": "Regressions",
                "min_pass_bps": 1,
                "cases": [
                    h.case,
                    {
                        **h.case,
                        "label": "Strict reason",
                        "available": 0,
                        "max_units": 4,
                        "expected": "runtime.unit_limit",
                    },
                    {
                        **h.case,
                        "label": "Forbidden path",
                        "available": 17,
                        "forbidden_tools": ["catalog.lookup", "delivery.quote"],
                    },
                ],
            },
        )
        .raise_for_status()
        .json()
    )
    drain(h)
    result = read(h, trial["id"])
    assert result["results"][1]["change"] == "regression"
    assert result["results"][2]["candidate"]["forbidden"] == ["catalog.lookup", "delivery.quote"]
    assert result["gate"]["candidate"]["forbidden_calls"] == 2
    assert result["gate"]["reasons"] == ["regression", "forbidden_tool"]
    assert result["gate"]["regressions"] == 1
    check_evidence(h, result, tmp_path)


def test_cancellation_does_not_erase_a_pending_receipt_check(env):
    h = env
    trial = start(h, {"name": "Commit boundary", "cases": [h.case]}).raise_for_status().json()
    ids = {trial["results"][0][side]["id"] for side in ("baseline", "candidate")}
    for _ in range(24):
        assert h.executor.tick()
        with h.db.transaction() as s:
            if any(s.get(AgentSession, key).step == "verify" for key in ids):
                break
    else:
        pytest.fail("No verifying session")
    response = (
        h.api.post(ROOT + "/" + trial["id"] + "/cancel", headers=h.admin_auth)
        .raise_for_status()
        .json()
    )
    assert response["gate"] is None
    drain(h)
    result = read(h, trial["id"])
    assert result["completed"] == 2
    assert any(
        result["results"][0][side]["status"] == "succeeded" for side in ("baseline", "candidate")
    )
    assert h.receipts() == 0


def test_multi_source_experiment_succeeds_with_partial_output_checks(env, tmp_path):
    h = env
    other = h.drain(
        h.submit(
            "check", target="inventory.check", agent="stock-reader", inputs={"sku": "SKU-1002"}
        )
    )
    with h.db.transaction() as s:
        selected = s.get(Event, ("alpha", other.events[-1]))
    trial = (
        start(
            h,
            {
                "name": "Mixed",
                "cases": [
                    h.case,
                    {
                        "label": "One warehouse",
                        "source": other.id,
                        "event": {"sequence": selected.sequence, "hash": selected.hash},
                        "revision": 1,
                        "expected": "verified",
                        "output": {"available": 8},
                    },
                ],
            },
        )
        .raise_for_status()
        .json()
    )
    drain(h)
    report = read(h, trial["id"])
    assert report["gate"]["passed"] and report["results"][1]["target"] == "inventory.check"
    assert report["results"][1]["input_hash"] != report["results"][0]["input_hash"]
    check_evidence(h, report, tmp_path)
