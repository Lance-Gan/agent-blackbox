"""Exercise machine principals and a pg_dump restore inside a disposable self-hosted stack."""

import argparse
import json
import os
import subprocess
import uuid
from pathlib import Path

import httpx
from restore_check import fresh_cluster
from smoke import wait_for


def execute(service: str, *args: str, input_data: bytes | None = None) -> bytes:
    return subprocess.check_output(
        ["docker", "compose", "exec", "-T", service, *args], input=input_data, timeout=90
    )


def bootstrap(tenant: str) -> dict[str, str]:
    value = (
        execute(
            "api",
            "python",
            "-m",
            "blackbox",
            "bootstrap",
            tenant,
            "--name",
            "Verification",
            "--example-orders",
        )
        .decode()
        .strip()
    )
    assert value.startswith("bb_")
    return {"Authorization": "Bearer " + value}


def save_regression(admin: httpx.Client, source: dict, other: dict) -> dict:
    case = (
        admin.post(
            "/v1/evaluation-suite/from-run",
            json={
                "run_id": source["id"],
                "title": "Escalation above threshold",
                "reason": "Customer requests refund",
                "expected": "approval",
            },
        )
        .raise_for_status()
        .json()
    )
    assert case["intent"]["order_id"] != source["intent"]["order_id"]
    assert source["id"] not in json.dumps(case)
    saved = (
        admin.post(
            "/v1/suites",
            headers={"Idempotency-Key": "incident-1"},
            json={"name": "Return ticket regressions", "cases": [case]},
        )
        .raise_for_status()
        .json()
    )
    path = "/v1/suites/" + saved["ref"]["id"]
    assert admin.get(path, headers=other).status_code == 404
    revised = (
        admin.post(
            path + "/revisions",
            headers={"Idempotency-Key": "revision-2"},
            json={"parent": 1, "cases": [{**case, "title": "Reviewed threshold"}]},
        )
        .raise_for_status()
        .json()
    )
    assert revised["ref"]["revision"] == 2
    assert admin.get(path + "?revision=1").raise_for_status().json() == saved
    print("PASS · stored two immutable case revisions and retrieved v1 after editing")
    return saved


