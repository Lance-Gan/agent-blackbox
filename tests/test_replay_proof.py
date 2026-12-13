"""Both replay endpoints and every intervening task event must be independently checkable."""

import json
import sys
from copy import deepcopy
from itertools import pairwise

import pytest
from blackbox_sdk import AuditIntegrityError, verify_replay, verify_signed_replay
from blackbox_sdk.audit import MAX_RECORD
from blackbox_sdk.cli import main
from blackbox_sdk.replay import FORMAT
from experiment_evidence import archive_for
from test_audit_export import attested as attested
from test_audit_export import sign_head
from test_experiments import env as env

from blackbox.domain import canonical, digest


def capture(h, tmp_path, kind, subject):
    index, archive, head = archive_for(h, {}, tmp_path)
    all_events = [json.loads(line) for line in archive.read_text().splitlines()[1:]]
    selected = [
        event
        for event in all_events
        if (event["run_id"] if kind == "order" else event["data"].get("session_id")) == subject
    ]
    # Start part-way through history. No identities or business payload in the handoff.
    rows = [
        {key: event[key] for key in ("sequence", "kind", "at", "hash")} for event in selected[1:-1]
    ]
    assert len(rows) >= 3
    document = {
        "format": FORMAT,
        "source": {"id": subject, "kind": kind},
        "events": rows,
        "elapsed_ms": rows[-1]["at"] - rows[0]["at"],
    }
    index.write_text(canonical(document))
    return index, archive, head, document


def order(platform, tmp_path):
    row = platform.drain(platform.submit())
    # Tenant-wide sequence numbers interleave. A second order is not part of this range.
    platform.submit(20_000, key="other")
    platform.drain(platform.approve(row))
    return capture(platform, tmp_path, "order", row.id)


def test_order_window_includes_wait_and_excludes_other_runs(platform, tmp_path):
    index, archive, head, document = order(platform, tmp_path)
    rows = document["events"]
    proof = verify_replay(
        index,
        archive,
        checkpoint=head,
        source_id=document["source"]["id"],
        start_hash=rows[0]["hash"],
        end_hash=rows[-1]["hash"],
    )
    assert proof["valid"] and proof["checked"] > proof["events_in_range"] == len(rows)
    assert proof["start"]["sequence"] == rows[0]["sequence"]
    assert proof["end"]["sequence"] == rows[-1]["sequence"]
    assert proof["review_events"] == 2 and proof["recoveries"] == 0
    times = {r["kind"]: r["at"] for r in rows}
    assert proof["review_wait_ms"] == times["approval.approved"] - times["approval.requested"]
    assert proof["elapsed_ms"] == document["elapsed_ms"]
    assert "approved test" not in canonical(proof)
    gap = proof["longest_gap"]
    assert (gap["ms"] if gap else 0) == max(b["at"] - a["at"] for a, b in pairwise(rows))
    with pytest.raises(AuditIntegrityError, match="replay_source_mismatch"):
        verify_replay(index, archive, checkpoint=head, source_id="run_" + "f" * 32)


def test_session_index_cannot_hide_change_in_origin_or_middle(env, tmp_path):
    index, archive, head, document = capture(env, tmp_path, "session", env.original.id)
    assert verify_replay(index, archive, checkpoint=head)["valid"]
    rows = document["events"]
    for forged in (
        [rows[0], *rows[2:]],
        [*rows[:1], rows[0], *rows[1:]],
        [rows[-1], *rows[1:-1], rows[0]],
        [rows[0]],
        [dict(rows[0], hash="0" * 64), *rows[1:]],
        [*rows[:-1], dict(rows[-1], hash="0" * 64)],
        [rows[0], dict(rows[1], kind="runtime.succeeded"), *rows[2:]],
        [rows[0], dict(rows[1], at=True), *rows[2:]],
        [dict(rows[0], sequence=False), *rows[1:]],
        [dict(rows[0], actor="other"), *rows[1:]],
    ):
        index.write_text(canonical({**document, "events": forged}))
        with pytest.raises(AuditIntegrityError):
            verify_replay(index, archive, checkpoint=head)
    for patch in (
        {"format": "wrong"},
        {"source": {"kind": "session", "id": "ses_" + "f" * 32}},
        {"source": {"kind": "order", "id": env.original.id}},
        {"elapsed_ms": document["elapsed_ms"] + 1},
        {"elapsed_ms": False},
        {"elapsed_ms": None},
        {"data": {"reason": "not part of the format"}},
        {"events": 4097 * [rows[0]]},
    ):
        index.write_text(canonical({**document, **patch}))
        with pytest.raises(AuditIntegrityError):
            verify_replay(index, archive, checkpoint=head)
    index.write_text(canonical(document))
    with pytest.raises(AuditIntegrityError, match="replay_endpoints_mismatch"):
        verify_replay(index, archive, checkpoint=head, start_hash=rows[0]["hash"])
    with pytest.raises(AuditIntegrityError, match="replay_endpoints_mismatch"):
        verify_replay(
            index, archive, checkpoint=head, start_hash=rows[0]["hash"], end_hash="f" * 64
        )
    # Shortening to another valid selection is detectable with independently saved endpoints.
    shorter = rows[1:]
    index.write_text(
        canonical(
            {**document, "events": shorter, "elapsed_ms": shorter[-1]["at"] - shorter[0]["at"]}
        )
    )
    assert verify_replay(index, archive, checkpoint=head)["valid"]
    with pytest.raises(AuditIntegrityError, match="replay_endpoints_mismatch"):
        verify_replay(
            index, archive, checkpoint=head, start_hash=rows[0]["hash"], end_hash=rows[-1]["hash"]
        )


