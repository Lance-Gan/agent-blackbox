"""Tie the recorded tour to the immutable audit excerpt and separately queried ledger."""

import hashlib
import json
from pathlib import Path

from blackbox_sdk import verify_export

DEMO = Path(__file__).resolve().parents[1] / "docs" / "demo"


def test_recorded_demo_assets_and_audit_prefix():
    manifest = (DEMO / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    checksums = {name: digest for digest, name in (line.split() for line in manifest)}
    assert checksums.keys() == {
        "blackbox.mp4",
        "blackbox.zh-CN.srt",
        "events.ndjson",
        "head.json",
        "ledger.json",
    }
    for name, checksum in checksums.items():
        assert hashlib.sha256((DEMO / name).read_bytes()).hexdigest() == checksum
    verified = verify_export(DEMO / "events.ndjson", checkpoint=DEMO / "head.json")
    assert verified["tenant"] == "demo"
    assert verified["checked"] == verified["independently_pinned_through"] == 43
    assert verified["hash"] == "bfa4d6f91bf776938070527ba9d407414e9c7dd85a0c72ceec9e24ce4ceac5ed"


def test_recorded_approval_and_shadow_retry_match_independent_database_snapshot():
    # Index 0 is the archive header, so array indices match the on-screen event numbers.
    events = [json.loads(row) for row in (DEMO / "events.ndjson").read_bytes().splitlines()]
    order = json.loads((DEMO / "ledger.json").read_bytes())
    summary = events[26]["data"]["summary"]
    assert [summary[k]["passed"] for k in ("baseline", "candidate")] == [12, 16]
    assert summary["baseline"]["count"] == summary["candidate"]["count"] == 16
    before = events[28]["data"]["output"]
    assert order["order_id"] == before["order_id"] == "ORD-7FE36ED5"
    assert events[30]["data"]["output"]["verdict"] == "approval"
    assert events[30]["data"]["rules"]["auto_limit_cents"] == 100_000
    forecast = events[31]["data"]["output"]
    assert forecast["writes"] == 0 and forecast["after_cents"] == 350_000
    request, approval, execution, verified = events[32:36]
    assert [item["kind"] for item in (request, approval, execution, verified)] == [
        "approval.requested",
        "approval.approved",
        "gateway.executed",
        "run.succeeded",
    ]
    assert request["data"]["approval_id"] == approval["data"]["approval_id"]
    assert (
        request["data"]["fingerprint"]
        == approval["data"]["fingerprint"]
        == execution["data"]["fingerprint"]
    )
    assert events[27]["actor"] != approval["actor"]
    assert not events[27]["data"]["sandbox"]
    [entry] = order["ledger"]
    receipt = execution["data"]["output"]
    assert verified["data"]["output"] == {"receipt": receipt, "verified": True, "sandbox": False}
    assert entry["operation_id"] == receipt["operation_id"] == events[27]["run_id"]
    assert receipt["amount_cents"] == entry["amount_cents"] == order["refunded_cents"] == 500_000
    assert order["paid_cents"] - order["refunded_cents"] == forecast["after_cents"]
    assert before["version"] + 1 == entry["version"] == order["version"] == receipt["version"]

    replay = events[36]["data"]
    assert replay["sandbox"] and replay["source"] == entry["operation_id"]
    assert replay["snapshot_event"] == {"sequence": 28, "hash": events[28]["hash"]}
    assert replay["fault"] == "timeout_once"
    assert [e["kind"] for e in events[36:]].count("step.retry") == 1
    assert events[37]["data"]["error"] == "order.timeout"
    assert events[42]["kind"] == "sandbox.applied"
    assert events[43]["data"]["output"]["sandbox"] and events[43]["data"]["output"]["verified"]
    assert events[43]["run_id"] != entry["operation_id"]
    assert not any(e["kind"].startswith("gateway.") for e in events[36:])
