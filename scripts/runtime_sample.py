"""Verify the published runtime sample offline, or recreate it in a fresh local database.

Verification only needs the standard library and the bundled Python SDK. Reproduction
starts a process on a fresh loopback port and never accepts an arbitrary service URL.
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk" / "python" / "src"))
from blackbox_sdk import (  # noqa: E402
    Blackbox,
    export_audit,
    verify_benchmark,
    verify_experiment,
)

ORDER = ["catalog.lookup", "delivery.quote", "inventory.check", "inventory.reserve"]
V2 = [ORDER[0], ORDER[2], ORDER[1], ORDER[3]]
SKU = "SKU-1001"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def record(directory, name, data):
    with (directory / name).open("x", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")


def reproduce(directory):
    # Optional for rebuilding, never imported during offline review.
    import httpx
    from smoke import demo_server, wait_for

    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    with demo_server() as address:
        with httpx.Client(base_url=address, trust_env=False, timeout=5) as api:
            wait_for(api, "/readyz", "status", "ready")
        collect(directory, address)


def collect(directory, address):
    # Called only by this script's new local server or check_offline's own
    # disposable Compose project, before the refund smoke test.
    from urllib.parse import urlsplit

    url = urlsplit(address)
    require(url.scheme == "http" and url.hostname == "127.0.0.1" and url.port, "Local demo only")
    bb = Blackbox(address, demo=True)
    require(bb.me()["mode"] == "demo" and not bb.sessions(), "Expected a new demo")
    before = bb.inventory()
    spec = {
        "agent": "fulfillment",
        "target": ORDER[-1],
        "model": "local-v1",
        "objective": "恢复演练 · 只采集商品、报价和库存，第三步后停止。",
        "inputs": {"sku": SKU, "quantity": 1, "region": "east"},
        "max_steps": 3,
        "max_units": 5,
        "timeout_seconds": 120,
    }
    plan = bb.preview_session(spec)
    require(all(t["driver"] == "native" for t in plan["binding"]["tools"]), "Native tools only")
    source = bb.start_session(spec, key="sample-source", preview_hash=plan["fingerprint"])
    row = bb.wait_session(source["id"], interval=0.1)
    require(row["error"] == "runtime.step_limit" and not row["review"], "Source did not stop")
    observation = row["history"][-1]["output"]
    event = bb.session_events(row["id"])[-1]
    base = {
        "source": row["id"],
        "revision": row["binding"]["profile"]["revision"],
        "event": {"sequence": event["sequence"], "hash": event["hash"]},
        "max_steps": 4,
        "max_units": 10,
        "expected": "verified",
    }
    cases = [
        {
            **base,
            "label": "正常预留",
            "output": {"remaining": observation["available"] - 1, "reserved": 1},
        },
        {
            **base,
            "label": "缺货提前停止",
            "expected": "runtime.stock_insufficient",
            "available": 0,
            "forbidden_tools": ["delivery.quote"],
            "max_spent": 3,
        },
        {**base, "label": "失联后接管", "fault": "lease_loss"},
    ]
    for budget, filename in [(23, "passed.json"), (22, "blocked.json")]:
        experiment = bb.start_experiment(
            {"name": "恢复演练 · 库存预留", "cases": cases, "max_candidate_units": budget},
            key="drill-" + str(budget),
        )
        report = bb.wait_experiment(experiment["id"], interval=0.1)
        record(directory, filename, report)
        if budget == 23:
            normal = report["results"][0]["candidate"]["id"]
            points = bb.session_decisions(normal)["points"]
            require(len(points) == len(V2), "Expected four decisions")
            paired = {
                "name": "固定提议对照",
                "mode": "local",
                "cases": [
                    {"source": normal, "event": p["event"], "expected": label}
                    for p, label in zip(points, V2, strict=True)
                ],
            }
            preview = bb.preview_benchmark(paired)
            require(preview["model_requests"] == 0, "External requests are not permitted")
            job = bb.start_benchmark(paired, key="fixed-menu", preview_hash=preview["preview_hash"])
            record(directory, "decisions.json", bb.wait_benchmark(job["id"], interval=0.1))
    require(bb.get_session(row["id"]) == row, "Source was modified")
    record(directory, "inventory.json", {"before": before, "after": bb.inventory()})
    export_audit(bb, directory / "history.ndjson", checkpoint=directory / "head.json")


def verify(directory):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), "Duplicate field")
        return value

    def read(name):
        with (directory / name).open("rb") as stream:
            raw = stream.read(1_048_577)
        require(len(raw) <= 1_048_576, "Sample file is too large")
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique)

    history = directory / "history.ndjson"
    options = {"checkpoint": directory / "head.json"}
    trials = read("passed.json"), read("blocked.json")
    proofs = [
        verify_experiment(directory / name, history, **options)
        for name in ("passed.json", "blocked.json")
    ]
    choices = verify_benchmark(directory / "decisions.json", history, **options)
    require(
        all(
            p["tenant"] == "demo" and p["valid"] and p["archive"] == choices["archive"]
            for p in [*proofs, choices]
        ),
        "Expected one verified demo history",
    )
    require(proofs[0]["dataset_hash"] == proofs[1]["dataset_hash"], "Inputs changed")
    require(proofs[0]["id"] != proofs[1]["id"], "The control must be a separate experiment")
    source = trials[0]["spec"]["cases"][0]["source"]
    children = set()
    for index, (trial, proof) in enumerate(zip(trials, proofs, strict=True)):
        gate = proof["gate"]
        cases = trial["spec"]["cases"]
        require(
            trial["spec"]["max_candidate_units"] == 23 - index and len(cases) == 3,
            "Unexpected budget or case count",
        )
        require(
            all(c["source"] == source and c["event"] == cases[0]["event"] for c in cases),
            "Mixed sources",
        )
        require(
            cases[1]["available"] == 0
            and cases[1]["forbidden_tools"] == ["delivery.quote"]
            and cases[2]["fault"] == "lease_loss",
            "Unexpected scenario",
        )
        require(
            proof["passed"] == (index == 0)
            and gate["reasons"] == (["total_units"] if index else []),
            "Unexpected gate",
        )
        for side, passed, spent in [("baseline", 2, 25), ("candidate", 3, 23)]:
            result = gate[side]
            require(
                (result["passed"], result["total_units"], result["recoveries"])
                == (passed, spent, 1),
                "Unexpected score",
            )
            require(trial["results"][2][side]["recoveries"] == 1, "Recovery missing")
            children.update(item[side]["id"] for item in trial["results"])
    require(len(children) == 12 and source not in children, "Branches reused")
    decisions = read("decisions.json")
    selected = trials[0]["results"][0]["candidate"]["id"]
    cases = decisions["preview"]["spec"]["cases"]
    require(
        decisions["mode"] == "local"
        and all(c["source"] == selected for c in cases)
        and [c["expected"] for c in cases] == V2,
        "Wrong decision labels or source branch",
    )
    outcomes = choices["gate"]
    require(
        choices["passed"]
        and choices["predictions"] == 8
        and outcomes["baseline"]["passed"] == 3
        and outcomes["candidate"]["passed"] == 4
        and outcomes["disagreements"] == 1,
        "Unexpected decisions",
    )
    with history.open(encoding="utf-8") as stream:
        next(stream)
        events = [
            event for line in stream if (event := json.loads(line))["kind"].startswith("runtime.")
        ]
    require(
        not any(
            e["kind"].startswith("runtime.dispatch")
            or e["kind"]
            in {
                "runtime.committed",
                "runtime.approval_requested",
                "runtime.model_requested",
            }
            for e in events
        ),
        "Unexpected business action or remote planning",
    )
    starts = [e["data"] for e in events if e["kind"] == "runtime.started"]
    require(
        len(starts) == 13
        and {e["session_id"] for e in starts} == children | {source}
        and all(e["sandbox"] is (e["session_id"] != source) for e in starts),
        "Expected one source and twelve isolated sessions",
    )
    trace = [e for e in events if e["data"].get("session_id") == source]
    require(
        trace[0]["data"]["request"]["inputs"] == {"sku": SKU, "quantity": 1, "region": "east"}
        and trace[0]["data"]["request"]["model"] == "local-v1"
        and trace[0]["data"]["request"]["target"] == ORDER[-1]
        and trials[0]["spec"]["cases"][0]["event"]
        == {"sequence": trace[-1]["sequence"], "hash": trace[-1]["hash"]}
        and [e["data"]["observation"]["tool"] for e in trace if "observation" in e["data"]]
        == ORDER[:3]
        and trace[-1]["kind"] == "runtime.blocked"
        and trace[-1]["data"]["reason"] == "runtime.step_limit",
        "Source did not stop after three reads",
    )
    snapshots = read("inventory.json")
    require(set(snapshots) == {"before", "after"}, "Invalid inventory snapshots")
    for snapshot in snapshots.values():
        require(
            isinstance(snapshot, list)
            and len(snapshot) == 3
            and {item["sku"] for item in snapshot} == {"SKU-1001", "SKU-1002", "SKU-1003"}
            and all(
                set(item) == {"sku", "warehouse", "name", "available", "version", "weight_grams"}
                and type(item["available"]) is int
                and item["available"] >= 0
                and type(item["version"]) is int
                and item["version"] >= 1
                and type(item["weight_grams"]) is int
                and item["weight_grams"] > 0
                and all(isinstance(item[k], str) and item[k] for k in ("name", "warehouse"))
                for item in snapshot
            ),
            "Unexpected inventory structure",
        )
    require(snapshots["before"] == snapshots["after"], "Inventory snapshots differ")
    items = [item for item in snapshots["before"] if item["sku"] == SKU]
    require(len(items) == 1, "Expected one recorded SKU")
    product = items[0]
    available = product["available"]
    # The third read and the budget stop share a single event.
    stock = trace[-1]["data"]["observation"]
    require(
        stock["arguments"] == {"sku": SKU, "warehouse": product["warehouse"]}
        and stock["output"] == {"available": available, "stock_version": product["version"]}
        and trials[0]["spec"]["cases"][0]["output"] == {"remaining": available - 1, "reserved": 1},
        "Inventory differs from the recorded read",
    )
    return {
        "valid": True,
        "source": source,
        "archive": choices["archive"],
        "branches": len(children),
        "candidate_units": proofs[0]["gate"]["candidate"]["total_units"],
        "failed_control": proofs[1]["gate"]["reasons"],
        "fixed_menu_predictions": choices["predictions"],
        "snapshot_quantity": available,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=ROOT / "docs/demo/runtime")
    parser.add_argument(
        "--recreate",
        action="store_true",
        help="Write a new sample in a new directory, then verify it",
    )
    args = parser.parse_args()
    try:
        if args.recreate:
            reproduce(args.directory)
        print(json.dumps(verify(args.directory), ensure_ascii=False, indent=2))
    except (
        ValueError,
        OSError,
        KeyError,
        TypeError,
        IndexError,
        AttributeError,
        RecursionError,
    ) as exc:
        raise SystemExit(f"Sample not verified: {exc}") from exc
