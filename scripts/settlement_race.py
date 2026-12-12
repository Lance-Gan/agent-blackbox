"""Race independent operators over HTTP, then reconcile with PostgreSQL outside the API."""

import json
import os
import subprocess
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import httpx
from self_hosted_check import bootstrap, execute
from smoke import wait_for

ORDERS = ("ORD-7829", "ORD-9042", "ORD-6158")
SMALL_CAP = 15_000
REVIEW_CAP = 500_000


def isolated_stack() -> str:
    if (
        os.environ.get("COMPOSE_PROJECT_NAME") != "blackbox-secure-verification"
        or os.getenv("BB_MODE") != "self-hosted"
        or os.getenv("BB_PORT") != "18881"
    ):
        raise SystemExit("Expected the disposable blackbox-secure-verification project on 18881")
    workers = subprocess.check_output(
        ["docker", "compose", "ps", "--status", "running", "-q", "worker"], timeout=15
    ).splitlines()
    if len(workers) != 3:
        raise SystemExit("Start the disposable stack with --scale worker=3")
    for service in ("worker", "api"):
        execute(
            service,
            "python",
            "-c",
            "import os; assert os.getenv('BB_MODE') == 'self-hosted' "
            "and os.getenv('BB_CONNECTOR') == 'ledger' and not os.getenv('BB_INTEGRATION_TENANT')",
        )
    return "http://127.0.0.1:18881"


def identity(client: httpx.Client, index: int, role: str = "operator") -> dict[str, str]:
    token = (
        client.post(
            "/v1/tokens",
            json={
                "role": role,
                "subject": f"desk-{index}",
                "ttl_seconds": 900,
                "agent": "refund-assistant" if role == "operator" else None,
            },
        )
        .raise_for_status()
        .json()["token"]
    )
    return {"Authorization": "Bearer " + token}


def race(client: httpx.Client, agents: list[dict[str, str]], *, duplicate: bool) -> list[str]:
    count = len(agents) if duplicate else 12
    start = Barrier(count, timeout=20)

    def submit(index: int, *, replay: bool = False) -> httpx.Response:
        payload = {
            "intent": {
                "order_id": ORDERS[0 if duplicate else index % len(ORDERS)],
                "amount_cents": 5_000 if duplicate else 2_500,
            },
            "refund_reference": "same-refund" if duplicate else f"distinct-{index}",
        }
        if not replay:
            start.wait()
        return client.post(
            "/v1/runs",
            headers={
                **agents[index % len(agents)],
                "Idempotency-Key": f"submit-{int(duplicate)}-{index}",
            },
            json=payload,
        )

    with ThreadPoolExecutor(max_workers=count) as pool:
        responses = list(pool.map(submit, range(count)))
    counts = Counter(r.status_code for r in responses)
    if not duplicate:
        assert counts == {201: count}, counts
        return [r.json()["id"] for r in responses]

    assert counts == {201: 1, 409: count - 1}, counts
    winner = next(i for i, r in enumerate(responses) if r.status_code == 201)
    original = responses[winner].json()
    assert original["submitter"] == f"desk-{winner}"
    retry = submit(winner, replay=True)
    assert retry.status_code == 200 and retry.json()["id"] == original["id"]
    lookup = {"refund_reference": "same-refund"}
    for index, response in enumerate(responses):
        if index == winner:
            continue
        assert response.json()["code"] == "refund_reference_taken"
        assert original["id"] not in response.text and original["submitter"] not in response.text
        hidden = client.post("/v1/refunds/resolve", headers=agents[index], json=lookup)
        assert hidden.status_code == 404
    found = client.post("/v1/refunds/resolve", json=lookup).raise_for_status().json()
    assert found["id"] == original["id"]
    settled = wait_for(client, "/v1/runs/" + original["id"], "status", "succeeded")
    assert settled["output"]["verified"] and settled["target"] == "ledger"
    print("PASS · 6 principals, 1 accepted refund, 5 conflicts, replay returned the original")
    return [original["id"]]


