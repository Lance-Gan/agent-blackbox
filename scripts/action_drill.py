"""Isolated HTTPS record changes and durable read-only recovery after worker loss."""

import json
import os
import signal
import socket
import tempfile
from contextlib import ExitStack
from pathlib import Path

from connector_drill import ROOT, Blackbox, Role, identities, process
from dispatch_drill import api
from merchant_fixture import tls
from ticket_fixture import EXAMPLE, tickets


def submit(robot, reviewer, ticket, *, before_approval=None):
    body = {
        **EXAMPLE["request"],
        "inputs": {"ticket": ticket, "queue": "billing"},
        "objective": f"Route {ticket} to billing",
    }
    plan = robot.preview_session(body)
    assert plan["external_writes"] == ["tickets.assign"] and plan["requires_approval"]
    session = robot.start_session(body, key=ticket, preview_hash=plan["fingerprint"])
    item = robot.wait_session(session["id"], interval=0.06, timeout=15)
    assert item["status"] == "awaiting_approval", item["error"]
    args = item["pending"]["arguments"]
    assert args == {"resource_id": ticket, "expected_version": 3, "queue": "billing"}
    if before_approval:
        before_approval()
    reviewer.review_session(item["id"], "approve", fingerprint=item["review"]["fingerprint"])
    return item["id"]


def exercise():
    with ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="blackbox-cas-")))
        service = stack.enter_context(tickets(folder, "merchant", tls(folder)))
        db_url = "sqlite:///" + str(folder / "runtime.db")
        owner, caller, approver = identities(
            db_url, roles=(Role.ADMIN, Role.OPERATOR, Role.REVIEWER), operator_agent="case-router"
        )
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
        address = f"http://127.0.0.1:{port}"
        admin, robot, reviewer = [Blackbox(address, token=key) for key in (owner, caller, approver)]
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("BB_")},
            "PYTHONPATH": str(ROOT / "src"),
            "BB_ENV_FILE": "",
            "BB_MODE": "self-hosted",
            "BB_PUBLIC_URL": address,
            "BB_DATABASE_URL": db_url,
            "BB_INTEGRATION_TENANT": "merchant",
            "BB_TICK_MS": "35",
            "BB_BACKOFF_MS": "40",
            "BB_LEASE_MS": "2000",
            "BB_OUTBOUND_CA_FILE": str(folder / "ca.pem"),
            **{
                "BB_" + name.upper(): json.dumps(value) if isinstance(value, list) else value
                for name, value in service.settings().items()
            },
        }
        public = {
            **env,
            "BB_RUNTIME_TOOLS_KEY": "disabled-read",
            "BB_RUNTIME_ACTIONS_KEY": "disabled-write",
        }
        with api(folder, public, port), process(folder, env, "worker") as worker:
            catalog = admin.runtime_catalog()["tools"]
            action = next(t for t in catalog if t["manifest"]["name"] == "tickets.assign")
            profile = admin.set_runtime_grant(
                "case-router",
                {
                    "tools": ["tickets.read", "tickets.assign"],
                    "action_pins": {"tickets.assign": action["fingerprint"]},
                },
                revision=0,
            )
            service.release.clear()
            try:
                first = submit(robot, reviewer, "TK-42")
                assert service.applied.wait(timeout=12)
                assert service.snapshot("TK-42") == ("billing", 4)
                marker = admin.get_session(first)
                assert marker["step"] == "verify" and not marker["result"]
                assert service.calls["dispatch"] == 1
                worker.kill()
                assert worker.wait(timeout=10) == -signal.SIGKILL
            finally:
                service.release.set()
        with (
            api(folder, public, port),
            process(folder, env, "worker"),
            process(folder, env, "worker"),
        ):
            final = admin.wait_session(first, interval=0.06, timeout=20)
            assert final["status"] == "succeeded" and final["recoveries"] == 1
            assert final["result"] == {"resource_id": "TK-42", "version": 4, "queue": "billing"}
            assert service.calls["dispatch"] == service.calls["receipt"] == 1
            events = admin.session_events(first)
            assert not {e["kind"] for e in events} & {
                "runtime.dispatch_acknowledged",
                "runtime.dispatch_uncertain",
            }
            assert not any(
                raw in json.dumps([final, events])
                for raw in (service.endpoint, service.read_key, service.write_key)
            )
            conflict = submit(
                robot, reviewer, "TK-43", before_approval=lambda: service.advance("TK-43")
            )
            rejected = admin.wait_session(conflict, interval=0.06, timeout=15)
            assert rejected["error"] == "runtime.action_declined" and service.snapshot("TK-43") == (
                "incoming",
                4,
            )
            delayed = submit(robot, reviewer, "TK-99")
            unresolved = admin.wait_session(delayed, interval=0.06, timeout=15)
            assert unresolved["status"] == "needs_reconciliation" and unresolved["retries"] == 2
            admin.reconcile_session(delayed)
            confirmed = admin.wait_session(delayed, interval=0.06, timeout=15)
            assert confirmed["status"] == "succeeded" and service.snapshot("TK-99") == (
                "billing",
                4,
            )
            assert service.calls == {"read": 3, "dispatch": 3, "receipt": 6}, service.calls
            before = service.calls.copy()
            case = {
                "label": "Queue assignment",
                "source": first,
                "event": events[-1],
                "revision": profile["revision"],
                "expected": "verified",
                "output": final["result"],
            }
            pair = admin.start_experiment(
                {
                    "name": "Record changes",
                    "cases": [
                        case,
                        {
                            **case,
                            "label": "False receipt",
                            "fault": "verify_mismatch",
                            "output": {},
                            "expected": "simulation.receipt_mismatch",
                        },
                    ],
                },
                key="action-replay",
            )
            report = admin.wait_experiment(pair["id"], timeout=20, interval=0.06)
            assert report["gate"]["passed"] and report["completed"] == 4
            assert before == service.calls and admin.verify_audit()["valid"]
            print(
                json.dumps(
                    {
                        "result": "PASS",
                        "changes": 2,
                        "declined": 1,
                        "calls": dict(before),
                        "workers_after_crash": 2,
                        "lease_recoveries": final["recoveries"],
                        "manual_receipt_checks": 1,
                        "simulations": 4,
                        "sandbox_egress": 0,
                        "report_hash": report["report_hash"],
                    }
                ),
                flush=True,
            )


if __name__ == "__main__":
    exercise()
