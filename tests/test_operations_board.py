"""Operations must drill into the same tenant, time bounds and execution mode."""

from fastapi.testclient import TestClient

from blackbox import operations
from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.domain import Actor, Role, Status
from blackbox.identity import issue
from blackbox.schema import Run


def key(db, tenant="alpha", agent=None):
    actor = Actor(tenant=tenant, subject="staff", role=Role.OPERATOR, agent=agent)
    with db.transaction(write=True) as s:
        _, raw = issue(s, actor, issuer="fixture", ttl_seconds=600)
    return {"Authorization": "Bearer " + raw}


def test_summary_excludes_shadow_and_keeps_unresolved_older_work(platform, monkeypatch):
    p = platform
    a = p.drain(p.submit(1))
    p.drain(p.submit(1, key="shadow", sandbox=True))
    waiting = p.drain(p.submit(key="waiting"))
    assert waiting.status == Status.WAITING
    now = a.created_at + 3_600_000
    monkeypatch.setattr(operations, "now_ms", lambda: now)
    with p.db.transaction(write=True) as s:
        s.get(Run, waiting.id).created_at = a.created_at - 1
        s.get(Run, a.id).created_at = a.created_at + 1
    summary = operations.summary(p.db, p.admin, "1h")
    assert summary.counts == {Status.SUCCEEDED: 1}
    assert summary.buckets[0].counts == summary.counts
    assert summary.open_count == 1 and summary.attention[0].run_id == waiting.id
    assert summary.attention[0].expires_at
    assert summary.agents[0].count == 1 and summary.agents[0].succeeded == 1
    assert summary.mean_completion_ms is not None
    assert summary.end - summary.start == 3600000
    assert sum(sum(b.counts.values()) for b in summary.buckets) == 1
    assert operations.summary(p.db, p.admin, "7d").counts[Status.WAITING] == 1


def test_operations_access_drilldown_and_consistency(platform, monkeypatch):
    p = platform
    p.drain(p.submit(10))
    wait = p.drain(p.submit(key="wait"))
    last = p.submit(key="r")
    with p.db.transaction(write=True) as s:
        row = s.get(Run, last.id)
        row.status, row.retries = Status.REVIEW, 2
    monkeypatch.setattr(operations, "now_ms", lambda: last.created_at)
    url = "/v1/operations"
    settings = Settings(_env_file=None, mode="self-hosted")
    with TestClient(create_app(settings, p.db), base_url=settings.public_url) as c:
        headers = key(p.db)
        assert c.get(url).status_code == 401
        assert c.get(url, headers=key(p.db, agent="refund-assistant")).status_code == 403
        assert c.get(url + "?window=3h", headers=headers).status_code == 422
        other = c.get(url, headers=key(p.db, "beta")).json()
        assert other["counts"] == {} and other["attention"] == [] and other["agents"] == []
        data = c.get(url, headers=headers).raise_for_status().json()
        assert data["open_count"] == 2 and data["retries"] == 2
        assert [r["run_id"] for r in data["attention"]] == [last.id, wait.id]
        assert len(data["buckets"]) == 24
        assert data["buckets"][-1]["counts"]["needs_reconciliation"] == 1
        for b in (data["buckets"][0], data["buckets"][-1]):
            req = {"created_from": b["start"], "created_before": b["end"], "sandbox": False}
            result = c.post("/v1/runs/search", headers=headers, json=req).raise_for_status().json()
            assert len(result["items"]) == sum(b["counts"].values())
        for invalid in (
            {"created_from": 1, "created_before": 1},
            {"created_from": True},
            {"created_before": -1},
        ):
            assert c.post("/v1/runs/search", headers=headers, json=invalid).status_code == 422