def reviewed_race(client: httpx.Client) -> list[str]:
    reviewers = [identity(client, i, "reviewer") for i in range(3)]
    ids, proposals = [], []
    for order_id in ORDERS[:2]:
        body = {
            "intent": {"order_id": order_id, "amount_cents": REVIEW_CAP},
            "refund_reference": "review-" + order_id,
        }
        run = (
            client.post("/v1/runs", headers={"Idempotency-Key": order_id}, json=body)
            .raise_for_status()
            .json()
        )
        ids.append(run["id"])
        ready = wait_for(client, "/v1/runs/" + run["id"], "status", "awaiting_approval")
        path = "/v1/approvals/" + ready["approval_id"]
        evidence = client.get(path).raise_for_status().json()
        proposals.append((path, evidence["fingerprint"]))

    # Each order is individually affordable. Hold both approvals until every reviewer is ready.
    calls = [(path, fingerprint, auth) for path, fingerprint in proposals for auth in reviewers]
    start = Barrier(len(calls), timeout=20)

    def approve(call: tuple[str, str, dict[str, str]]) -> httpx.Response:
        path, fingerprint, headers = call
        start.wait()
        return client.post(
            path + "/decision",
            headers=headers,
            json={"decision": "approve", "fingerprint": fingerprint},
        )

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        results = list(pool.map(approve, calls))
    assert Counter(r.status_code for r in results) == {200: 2, 409: 4}
    assert {r.json()["id"] for r in results if r.status_code == 200} == set(ids)
    assert all(r.json()["code"] == "already_decided" for r in results if r.status_code == 409)
    for run_id in ids:
        events = client.get("/v1/events", params={"run_id": run_id}).raise_for_status().json()
        assert sum(item["kind"] == "approval.approved" for item in events) == 1
    print(
        "PASS · 2 large refunds reviewed concurrently by 3 reviewers, 2 decisions, 4 duplicate decisions refused"
    )
    return ids


def reconcile(client: httpx.Client, tenant: str, ids: list[str], *, cap: int, paid: int) -> None:
    assert len(set(ids)) == len(ids)
    deadline = time.monotonic() + 60
    while True:
        runs = client.get("/v1/runs").raise_for_status().json()
        counts = Counter(r["status"] for r in runs)
        if not set(counts).intersection({"queued", "running", "retrying"}):
            break
        assert time.monotonic() < deadline, counts
        time.sleep(0.15)
    assert {r["id"] for r in runs} == set(ids)
    assert len({r["refund_reference_hash"] for r in runs if r["refund_reference_hash"]}) == len(ids)
    assert counts == {"succeeded": paid, "blocked": len(ids) - paid}, counts
    successes = {}
    for run in runs:
        assert run["target"] == "ledger" and not run["sandbox"]
        if run["status"] == "blocked":
            assert run["error"] == "budget.workspace"
        else:
            assert run["output"]["verified"]
            successes[run["id"]] = [run["intent"]["order_id"], run["intent"]["amount_cents"]]
    budget = client.get("/v1/refund-budget").raise_for_status().json()
    assert budget["workspace"] == {
        "limit_cents": cap,
        "confirmed_cents": cap,
        "reserved_cents": 0,
        "remaining_cents": 0,
    }
    # An independent connection checks individual bills, order balances and versions.
    sql = b"""
    WITH paid AS (
      SELECT run_id, order_id, version, amount_cents FROM ledger_entries WHERE tenant=:'tenant'
    )
    SELECT json_build_object(
      'entries', (SELECT json_object_agg(run_id, json_build_array(order_id, amount_cents)) FROM paid),
      'total', (SELECT sum(amount_cents) FROM paid),
      'mismatches', (
        SELECT count(*) FROM orders o WHERE o.tenant=:'tenant' AND (
          refunded_cents <> coalesce((SELECT sum(amount_cents) FROM paid WHERE order_id=o.id),0)
          OR version <> 1 + (SELECT count(*) FROM paid WHERE order_id=o.id)
          OR version <> coalesce((SELECT max(version) FROM paid WHERE order_id=o.id),1)
        )
      )
    );
    """
    data = execute(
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
        input_data=sql,
    )
    assert json.loads(data) == {"entries": successes, "total": cap, "mismatches": 0}
    chain = client.get("/v1/audit/verify").raise_for_status().json()
    assert chain["valid"]
    print(
        f"PASS · workers=3 references={len(ids)} verified_entries={paid} budget_blocks={len(ids) - paid} "
        f"settled_cents={cap} reserved_cents=0 order_versions_and_audit=verified"
    )


def workspace(client: httpx.Client, cap: int) -> str:
    tenant = "race-" + uuid.uuid4().hex[:12]
    client.headers.update(bootstrap(tenant))
    draft = client.get("/v1/policy").raise_for_status().json()
    draft["policy"].update(require_refund_reference=True, refund_budget={"workspace_cents": cap})
    client.put("/v1/policy", json=draft).raise_for_status()
    return tenant


def main() -> None:
    base = isolated_stack()
    with httpx.Client(base_url=base, trust_env=False, timeout=30) as client:
        assert not client.get("/auth/config").raise_for_status().json()["demo"]
        tenant = workspace(client, SMALL_CAP)
        agents = [identity(client, i) for i in range(6)]
        ids = race(client, agents, duplicate=True)
        ids.extend(race(client, agents, duplicate=False))
        assert len(ids) == 13
        reconcile(client, tenant, ids, cap=SMALL_CAP, paid=5)

        tenant = workspace(client, REVIEW_CAP)
        reconcile(client, tenant, reviewed_race(client), cap=REVIEW_CAP, paid=1)


if __name__ == "__main__":
    main()
