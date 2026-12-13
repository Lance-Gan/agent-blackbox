"""Check the current English walkthrough offline with the bundled SDK (Python 3.10+)."""

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "docs/demo/english"
sys.path.insert(0, str(ROOT / "sdk/python/src"))
from blackbox_sdk import verify_benchmark, verify_experiment, verify_replay  # noqa: E402

FILES = {
    "walkthrough.mp4",
    "walkthrough.png",
    "walkthrough.en.srt",
    "walkthrough.zh-CN.srt",
    "head.json",
    "history.ndjson",
    "trial.json",
    "decisions.json",
    "range.json",
    "inventory.json",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(directory=SAMPLE):
    """Validate this recording's chapter anchors. Never connect to a running deployment."""
    checks = (directory / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    digests = {name: value for value, name in (line.split() for line in checks)}
    require(len(checks) == len(FILES) and set(digests) == FILES, "Unexpected walkthrough files")
    for name, expected in digests.items():
        require(
            hashlib.sha256((directory / name).read_bytes()).hexdigest() == expected,
            f"Digest mismatch for {name}",
        )

    def read(name):
        return json.loads((directory / name).read_bytes())

    def cues(language):
        blocks = (
            (directory / f"walkthrough.{language}.srt")
            .read_text(encoding="utf-8")
            .strip()
            .split("\n\n")
        )
        timings = []
        for number, block in enumerate(blocks, 1):
            index, span, cue = block.split("\n", 2)
            require(index == str(number) and cue.strip(), "Missing or disordered caption")
            begin, end = span.split(" --> ")
            require(
                begin < end and (not timings or timings[-1][1] == begin), "Invalid caption interval"
            )
            timings.append((begin, end))
        return timings

    timeline = cues("en")
    require(
        timeline == cues("zh-CN")
        and len(timeline) == 20
        and timeline[0][0] == "00:00:00,000"
        and timeline[-1][1] == "00:01:12,680",
        "Captions do not cover the same recording",
    )
    history = directory / "history.ndjson"
    head = directory / "head.json"
    trial = verify_experiment(directory / "trial.json", history, checkpoint=head)
    choices = verify_benchmark(directory / "decisions.json", history, checkpoint=head)
    interval = verify_replay(directory / "range.json", history, checkpoint=head)
    archive = trial["archive"]
    require(
        archive == choices["archive"]
        and archive["tenant"] == "demo"
        and archive["checked"] == 118
        and all(interval[k] == v for k, v in archive.items()),
        "Expected one 118-event demo archive",
    )

    # Only this small, fixed fixture uses sequence numbers as chapter references.
    rows = [json.loads(line) for line in history.read_bytes().splitlines()]
    order = rows[27:36]
    require(
        [item["kind"] for item in order]
        == [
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
        and all(row["run_id"] == order[0]["run_id"] for row in order)
        and rows[27]["actor"] != rows[33]["actor"]
        and rows[30]["data"]["rules"]["auto_limit_cents"] == 100_000
        and rows[30]["data"]["output"]["verdict"] == "approval"
        and rows[31]["data"]["output"]["writes"] == 0
        and rows[32]["data"]["approval_id"] == rows[33]["data"]["approval_id"]
        and {rows[i]["data"]["fingerprint"] for i in (32, 33, 34)}
        == {rows[30]["data"]["output"]["fingerprint"]},
        "Refund approval differs from the recorded request",
    )
    receipt = rows[34]["data"]["output"]
    outcome = rows[35]["data"]["output"]
    require(
        outcome["verified"] is True
        and outcome["sandbox"] is False
        and receipt == outcome["receipt"]
        and receipt["operation_id"] == order[0]["run_id"]
        and receipt["status"] == "settled"
        and receipt["order_id"] == rows[28]["data"]["output"]["order_id"]
        and receipt["currency"] == "CNY"
        and receipt["amount_cents"] == rows[27]["data"]["input"]["amount_cents"] == 500_000
        and rows[28]["data"]["output"]["paid_cents"] - receipt["amount_cents"]
        == rows[31]["data"]["output"]["after_cents"]
        == 350_000,
        "Refund receipt or amount differs",
    )
    stock = read("inventory.json")
    product = next(item for item in stock["before"] if item["sku"] == "SKU-1001")
    readout = rows[42]["data"]
    require(
        readout["reason"] == "runtime.step_limit"
        and readout["observation"]["tool"] == "inventory.check"
        and readout["observation"]["output"]["available"] == product["available"] == 120
        and readout["observation"]["output"]["stock_version"] == product["version"]
        and stock["before"] == stock["after"],
        "Inventory changed during a read-only drill",
    )
    experiment = read("trial.json")
    require(
        trial["passed"]
        and trial["children"] == 6
        and all(
            c["source"] == readout["session_id"] and c["event"]["hash"] == rows[42]["hash"]
            for c in experiment["spec"]["cases"]
        )
        and [
            (trial["gate"][k]["passed"], trial["gate"][k]["total_units"])
            for k in ("baseline", "candidate")
        ]
        == [(2, 25), (3, 23)],
        "The paired scenarios do not match the captured inventory",
    )
    branches = [result["candidate"] for result in experiment["results"]]
    require(
        interval["source"]["id"] == branches[2]["id"]
        and (interval["start"]["sequence"], interval["end"]["sequence"]) == (55, 62)
        and interval["events_in_range"] == 2
        and interval["recoveries"] == 1
        and interval["elapsed_ms"] == 562
        and rows[55]["kind"] == "runtime.lease_lost"
        and rows[62]["kind"] == "runtime.recovered"
        and branches[2]["event"]["hash"] == rows[101]["hash"],
        "Recovery points do not match the recorded branch",
    )
    cases = read("decisions.json")["preview"]["spec"]["cases"]
    require(
        choices["passed"]
        and choices["predictions"] == 8
        and choices["gate"]["disagreements"] == 1
        and choices["gate"]["baseline"]["passed"] == 3
        and choices["gate"]["candidate"]["passed"] == 4
        and all(c["source"] == branches[0]["id"] for c in cases)
        and cases[1]["event"]["hash"] == rows[65]["hash"]
        and choices["event"]["hash"] == rows[118]["hash"],
        "Tool comparison does not match the candidate session",
    )
    return {
        "valid": True,
        "archive": archive,
        "refund_cents": receipt["amount_cents"],
        "sandbox_branches": trial["children"],
        "stock_unchanged": True,
        "recovery_ms": interval["elapsed_ms"],
        "predictions": choices["predictions"],
        "disagreements": choices["gate"]["disagreements"],
    }


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))