def rewrite(archive, head, doc, index, change):
    records = [json.loads(line) for line in archive.read_text().splitlines()]
    anchor, *events = records
    rows = deepcopy(doc["events"])
    change(events, rows)
    for i, event in enumerate(events):
        if i:
            event["previous_hash"] = events[i - 1]["hash"]
        event["hash"] = digest({k: v for k, v in event.items() if k != "hash"})
    anchor["hash"] = events[-1]["hash"]
    for row in rows:
        original = events[row["sequence"] - 1]
        row.update(hash=original["hash"], at=original["at"])
    head.write_text(canonical(anchor) + "\n")
    archive.write_text("".join(canonical(record) + "\n" for record in records))
    index.write_text(canonical({**doc, "events": rows}))


def test_out_of_order_clock_is_not_a_negative_or_zero_latency(platform, tmp_path):
    index, archive, head, doc = order(platform, tmp_path)

    def regress(events, rows):
        events[rows[1]["sequence"] - 1]["at"] = rows[0]["at"] - 10

    rewrite(archive, head, {**doc, "elapsed_ms": None}, index, regress)
    proof = verify_replay(index, archive, checkpoint=head)
    assert proof["elapsed_ms"] is proof["review_wait_ms"] is proof["longest_gap"] is None


def test_session_prior_is_verified_even_before_start(env, tmp_path):
    index, archive, head, doc = capture(env, tmp_path, "session", env.original.id)

    def change(events, rows):
        first = next(e for e in events if e["data"].get("session_id") == env.original.id)
        first["data"]["prior"] = "0" * 64

    rewrite(archive, head, doc, index, change)
    with pytest.raises(AuditIntegrityError, match="replay_session_history_mismatch"):
        verify_replay(index, archive, checkpoint=head)


def test_full_archive_checked_after_last_visible_event(platform, tmp_path):
    index, archive, head, doc = order(platform, tmp_path)
    lines = archive.read_text().splitlines()
    end = doc["events"][-1]["sequence"]
    assert len(lines) > end + 1
    earlier = {**json.loads(lines[0]), "hash": json.loads(lines[end])["hash"], "sequence": end}
    stale = tmp_path / "stale-head"
    stale.write_text(canonical(earlier))
    with pytest.raises(AuditIntegrityError, match="replay_unpinned_head"):
        verify_replay(index, archive, checkpoint=stale)
    lines[-1] = canonical({**json.loads(lines[-1]), "actor": "changed"})
    archive.write_text("\n".join(lines) + "\n")
    with pytest.raises(AuditIntegrityError, match="event_hash_mismatch"):
        verify_replay(index, archive, checkpoint=head)


def test_reject_ambiguous_or_oversize_documents(tmp_path):
    path = tmp_path / "file"
    for data in (b'{"events":[],"events":[]}', b"\xff", b"[]", b" " * (MAX_RECORD * 2 + 1)):
        path.write_bytes(data)
        with pytest.raises(AuditIntegrityError):
            verify_replay(path, tmp_path / "absent", checkpoint=path)


def test_signed_and_unsigned_cli_use_no_network(platform, tmp_path, attested, monkeypatch, capsys):
    _, policy = attested
    index, archive, head, doc = order(platform, tmp_path)
    policy["tenant"] = "alpha"
    sign_head(tmp_path)
    result = verify_signed_replay(index, archive, **policy)
    assert result["signature_verified"] and result["source"] == doc["source"]
    monkeypatch.delenv("BB_TOKEN", raising=False)
    monkeypatch.setenv("BB_URL", "invalid")
    for suffix, extra in (
        ("", ["--checkpoint", str(head)]),
        (
            "-signed",
            [
                "--tenant",
                "alpha",
                "--allowed-signers",
                str(policy["allowed_signers"]),
                "--signature",
                str(policy["signature"]),
                "--signer",
                policy["signer"],
            ],
        ),
    ):
        argv = ["blackbox", "replay-check" + suffix, str(index), str(archive), *extra]
        monkeypatch.setattr(sys, "argv", argv)
        assert main() == 0
        assert json.loads(capsys.readouterr().out)["events_in_range"] == len(doc["events"])
        monkeypatch.setattr(sys, "argv", [*argv, "--end-hash", "f" * 64])
        assert main() == 3
        assert json.loads(capsys.readouterr().out)["valid"] is False
    with pytest.raises(AuditIntegrityError):
        verify_signed_replay(index, archive, **{**policy, "min_sequence": result["checked"] + 1})
    with pytest.raises(AuditIntegrityError):
        verify_signed_replay(index, archive, **{**policy, "tenant": "another"})
