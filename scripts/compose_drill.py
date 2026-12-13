"""Crash experiments for the disposable verification Compose project, never the normal stack."""

import json
import os
import subprocess
import uuid
from pathlib import Path

import httpx
from smoke import wait_for


def compose(*args: str, script: str | None = None, expected: int = 0) -> None:
    process = subprocess.run(["docker", "compose", *args], input=script, text=True, timeout=90)
    if process.returncode != expected:
        raise RuntimeError(f"Unexpected exit {process.returncode}, expected {expected}")


CRASH = """
import os, time
from blackbox.config import Settings
from blackbox.db import Database,run_for
from blackbox.worker import Worker
from blackbox.domain import Step

settings=Settings()
assert settings.mode=="demo"
db=Database(settings.database_url)
worker=Worker(db,settings)
for _ in range(300):
    job=worker.claim()
    if job: break
    time.sleep(.05)
assert job and job.id==os.environ["DRILL_RUN"] and job.lease
if job.step==Step.OBSERVE:
    print("Forced exit after lease commit",job.id,flush=True)
    os._exit(71)
assert job.step==Step.EXECUTE
worker.process(job)
with db.transaction() as session:
    current=run_for(session,"demo",job.id)
    assert current.receipt and current.step==Step.VERIFY
print("Forced exit after ledger commit, before receipt verification",job.id,flush=True)
os._exit(72)
"""


AGENT_CRASH = """
import os,time
from blackbox.config import Settings
from blackbox.db import Database
from blackbox.runtime.worker import Executor
from blackbox.schema import AgentSession, Reservation

settings=Settings()
assert settings.mode=="demo"
db=Database(settings.database_url)
worker=Executor(db,settings)
item=worker.claim()
assert item and item.lease and item.id==os.environ["DRILL_SESSION"]
if item.step=="plan":
    print("Stopped agent after lease commit",item.id,flush=True)
    os._exit(73)
assert item.step=="apply"
worker.process(item)
with db.transaction() as session:
    assert session.get(AgentSession,item.id).step=="verify"
    assert session.get(Reservation,item.id).quantity==2
print("Stopped agent after stock commit",item.id,flush=True)
os._exit(74)
"""


BENCHMARK_CRASH = """
import os
from blackbox.config import Settings
from blackbox.db import Database
from blackbox.runtime.benchmark_worker import BenchmarkWorker
settings=Settings()
assert settings.mode=="demo"
worker=BenchmarkWorker(Database(settings.database_url),settings)
ticket=worker.claim()
assert ticket and ticket.id==os.environ["DRILL_BENCHMARK"] and ticket.cursor==0
assert worker.reserve(ticket)
print("Stopped comparison after first lease",ticket.id,flush=True)
os._exit(84)
"""


def compare_decisions(client: httpx.Client, endpoint: str) -> str:
    path = "/v1/runtime/benchmarks"
    points = client.get(endpoint + "/decisions").raise_for_status().json()["points"]
    assert len(points) == 4
    spec = {
        "name": "Next tool recovery",
        "mode": "local",
        "cases": [
            {"source": p["source"], "event": p["event"], "expected": p["original"]} for p in points
        ],
    }
    plan = client.post(path + "/preview", json=spec).raise_for_status().json()
    assert plan["model_requests"] == 0
    headers = {"Idempotency-Key": uuid.uuid4().hex}
    body = {"spec": spec, "preview_hash": plan["preview_hash"]}
    compose("stop", "worker")
    try:
        ticket = client.post(path, json=body, headers=headers).raise_for_status().json()
        job = ticket["id"]
        compose(
            "run",
            "--rm",
            "--no-deps",
            "-T",
            "-e",
            "DRILL_BENCHMARK=" + job,
            "--entrypoint",
            "python",
            "worker",
            "-",
            script=BENCHMARK_CRASH,
            expected=84,
        )
    finally:
        compose("start", "worker")
    report = wait_for(client, path + "/" + job, "status", "completed", timeout=110)
    assert report["gate"]["passed"] and report["gate"]["improvements"] == 1
    assert (
        report["completed"] == 8 and report["recoveries"] == 1 and len(report["predictions"]) == 8
    )
    assert client.post(path, json=body, headers=headers).raise_for_status().json() == report
    return job


