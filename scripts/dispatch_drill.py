"""Prove fail-closed recovery around the external payment boundary on loopback only."""

import json
import os
import signal
import socket
import sqlite3
import tempfile
import threading
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

import httpx
from connector_drill import ROOT, identities, process
from merchant_fixture import serve
from smoke import wait_for

# The local SDK import path is installed by connector_drill.
from blackbox_sdk import Blackbox, BlackboxError  # isort: skip

# A test-only process entrypoint, outside the application image. Only intercept
# the call following the durable dispatch decision. There is no HTTP fault switch.
BEFORE_SEND = """
import os
from unittest.mock import patch
from blackbox.__main__ import main
from blackbox.worker import Worker

def stop(self, run):
    assert run.dispatched_at and run.step == 'verify'
    os._exit(73)

with patch.object(Worker, '_dispatch', stop):
    main()
"""


def counts(merchant) -> tuple[int, int]:
    with closing(sqlite3.connect(merchant.database)) as db:
        return (
            db.execute("SELECT count(*) FROM payments").fetchone()[0],
            db.execute("SELECT sum(refunded) FROM orders").fetchone()[0],
        )


def marker(folder, rid):
    with closing(sqlite3.connect(folder / "runtime.db")) as db:
        return db.execute(
            "SELECT step,dispatched_at IS NOT NULL, receipt FROM runs WHERE id=?", (rid,)
        ).fetchone()


@contextmanager
def api(folder, env, port):
    with (
        process(folder, env, "api", "--port", str(port)),
        httpx.Client(base_url=env["BB_PUBLIC_URL"], trust_env=False) as client,
    ):
        wait_for(client, "/readyz", "status", "ready", timeout=15)
        yield