def restore(tenant: str, count: int, digest: str) -> bytes:
    archive = execute(
        "database",
        "pg_dump",
        "-U",
        "blackbox_owner",
        "-d",
        "blackbox",
        "--no-owner",
        "--no-acl",
        "-Fc",
    )
    assert archive.startswith(b"PGDMP")
    target = "verification_restore_" + uuid.uuid4().hex
    execute("database", "createdb", "-U", "blackbox_owner", target)
    try:
        execute(
            "database",
            "pg_restore",
            "--exit-on-error",
            "--no-owner",
            "--no-acl",
            "-U",
            "blackbox_owner",
            "-d",
            target,
            input_data=archive,
        )
        query = (
            "SELECT json_build_array((SELECT count(*) FROM events WHERE tenant=:'tenant'), "
            "(SELECT hash FROM audit_heads WHERE tenant=:'tenant'), "
            "(SELECT sum(amount_cents) FROM ledger_entries WHERE tenant=:'tenant'));"
        )
        result = execute(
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
            target,
            input_data=query.encode(),
        )
        assert json.loads(result) == [count, digest, 500_000]
        print("PASS · restored isolated database, matching event count, audit head and ledger sum")
    finally:
        execute("database", "dropdb", "-U", "blackbox_owner", target)

    return archive


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--fresh-cluster",
        action="store_true",
        help="Also restore into a new disposable Compose project",
    )
    args = parser.parse_args()
    if not (
        os.environ.get("COMPOSE_PROJECT_NAME", "").startswith("blackbox-secure-verif")
        and os.environ.get("BB_MODE") == "self-hosted"
    ):
        raise SystemExit("Run only against an isolated blackbox-secure-verification stack")
    base = f"http://127.0.0.1:{int(os.environ['BB_PORT'])}"
    tenant = "alpha-" + uuid.uuid4().hex[:10]
    with httpx.Client(base_url=base, trust_env=False, timeout=20) as admin:
        assert not admin.get("/auth/config").json()["demo"]
        assert admin.get("/v1/me").status_code == 401
        if metrics_token := os.getenv("BB_METRICS_TOKEN"):
            assert admin.get("/metrics").status_code == 401
            metrics = (
                admin.get("/metrics", headers={"Authorization": "Bearer " + metrics_token})
                .raise_for_status()
                .text
            )
            assert metrics_token not in metrics and "blackbox_due_runs " in metrics
            assert 'blackbox_runs{status="needs_reconciliation"}' in metrics
            assert 'blackbox_webhooks{state="dead"}' in metrics
            assert 'blackbox_sessions{status="awaiting_input"}' in metrics
            assert 'blackbox_sessions{status="needs_reconciliation"}' in metrics
            assert 'blackbox_sandbox_sessions{status="running"}' in metrics
            assert "blackbox_session_queue_lag_seconds " in metrics
            print("PASS · protected aggregate order, session and sandbox metrics via API role")
        original = bootstrap(tenant)
        admin.headers.update(original)
        previous = admin.get("/v1/tokens").raise_for_status().json()
        assert len(previous) == 1 and previous[0]["role"] == "admin"
        successor = (
            execute(
                "api",
                "python",
                "-m",
                "blackbox",
                "issue-admin",
                tenant,
                "--subject",
                "ops-rotation",
                "--ttl-days",
                "7",
            )
            .decode()
            .strip()
        )
        assert successor.startswith("bb_")
        admin.headers.update({"Authorization": "Bearer " + successor})
        assert admin.get("/v1/me").raise_for_status().json()["subject"] == "ops-rotation"
        assert admin.get("/v1/me", headers=original).status_code == 200
        admin.delete("/v1/tokens/" + previous[0]["id"]).raise_for_status()
        assert admin.get("/v1/me", headers=original).status_code == 401
        print("PASS · administrator credential rotation, overlap and old-token revocation")
        second = bootstrap("beta-" + uuid.uuid4().hex[:10])
        assert (
            admin.post("/v1/demo/start", headers={"Idempotency-Key": "sample"}).status_code == 404
        )

        def issue(role: str, agent: str | None = None) -> tuple[dict[str, str], str]:
            result = (
                admin.post(
                    "/v1/tokens",
                    json={
                        "subject": "service-" + role,
                        "role": role,
                        "agent": agent,
                        "ttl_seconds": 900,
                    },
                )
                .raise_for_status()
                .json()
            )
            return {"Authorization": "Bearer " + result["token"]}, result["id"]

        policy = admin.get("/v1/policy").raise_for_status().json()
        policy["policy"]["require_refund_reference"] = True
        policy["policy"]["refund_budget"] = {
            "workspace_cents": 700_000,
            "agent_cents": {"refund-assistant": 750_000},
        }
        check = admin.post("/v1/policy/preview", json=policy).raise_for_status().json()
        assert check["changes"] and check["examined"] == 0
        admin.put(
            "/v1/policy", json={**policy, "expected_hash": check["proposed_hash"]}
        ).raise_for_status()
        robot, key = issue("operator", "refund-assistant")
        reviewer, _ = issue("reviewer")
        with httpx.Client(base_url=base, headers=robot, trust_env=False, timeout=20) as worker:
            body = {
                "refund_reference": "return-case-a",
                "intent": {"order_id": "ORD-7829", "amount_cents": 500000},
            }
            headers = {"Idempotency-Key": "self-hosted-refund"}
            missing = worker.post("/v1/runs", headers=headers, json={"intent": body["intent"]})
            assert (
                missing.status_code == 422 and missing.json()["code"] == "refund_reference_required"
            )
            response = worker.post("/v1/runs", headers=headers, json=body).raise_for_status().json()
            competing = admin.post(
                "/v1/runs", headers={"Idempotency-Key": "case-handover"}, json=body
            )
            assert (
                competing.status_code == 409
                and competing.json()["code"] == "refund_reference_taken"
            )
            reference = {"refund_reference": body["refund_reference"]}
            assert (
                worker.post("/v1/refunds/resolve", json=reference).raise_for_status().json()["id"]
                == response["id"]
            )
            assert (
                admin.post("/v1/refunds/resolve", headers=second, json=reference).status_code == 404
            )
            path = "/v1/runs/" + response["id"]
            assert admin.get(path, headers=second).status_code == 404
            assert (
                admin.post("/v1/runs", headers={**reviewer, **headers}, json=body).status_code
                == 403
            )
            assert worker.get("/v1/overview").status_code == 403
            waiting = wait_for(worker, path, "status", "awaiting_approval")
            route = "/v1/approvals/" + waiting["approval_id"]
            assert worker.get(route).status_code == 403
            assert admin.get(route, headers=second).status_code == 404
            evidence = admin.get(route, headers=reviewer).raise_for_status().json()
            assert evidence["evidence"]["simulation"]["after_cents"] == 350000
            admin.post(
                route + "/decision",
                headers=reviewer,
                json={"decision": "approve", "fingerprint": evidence["fingerprint"]},
            ).raise_for_status()
            done = wait_for(worker, path, "status", "succeeded")
            assert done["output"]["verified"]
            proposed = admin.get("/v1/policy").raise_for_status().json()
            proposed["policy"]["auto_limit_cents"] = 500_000
            assert worker.post("/v1/policy/preview", json=proposed).status_code == 403
            compared = admin.post("/v1/policy/preview", json=proposed).raise_for_status().json()
            assert compared["newly_automatic"] == 1 and compared["rows"][0]["run_id"] == done["id"]
            elsewhere = admin.get("/v1/policy", headers=second).raise_for_status().json()
            isolated = (
                admin.post("/v1/policy/preview", headers=second, json=elsewhere)
                .raise_for_status()
                .json()
            )
            assert isolated["examined"] == 0 and not isolated["rows"]
            assert (
                admin.get("/v1/policy").raise_for_status().json()["revision"]
                == proposed["revision"]
            )
            print(
                "PASS · reviewed policy digest, read-only impact, machine denied, no cross-workspace samples"
            )
            assert worker.get("/v1/refund-budget").status_code == 403
            spend = admin.get("/v1/refund-budget").raise_for_status().json()
            assert spend["workspace"] == {
                "confirmed_cents": 500_000,
                "reserved_cents": 0,
                "limit_cents": 700_000,
                "remaining_cents": 200_000,
            }
            assert spend["agents"]["refund-assistant"]["remaining_cents"] == 250_000
            assert (
                admin.get("/v1/refund-budget", headers=second)
                .raise_for_status()
                .json()["workspace"]["confirmed_cents"]
                == 0
            )
            trace = (
                worker.get("/v1/events", params={"run_id": done["id"]}).raise_for_status().json()
            )
            assert all(item["projection"] == "agent" for item in trace)
            assert all(
                {"rules", "budget", "comment", "reviewer_binding", "release"}.isdisjoint(
                    item["data"]
                )
                for item in trace
            )
            assert all(item["actor"] in ("runtime", "service-operator", "user") for item in trace)
            with worker.stream("GET", "/v1/events/stream") as stream:
                stream.raise_for_status()
                lines = stream.iter_lines()
                for expected in trace:
                    actual = next(
                        json.loads(line[6:]) for line in lines if line.startswith("data: ")
                    )
                    assert actual == expected
            print("PASS · scoped SSE and REST omit other principals, workspace policy and spending")
            assert worker.get("/v1/suites").status_code == 403
            suite = save_regression(admin, done, second)
            admin.delete("/v1/tokens/" + key).raise_for_status()
            assert worker.get(path).status_code == 401
        chain = admin.get("/v1/audit/verify").raise_for_status().json()
        assert chain["valid"]
        print(
            "PASS · self-hosted auth, workspace isolation, bound agent, independent review, revocation"
        )
        for component in ("api", "worker"):
            result = execute(
                component,
                "python",
                "-",
                component,
                tenant,
                input_data=Path(__file__).with_name("check_roles.py").read_bytes(),
            )
            print(result.decode().strip())
        if not args.fresh_cluster:
            restore(tenant, chain["checked"], chain["hash"])
            return
        # A second task waiting for independent review must survive a complete cluster loss.
        submission = {
            "headers": {"Idempotency-Key": "pending-when-backed-up"},
            "json": {
                "refund_reference": "return-case-b",
                "intent": {"order_id": "ORD-7829", "amount_cents": 200_000},
            },
        }
        queued = admin.post("/v1/runs", **submission).raise_for_status().json()
        pending_path = "/v1/runs/" + queued["id"]
        try:
            pending = wait_for(admin, pending_path, "status", "awaiting_approval")
            checkpoint = admin.get("/v1/audit/verify").raise_for_status().json()
            assert checkpoint["valid"]
            archive = restore(tenant, checkpoint["checked"], checkpoint["hash"])
            fresh_cluster(
                archive,
                tenant,
                admin,
                reviewer,
                robot,
                second,
                done,
                pending,
                submission,
                checkpoint,
                suite,
            )
        finally:
            admin.post(pending_path + "/cancel").raise_for_status()


if __name__ == "__main__":
    main()