def agent_drill(client: httpx.Client) -> None:
    """Exercise the managed API/worker roles and a real process exit on each side of a write."""
    path = "/v1/runtime/sessions"

    def stock() -> int:
        items = client.get("/v1/runtime/inventory").raise_for_status().json()
        return next(int(row["available"]) for row in items if row["sku"] == "SKU-1001")

    before = stock()
    assert before >= 2
    compose("stop", "worker")
    try:
        key = {"Idempotency-Key": uuid.uuid4().hex}
        request = {
            "agent": "fulfillment",
            "target": "inventory.reserve",
            "objective": "Check recoverable reservation",
            "inputs": {"sku": "SKU-1001", "quantity": 2, "region": "east"},
        }
        item = client.post(path, headers=key, json=request).raise_for_status().json()
        sid = item["id"]
        assert client.post(path, headers=key, json=request).raise_for_status().json()["id"] == sid
        endpoint = path + "/" + sid

        def crash(code: int) -> None:
            compose(
                "run",
                "--rm",
                "--no-deps",
                "-T",
                "-e",
                "DRILL_SESSION=" + sid,
                "--entrypoint",
                "python",
                "worker",
                "-",
                script=AGENT_CRASH,
                expected=code,
            )

        crash(73)
        compose("start", "worker")
        review = wait_for(client, endpoint, "status", "awaiting_approval", timeout=110)
        assert review["recoveries"] == 1 and stock() == before
        compose("stop", "worker")
        client.post(
            endpoint + "/decision",
            json={"decision": "approve", "fingerprint": review["review"]["fingerprint"]},
        ).raise_for_status()
        crash(74)
        assert stock() == before - 2
        assert client.get(endpoint).raise_for_status().json()["step"] == "verify"
    finally:
        compose("start", "worker")
    result = wait_for(client, endpoint, "status", "succeeded")
    assert result["result"]["remaining"] == before - 2 and stock() == before - 2
    history = client.get(endpoint + "/events").raise_for_status().json()
    names = [e["kind"] for e in history]
    assert (
        names.count("runtime.recovered")
        == names.count("runtime.committed")
        == names.count("runtime.succeeded")
        == 1
    )
    shadow = simulate(
        client, "sessions", sid, result["binding"]["profile"]["revision"], history[-1]
    )
    assert shadow["result"]["remaining"] == before - 2 and stock() == before - 2
    sample = {
        "source": sid,
        "revision": result["binding"]["profile"]["revision"],
        "event": {"sequence": history[-1]["sequence"], "hash": history[-1]["hash"]},
    }
    cases = [
        {**sample, "label": "Receipt", "expected": "verified", "output": {"remaining": before - 2}},
        {
            **sample,
            "label": "No stock",
            "expected": "runtime.stock_insufficient",
            "available": 0,
            "forbidden_tools": ["delivery.quote"],
        },
    ]
    route = "/v1/runtime/experiments"
    trial = (
        client.post(
            route,
            json={"name": "Paired queue drill", "cases": cases},
            headers={"Idempotency-Key": uuid.uuid4().hex},
        )
        .raise_for_status()
        .json()
    )
    scorecard = wait_for(client, route + "/" + trial["id"], "completed", 4, timeout=110)
    assert scorecard["gate"]["passed"] and scorecard["gate"]["improvements"] == 1
    assert scorecard["gate"]["candidate"]["total_units"] == 13
    assert scorecard["gate"]["baseline"]["total_units"] == 15
    comparison = compare_decisions(client, endpoint)
    assert scorecard["report_hash"] and stock() == before - 2
    assert client.get("/v1/audit/verify").raise_for_status().json()["valid"]
    print(
        json.dumps(
            {
                "result": "PASS",
                "agent_session": sid,
                "paired_evaluation": trial["id"],
                "model_comparison": comparison,
                "report_hash": scorecard["report_hash"],
                "stock_before": before,
                "stock_after": stock(),
                "events": names,
            }
        )
    )


def simulate(client: httpx.Client, family: str, source: str, revision: int, event: dict) -> dict:
    scenario = {
        "label": "Isolated recovery drill",
        "revision": revision,
        "fault": "lease_loss",
        "event": {"sequence": event["sequence"], "hash": event["hash"]},
    }
    path = "/v1/simulations"
    branch = (
        client.post(
            f"{path}/{family}/{source}",
            headers={"Idempotency-Key": uuid.uuid4().hex},
            json=scenario,
        )
        .raise_for_status()
        .json()
    )
    result = wait_for(client, path + "/" + branch["id"], "status", "succeeded")
    assert result["recoveries"] == 1 and result["verified"] and result["verdict"] == "approval"
    assert (
        client.get(path, params={"source": source}).raise_for_status().json()[0]["id"]
        == branch["id"]
    )
    print(
        f"PASS · {family} historical branch recovered its lost lease and verified a sandbox receipt"
    )
    return result