def exercise(adapter: str, phase: str) -> None:
    with ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="blackbox-dispatch-")))
        merchant, endpoint = stack.enter_context(serve(folder))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        database = "sqlite:///" + str(folder / "runtime.db")
        agent_key, review_key = identities(database)
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("BB_")},
            "PYTHONPATH": str(ROOT / "src"),
            "BB_ENV_FILE": "",
            "BB_DATABASE_URL": database,
            "BB_MODE": "self-hosted",
            "BB_PUBLIC_URL": origin,
            "BB_TICK_MS": "30",
            "BB_LEASE_MS": "1800",
            "BB_BACKOFF_MS": "60",
            "BB_INTEGRATION_TENANT": "merchant",
            "BB_CONNECTOR": adapter,
            "BB_CONNECTOR_URL": endpoint + ("/mcp" if adapter == "mcp" else ""),
            "BB_CONNECTOR_TOKEN": merchant.api_key,
            "BB_OUTBOUND_CA_FILE": str(folder / "ca.pem"),
        }
        robot = Blackbox(origin, token=agent_key)
        reviewer = Blackbox(origin, token=review_key)
        # Hold the merchant response *after* its own database commits. The
        # subprocess cannot observe success or transport failure until released.
        committed, release, visible = threading.Event(), threading.Event(), threading.Event()
        if phase != "late_receipt":
            visible.set()
        original = merchant.tool

        def controlled(name, args):
            result = original(name, args)
            if name == "payments.refund":
                committed.set()
                if not release.wait(15):
                    raise RuntimeError("Timed out at merchant commit barrier")
            if name == "refunds.receipt" and not visible.is_set():
                return {}
            return result

        merchant.tool = controlled

        def submit():
            return robot.refund(
                "ORD-TEST",
                500_000,
                key="dispatch-crash",
                reason="Returned goods, refund",
                refund_reference="case-recovery",
            )

        before = phase in ("before_send", "closed_by_merchant")
        command = ("-c", BEFORE_SEND) if before else ("-m", "blackbox")
        with api(folder, env, port), process(folder, env, "worker", entrypoint=command) as worker:
            rid = submit()["id"]
            waiting = robot.wait(rid, interval=0.05, timeout=15)
            assert waiting["status"] == "awaiting_approval"
            evidence = reviewer.evidence(waiting["approval_id"])
            reviewer.decide(evidence["id"], "approve", fingerprint=evidence["fingerprint"])
            try:
                if before:
                    assert worker.wait(timeout=15) == 73
                    assert not committed.is_set()
                else:
                    assert committed.wait(12) and counts(merchant) == (1, 500_000)
                    worker.kill()
                    assert worker.wait(timeout=10) == -signal.SIGKILL
            finally:
                release.set()
            step, marked, receipt = marker(folder, rid)
            assert step == "verify" and marked == 1 and receipt in (None, "null")
            assert merchant.calls["payments.refund"] == int(not before)

        # Both original processes are gone. Two replacement workers compete
        # for the expired lease; both must resume at receipt lookup only.
        with api(folder, env, port), process(folder, env, "worker"), process(folder, env, "worker"):
            assert submit()["id"] == rid
            assert robot.resolve_refund("case-recovery")["id"] == rid
            try:
                robot.refund(
                    "ORD-TEST",
                    500_000,
                    key="different-request-key",
                    refund_reference="case-recovery",
                )
            except BlackboxError as error:
                assert error.status == 409 and error.code == "refund_reference_taken"
            else:
                raise AssertionError(
                    "A different request key must not release the business reference"
                )
            result = robot.wait(rid, interval=0.05, timeout=18)
            if phase != "after_commit":
                assert result["status"] == "needs_reconciliation" and not result["receipt"]
                assert merchant.calls["refunds.receipt"] == 3
                for action, status in ((robot.cancel, 409), (robot.reconcile, 403)):
                    try:
                        action(rid)
                    except BlackboxError as error:
                        assert error.status == status
                    else:
                        raise AssertionError("Uncertain writes must remain gated")
                if phase == "closed_by_merchant":
                    proof = merchant.close_unsettled(
                        rid, order_id="ORD-TEST", amount_cents=500_000, expected_version=1
                    )
                visible.set()
                reviewer.reconcile(rid)
                result = robot.wait(rid, interval=0.05, timeout=15)
            if phase == "closed_by_merchant":
                assert result["status"] == "failed" and result["error"] == "refund.declined"
                assert (
                    result["output"] == {"decline": proof, "settled": False}
                    and result["receipt"] is None
                )
                assert counts(merchant) == (0, 0) and merchant.calls["refunds.receipt"] == 4
                assert submit()["id"] == rid and submit()["status"] == "failed"
            elif before:
                assert result["status"] == "needs_reconciliation" and not result["receipt"]
                assert counts(merchant) == (0, 0) and merchant.calls["refunds.receipt"] == 6
            else:
                assert result["status"] == "succeeded" and result["output"]["verified"]
                assert result["receipt"]["operation_id"] == rid and counts(merchant) == (1, 500_000)
                assert merchant.calls["refunds.receipt"] == (4 if phase == "late_receipt" else 2)
            assert merchant.calls["payments.refund"] == int(not before)
            events = [item["kind"] for item in robot.history(rid)]
            assert events.count("gateway.dispatched") == events.count("lease.recovered") == 1
            assert events.count("run.succeeded") == int(not before)
            assert events.count("run.failed") == int(phase == "closed_by_merchant")
            assert events.count("reconciliation.requested") == int(phase != "after_commit")
            assert reviewer.verify_audit()["valid"]
            print(
                json.dumps(
                    {
                        "result": "PASS",
                        "adapter": adapter,
                        "crash": phase,
                        "status": result["status"],
                        "write_requests": merchant.calls["payments.refund"],
                        "receipt_reads": merchant.calls["refunds.receipt"],
                        "merchant_cents": counts(merchant)[1],
                        "replacement_workers": 2,
                        "reference_reuse_blocked": True,
                    }
                ),
                flush=True,
            )


if __name__ == "__main__":
    for transport in ("http", "mcp"):
        for point in ("before_send", "after_commit", "late_receipt", "closed_by_merchant"):
            exercise(transport, point)
