"""Operational aggregates must link to exactly the scoped, unredacted-for-humans detail set."""

import pytest
from fastapi.testclient import TestClient
from test_agent_runtime import Harness, principal

from blackbox.api import create_app
from blackbox.domain import Role, now_ms
from blackbox.schema import AgentSession

URL = "/v1/runtime/operations"
SEARCH = "/v1/runtime/sessions/search"


@pytest.fixture
def h(database):
    env = Harness(database)
    with TestClient(create_app(env.settings, env.db), base_url=env.settings.public_url) as api:
        env.api = api
        yield env


def test_session_aggregates_exclude_experiments_and_private_fields(h):
    read = h.drain(h.submit(target="inventory.check", inputs={"sku": "SKU-1001"}))
    assert read.status == "succeeded"
    rejected = h.drain(
        h.submit(
            key="empty",
            model="local-v1",
            inputs={"sku": "SKU-1003", "region": "east", "quantity": 2},
        )
    )
    assert rejected.status == "blocked"
    snapshot = h.api.get("/v1/runtime/sessions/" + read.id + "/events", headers=h.op_auth).json()[
        -1
    ]
    shadow = (
        h.api.post(
            "/v1/simulations/sessions/" + read.id,
            headers={**h.op_auth, "Idempotency-Key": "scope"},
            json={
                "revision": 1,
                "label": "Historical",
                "event": {"sequence": snapshot["sequence"], "hash": snapshot["hash"]},
            },
        )
        .raise_for_status()
        .json()
    )
    h.drain(read)
    data = h.api.get(URL, headers=h.review_auth).raise_for_status()
    for private in ("SKU-1001", "确认库存", read.id, rejected.id, "arguments", "submitter"):
        assert private not in data.text
    stats = data.json()
    assert stats["counts"] == {"succeeded": 1, "blocked": 1} and not stats["sandbox"]
    assert stats["spent"] == read.spent + rejected.spent
    assert stats["mean_completion_ms"] == read.finished_at - read.created_at
    assert stats["model_calls"] == stats["recoveries"] == stats["due_count"] == 0
    assert stats["open_count"] == stats["queue_lag_ms"] == 0
    assert len(stats["controllers"]) == len(stats["targets"]) == 2
    assert [row["model"] for row in stats["controllers"]] == ["local-v1", "local-v2"]
    assert len(stats["buckets"]) == 24 and stats["window"] == "24h"
    for group in stats["targets"]:
        rows = (
            h.api.post(
                SEARCH,
                headers=h.op_auth,
                json={
                    "agent": group["agent"],
                    "target": group["target"],
                    "sandbox": False,
                    "created_from": stats["start"],
                    "created_before": stats["end"],
                },
            )
            .raise_for_status()
            .json()["items"]
        )
        assert len(rows) == group["count"] == 1 and rows[0]["spent"] == group["spent"]
    sandbox = h.api.get(URL + "?sandbox=true", headers=h.op_auth).raise_for_status().json()
    assert sandbox["counts"] == {"succeeded": 1} and sandbox["spent"] == read.spent
    rows = h.api.post(SEARCH, headers=h.op_auth, json={"source": read.id, "sandbox": True}).json()[
        "items"
    ]
    assert len(rows) == 1 and rows[0]["id"] == shadow["id"]
    scoped = h.api.post(
        SEARCH, headers=h.op_auth, json={"model": "local-v1", "sandbox": False}
    ).json()["items"]
    assert [item["id"] for item in scoped] == [rejected.id]


def test_old_waits_stay_visible_and_the_queue_ignores_active_leases(h, monkeypatch):
    pending = h.drain(h.submit())
    proposal = h.submit(key="prop", model="sdk")
    work = h.submit(key="work")
    future = h.submit(key="future")
    busy = h.submit(key="reserved")
    due = h.submit(key="due")
    instant = now_ms()
    monkeypatch.setattr("blackbox.runtime.insights.now_ms", lambda: instant)
    first = instant + 1 - 3_600_000
    with h.db.transaction(write=True) as s:
        s.get(AgentSession, pending.id).created_at = first - 1
        s.get(AgentSession, proposal.id).created_at = first
        immediate = s.get(AgentSession, work.id)
        immediate.created_at, immediate.due_at = instant, instant - 4000
        immediate.retries, immediate.recoveries, immediate.model_calls = 2, 1, 3
        assigned = s.get(AgentSession, busy.id)
        assigned.lease_until, assigned.due_at = instant + 1, instant - 60000
        later = s.get(AgentSession, future.id)
        later.created_at, later.due_at = instant + 1, instant + 1000
        expired = s.get(AgentSession, due.id)
        expired.deadline, expired.due_at = instant - 5000, instant + 10
    result = h.api.get(URL + "?window=1h", headers=h.admin_auth).raise_for_status().json()
    assert result["start"] == first and result["end"] == instant + 1
    assert result["buckets"][0]["counts"] == {"awaiting_input": 1}
    assert result["buckets"][-1]["counts"] == {"queued": 3}
    assert result["open_count"] == 2 and result["queue_lag_ms"] == 5000 and result["due_count"] == 2
    assert {r["id"] for r in result["attention"]} == {pending.id, proposal.id}
    assert result["model_calls"] == 3 and result["retries"] == 2 and result["recoveries"] == 1
    assert result["mean_completion_ms"] is None
    for bucket in (result["buckets"][0], result["buckets"][-1]):
        query = {"created_from": bucket["start"], "created_before": bucket["end"], "sandbox": False}
        found = h.api.post(SEARCH, json=query, headers=h.op_auth).json()
        assert len(found["items"]) == sum(bucket["counts"].values())
    for i in range(15):
        h.submit(key=f"extra-{i}", model="sdk")
    stats = h.api.get(URL + "?window=7d", headers=h.op_auth).json()
    assert stats["open_count"] == 17 and len(stats["attention"]) == 12


def test_operations_are_human_only_and_dates_models_and_targets_are_bounded(h):
    h.submit(model="sdk")
    assert h.api.get(URL).status_code == 401
    _, machine = principal(h.db, "robot", Role.OPERATOR, agent="fulfillment")
    assert h.api.get(URL, headers=machine).status_code == 403
    _, other = principal(h.db, "beta-user", Role.VIEWER, tenant="beta")
    empty = h.api.get(URL, headers=other).raise_for_status().json()
    assert empty["counts"] == {} and not empty["targets"] and not empty["attention"]
    assert empty["open_count"] == empty["due_count"] == 0
    assert h.api.get(URL + "?window=365d", headers=h.admin_auth).status_code == 422
    for body in (
        {"created_from": 1, "created_before": 1},
        {"created_from": False},
        {"created_before": 2**63},
        {"model": "dynamic"},
        {"target": "unknown"},
        {"source": "bad/path"},
    ):
        assert h.api.post(SEARCH, headers=h.admin_auth, json=body).status_code == 422
