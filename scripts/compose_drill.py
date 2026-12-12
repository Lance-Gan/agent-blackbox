"""Crash experiments for the disposable verification Compose project, never the normal stack."""

import json
import os
import subprocess
import uuid

import httpx
from smoke import wait_for


def compose(*args: str, script: str | None = None, expected: int = 0) -> None:
    process = subprocess.run(["docker", "compose", *args], input=script, text=True, timeout=90)
    if process.returncode != expected:
        raise RuntimeError(f"Unexpected exit {process.returncode}, expected {expected}")


PERMISSIONS = """
import os
from pathlib import Path
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError
from blackbox.config import Settings
from blackbox.db import Database

db=Database(Settings().database_url)
assert os.getuid()==10001
assert not Path('/run/blackbox/owner/password').exists()
with db.transaction() as session:
    assert session.scalar(text("SELECT current_user"))=="blackbox_app"
for stmt in ("UPDATE events SET actor=actor WHERE false","DELETE FROM events WHERE false",
             "UPDATE ledger_entries SET version=version WHERE false","DELETE FROM ledger_entries WHERE false"):
    try:
        with db.transaction(write=True) as session:
            session.execute(text(stmt))
    except ProgrammingError as exc:
        assert exc.orig.sqlstate=="42501"
    else:
        raise AssertionError("Unexpected table privilege: "+stmt)
print("PASS · unprivileged process and append-only event and ledger privileges")
"""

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


def main() -> None:
    project = os.environ.get("COMPOSE_PROJECT_NAME", "")
    if not project.startswith("blackbox-verif") or os.environ.get("BB_MODE") != "demo":
        raise SystemExit("Use an isolated blackbox-verification project with BB_MODE=demo")
    base = f"http://127.0.0.1:{int(os.environ['BB_PORT'])}"
    with httpx.Client(
        base_url=base, timeout=10, trust_env=False, headers={"X-Blackbox-Client": "console"}
    ) as client:
        assert client.get("/auth/config").raise_for_status().json()["demo"]
        compose("exec", "-T", "api", "python", "-", script=PERMISSIONS)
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
            compose("restart", "api")
            wait_for(client, "/readyz", "status", "ready")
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