def main() -> None:
    project = os.environ.get("COMPOSE_PROJECT_NAME", "")
    if not project.startswith("blackbox-verif") or os.environ.get("BB_MODE") != "demo":
        raise SystemExit("Use an isolated blackbox-verification project with BB_MODE=demo")
    base = f"http://127.0.0.1:{int(os.environ['BB_PORT'])}"
    with httpx.Client(
        base_url=base, timeout=10, trust_env=False, headers={"X-Blackbox-Client": "console"}
    ) as client:
        assert client.get("/auth/config").raise_for_status().json()["demo"]
        for component in ("api", "worker"):
            compose(
                "exec",
                "-T",
                component,
                "python",
                "-",
                component,
                "demo",
                script=Path(__file__).with_name("check_roles.py").read_text(),
            )
        compose("stop", "worker")
        try:
            run = (
                client.post("/v1/demo/start", headers={"Idempotency-Key": uuid.uuid4().hex})
                .raise_for_status()
                .json()
            )
            rid = run["id"]
            path = "/v1/runs/" + rid

            def crash(code: int) -> None:
                compose(
                    "run",
                    "--rm",
                    "--no-deps",
                    "-T",
                    "-e",
                    "DRILL_RUN=" + rid,
                    "--entrypoint",
                    "python",
                    "worker",
                    "-",
                    script=CRASH,
                    expected=code,
                )

            crash(71)
            assert client.get(path).json()["status"] == "running"
            compose("start", "worker")
            waiting = wait_for(client, path, "status", "awaiting_approval", timeout=110)
            compose("stop", "worker")
            endpoint = "/v1/approvals/" + waiting["approval_id"]
            review = client.get(endpoint).raise_for_status().json()
            assert review["evidence"]["simulation"]["after_cents"] == 350000
            client.post(
                endpoint + "/decision",
                json={
                    "decision": "approve",
                    "fingerprint": review["fingerprint"],
                    "comment": "Controlled crash experiment",
                },
            ).raise_for_status()
            crash(72)
            intermediate = client.get(path).raise_for_status().json()
            assert (
                intermediate["step"] == "verify"
                and intermediate["receipt"]["amount_cents"] == 500000
            )
            # Keep the same kind of cursor stream as an operator's console open
            # while restarting between commit and receipt verification.
            cursor = client.get("/v1/overview").raise_for_status().json()["cursor"]
            with client.stream(
                "GET", "/v1/events/stream", params={"after": cursor, "mode": "cursor"}
            ) as stream:
                frames = stream.raise_for_status().iter_lines()
                assert next(frames) == "retry: 2000" and next(frames) == ""
                compose("restart", "api")
                assert list(frames) == [], "Expected a clean end to the idle SSE stream"
            wait_for(client, "/readyz", "status", "ready")
            print("PASS · API restart closed an open console stream after commit")
        finally:
            compose("start", "worker")
        finished = wait_for(client, path, "status", "succeeded")
        assert finished["output"]["verified"]
        events = client.get("/v1/events", params={"run_id": rid}).raise_for_status().json()
        names = [e["kind"] for e in events]
        assert (
            names.count("lease.recovered")
            == names.count("gateway.executed")
            == names.count("run.succeeded")
            == 1
        )
        assert client.get("/v1/audit/verify").raise_for_status().json()["valid"]
        shadow = simulate(
            client,
            "orders",
            rid,
            client.get("/v1/policy").raise_for_status().json()["revision"],
            next(e for e in events if e["kind"] == "order.read"),
        )
        assert shadow["result"]["writes"] == 0 and shadow["result"]["delta_cents"] == -500000
        agent_drill(client)
        print(
            json.dumps(
                {
                    "result": "PASS",
                    "workflow": rid,
                    "events": names,
                    "verified_amount_cents": finished["receipt"]["amount_cents"],
                }
            )
        )


if __name__ == "__main__":
    main()
