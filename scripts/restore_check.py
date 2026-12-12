"""Restore a disposable self-hosted fixture into a new PostgreSQL cluster with fresh secrets."""

import json
import os
import socket
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import httpx
from smoke import wait_for

ROOT = Path(__file__).resolve().parents[1]


def fresh_cluster(
    archive: bytes,
    tenant: str,
    admin: httpx.Client,
    reviewer: dict[str, str],
    revoked: dict[str, str],
    other: dict[str, str],
    completed: dict,
    pending: dict,
    submission: dict,
    chain: dict,
    suite: dict,
) -> None:
    if not (
        os.environ.get("COMPOSE_PROJECT_NAME", "").startswith("blackbox-secure-verif")
        and os.environ.get("BB_MODE") == "self-hosted"
        and archive.startswith(b"PGDMP")
    ):
        raise RuntimeError("Restore drills require an isolated self-hosted test source")

    started = time.monotonic()
    project = "blackbox-restore-" + uuid.uuid4().hex
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    # Never inherit operator .env, custom Compose files or integration secrets.
    env = {
        **{k: v for k, v in os.environ.items() if not k.startswith(("BB_", "COMPOSE_"))},
        "BB_MODE": "self-hosted",
        "BB_PUBLIC_URL": f"http://127.0.0.1:{port}",
        "BB_PORT": str(port),
        "BB_TICK_MS": "70",
        "BB_STEP_DELAY_MS": "0",
    }
    with tempfile.TemporaryDirectory() as folder:
        env_file = Path(folder) / "empty.env"
        env_file.touch()

        def compose(*args: str, data: bytes | None = None) -> bytes:
            return subprocess.check_output(
                [
                    "docker",
                    "compose",
                    "--env-file",
                    str(env_file),
                    "--project-name",
                    project,
                    "--file",
                    str(ROOT / "compose.yaml"),
                    *args,
                ],
                env=env,
                input=data,
                timeout=140,
            )

        def ledger() -> list:
            query = (
                "SELECT json_build_array((SELECT count(*) FROM events WHERE tenant=:'tenant'), "
                "(SELECT hash FROM audit_heads WHERE tenant=:'tenant'), "
                "(SELECT count(*) FROM ledger_entries WHERE tenant=:'tenant'), "
                "(SELECT sum(amount_cents) FROM ledger_entries WHERE tenant=:'tenant'));"
            )
            return json.loads(
                compose(
                    "exec",
                    "-T",
                    "database",
                    "psql",
                    "-XAt",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-v",
                    "tenant=" + tenant,
                    "-U",
                    "blackbox_owner",
                    "-d",
                    "blackbox",
                    data=query.encode(),
                )
            )

        try:
            compose("up", "-d", "--wait", "--wait-timeout", "100", "database")
            compose("run", "--rm", "--no-deps", "migrate", "restore-roles")
            compose(
                "exec",
                "-T",
                "database",
                "pg_restore",
                "--exit-on-error",
                "--no-owner",
                "--no-acl",
                "--single-transaction",
                "-U",
                "blackbox_owner",
                "-d",
                "blackbox",
                data=archive,
            )
            # Verify a checkpoint captured outside the archive before workers may run.
            assert ledger() == [chain["checked"], chain["hash"], 1, 500_000]
            compose("up", "-d", "--wait", "--wait-timeout", "100")
            for service in ("api", "worker"):
                compose(
                    "exec",
                    "-T",
                    service,
                    "python",
                    "-",
                    service,
                    tenant,
                    data=Path(__file__).with_name("check_roles.py").read_bytes(),
                )
            with httpx.Client(
                base_url=env["BB_PUBLIC_URL"],
                trust_env=False,
                timeout=15,
                headers={"Authorization": admin.headers["Authorization"]},
            ) as restored:

                def get(path: str) -> dict:
                    return restored.get(path).raise_for_status().json()

                assert get("/auth/config") == {"demo": False, "sso": False}
                assert get("/v1/audit/verify") == chain
                assert get("/v1/me")["subject"] == "ops-rotation"
                path = "/v1/suites/" + suite["ref"]["id"]
                assert get(path)["ref"]["revision"] == 2
                assert get(path + "?revision=1") == suite
                assert restored.get(path, headers=other).status_code == 404
                test = (
                    restored.post(
                        "/v1/evaluations",
                        headers={"Idempotency-Key": "restored-evaluation"},
                        json={"suite_ref": suite["ref"]},
                    )
                    .raise_for_status()
                    .json()
                )
                report = wait_for(restored, "/v1/evaluations/" + test["id"], "status", "completed")
                assert (
                    report["dataset"]["suite_ref"] == suite["ref"]
                    and report["dataset"]["cases"] == suite["cases"]
                )
                assert report["summary"]["candidate"]["passed"] == 1
                print("PASS · independent cluster ran v1 while v2 remained current")
                assert restored.get("/v1/me", headers=revoked).status_code == 401
                path = "/v1/runs/" + completed["id"]
                assert restored.get(path, headers=other).status_code == 404
                assert get(path)["output"] == completed["output"]
                reference = {"refund_reference": "return-case-a"}
                resolved = (
                    restored.post("/v1/refunds/resolve", json=reference).raise_for_status().json()
                )
                assert (
                    resolved["id"] == completed["id"]
                    and resolved["receipt"] == completed["receipt"]
                )
                assert (
                    restored.post("/v1/refunds/resolve", headers=other, json=reference).status_code
                    == 404
                )
                handover = restored.post(
                    "/v1/runs",
                    headers={"Idempotency-Key": "handover-after-restore"},
                    json={**reference, "intent": completed["intent"]},
                )
                assert (
                    handover.status_code == 409
                    and handover.json()["code"] == "refund_reference_taken"
                )
                print(
                    "PASS · cross-submitter refund reference resolved and duplicate blocked after restore"
                )
                waiting = "/v1/runs/" + pending["id"]
                assert get(waiting)["status"] == "awaiting_approval"
                assert get("/v1/refund-budget")["workspace"]["remaining_cents"] == 200_000
                retry = restored.post("/v1/runs", **submission).raise_for_status()
                assert retry.status_code == 200 and retry.json()["id"] == pending["id"]
                route = "/v1/approvals/" + pending["approval_id"]
                evidence = get(route)
                assert evidence["fingerprint"] == pending["decision"]["fingerprint"]
                approval = {
                    "headers": reviewer,
                    "json": {"decision": "approve", "fingerprint": evidence["fingerprint"]},
                }
                restored.post(route + "/decision", **approval).raise_for_status()
                assert restored.post(route + "/decision", **approval).status_code == 409
                done = wait_for(restored, waiting, "status", "succeeded")
                assert done["output"]["verified"] and done["receipt"]["amount_cents"] == 200_000
                assert get("/v1/refund-budget")["workspace"]["remaining_cents"] == 0
                over = (
                    restored.post(
                        "/v1/runs",
                        headers={"Idempotency-Key": "restore-over-budget"},
                        json={
                            "refund_reference": "return-case-c",
                            "intent": {"order_id": "ORD-9042", "amount_cents": 1},
                        },
                    )
                    .raise_for_status()
                    .json()
                )
                blocked = wait_for(restored, "/v1/runs/" + over["id"], "status", "blocked")
                assert blocked["error"] == "budget.workspace" and blocked["snapshot"] is None
                after = get("/v1/audit/verify")
                assert after["valid"] and after["checked"] > chain["checked"]
                assert ledger() == [after["checked"], after["hash"], 2, 700_000]
                # Distinct database, new role passwords, no shared replicas or side effects.
                assert admin.get(waiting).raise_for_status().json()["status"] == "awaiting_approval"
                assert admin.get("/v1/audit/verify").raise_for_status().json() == chain
                assert (
                    admin.get("/v1/refund-budget")
                    .raise_for_status()
                    .json()["workspace"]["remaining_cents"]
                    == 200_000
                )
                print(
                    "PASS · restored exposure preserved, cap reached, extra cent blocked and source unchanged"
                )
            print(
                "PASS · fresh PostgreSQL cluster, new secrets, RLS, token revocation, "
                "checkpoint, idempotent resubmission, pending review resumed, 2 ledger entries, "
                f"700000 cents in {time.monotonic() - started:.2f}s"
            )
        finally:
            # The project name is always generated here. Never tear down the source project.
            compose("down", "--volumes", "--timeout", "12")
