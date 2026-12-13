"""A time-machine link selects one tenant-local event, never arbitrary payload data."""

import pytest
from test_api import client as client
from test_api import token

from blackbox.audit import record
from blackbox.domain import Role
from blackbox.readside import fetch_events
from blackbox.schema import Event


@pytest.mark.parametrize(
    ("prefix", "field"),
    [("ses", "session_id"), ("bench", "benchmark_id"), ("trial", "experiment_id")],
)
def test_only_authorized_entity_metadata_matches_in_audit_search(platform, prefix, field):
    p = platform
    target = prefix + "_" + "abcdef09" * 4
    with p.db.transaction(write=True) as s:
        item = record(s, "alpha", "runtime.demo", "runtime", {field: target})
        record(s, "alpha", "runtime.demo", "runtime", {"input": target, "nested": {field: target}})
        record(s, "alpha", "runtime.demo", "runtime", {field: target[:-1] + "8"})
        record(s, "beta", "runtime.demo", "runtime", {field: target})
    for term in [target, target.upper()]:
        hits = fetch_events(p.db, p.admin, 0, 50, search=term)
        assert [e["hash"] for e in hits] == [item.hash]
    assert len(fetch_events(p.db, p.reviewer, 0, 50, search=target[:14])) == 2
    assert len(fetch_events(p.db, p.admin, 0, 50, through=item.sequence, search=target[:14])) == 1
    assert not fetch_events(p.db, p.admin, 0, 50, search=prefix + "_abc%")
    assert not fetch_events(p.db, p.admin, 0, 50, search=prefix + "_")
    # A scoped identity must not discover hidden IDs, even on its own run.
    run = p.submit()
    with p.db.transaction(write=True) as s:
        record(s, "alpha", "run.demo", "runtime", {field: target}, run=run)
    actor = p.operator.model_copy(update={"role": Role.OPERATOR, "agent": run.intent["agent"]})
    assert not fetch_events(p.db, actor, 0, 50, search=target)


def test_verify_includes_the_selected_event_in_the_full_tenant_scan(database, client):
    _, viewer = token(database, Role.VIEWER, "reviewer")
    _, other = token(database, Role.VIEWER, "other", tenant="beta")
    _, scoped = token(database, Role.OPERATOR, "narrow", agent="refund-assistant")
    with database.transaction(write=True) as session:
        point = record(session, "alpha", "runtime.demo", "runtime", {"turn": 1})
        latest = record(session, "alpha", "runtime.demo", "runtime", {"turn": 2})
        for number in range(latest.sequence):
            record(session, "beta", "runtime.demo", "runtime", {"unrelated": number})

    def verify(params, headers=viewer):
        return client.get("/v1/audit/verify", headers=headers, params=params)

    pin = {"sequence": point.sequence, "event_hash": point.hash}
    original = verify({}).json()
    assert original["valid"] and original["hash"] == latest.hash
    assert original["checked"] == latest.sequence and "matched_event" not in original
    assert verify(pin).json() == {
        **original,
        "matched_event": {"sequence": point.sequence, "hash": point.hash},
    }
    assert verify(pin, scoped).status_code == 403
    for response in (
        verify(pin, other),
        verify(dict(pin, event_hash=latest.hash)),
        verify(dict(pin, sequence=latest.sequence + 1)),
    ):
        assert response.status_code == 409 and response.json()["code"] == "audit.event_mismatch"
    for invalid in (
        {"sequence": 1},
        {"event_hash": point.hash},
        dict(pin, sequence=0),
        dict(pin, event_hash="incorrect"),
        dict(pin, sequence=[point.sequence] * 2),
        dict(pin, event_hash=[point.hash] * 2),
    ):
        assert verify(invalid).status_code == 422

    # Even when the selected event matched, a broken suffix invalidates the check.
    with database.transaction(write=True) as session:
        session.get(Event, ("alpha", latest.sequence)).data = {"turn": 3}
    corrupt = verify(pin).json()
    assert not corrupt["valid"] and corrupt["first_invalid"] == latest.sequence
    assert "matched_event" not in corrupt
