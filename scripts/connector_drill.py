"""Real socket test for TLS REST and MCP with a separate payment database."""

import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

import httpx
from merchant_fixture import serve
from smoke import wait_for

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk" / "python" / "src"))
from blackbox_sdk import Blackbox  # noqa: E402

from blackbox.db import Database, check_mode, provision  # noqa: E402
from blackbox.domain import Actor, Role  # noqa: E402
from blackbox.identity import issue  # noqa: E402


@contextmanager
def process(folder, env, *arguments, entrypoint=("-m", "blackbox")):
    child = subprocess.Popen([sys.executable, *entrypoint, *arguments], cwd=folder, env=env)
    try:
        yield child
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def identities(url, roles=(Role.OPERATOR, Role.REVIEWER), *, operator_agent="refund-assistant"):
    store = Database(url)
    try:
        store.create_schema()
        check_mode(store, "self-hosted", initialize=True)
        with store.transaction(write=True) as session:
            provision(session, "merchant", "HTTPS test")
            tokens = []
            for role in roles:
                actor = Actor(
                    tenant="merchant",
                    role=role,
                    subject=f"test-{role}",
                    agent=operator_agent if role == Role.OPERATOR else None,
                )
                _, token = issue(session, actor, issuer="fixture", ttl_seconds=600)
                tokens.append(token)
        return tokens
    finally:
        store.dispose()


def verify_inbox(merchant, expected):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        with closing(sqlite3.connect(merchant.database)) as db:
            rows = db.execute("SELECT event,attempts FROM inbox").fetchall()
        if len(rows) == len(expected) and sum(row[1] for row in rows) == len(expected) + 1:
            actual = sorted(
                (json.loads(row[0]) for row in rows), key=lambda event: event["sequence"]
            )
            assert actual == expected and max(row[1] for row in rows) == 2
            return
        time.sleep(0.1)
    raise AssertionError("Signed deliveries failed to converge")


def exercise(adapter):
    with ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="blackbox-tls-")))
        merchant, endpoint = stack.enter_context(serve(folder))
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
        address = f"http://127.0.0.1:{port}"
        db_url = "sqlite:///" + str(folder / "runtime.db")
        agent_token, reviewer_token = identities(db_url)
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("BB_")},
            "PYTHONPATH": str(ROOT / "src"),
            "BB_ENV_FILE": "",
            "BB_DATABASE_URL": db_url,
            "BB_MODE": "self-hosted",
            "BB_PUBLIC_URL": address,
            "BB_TICK_MS": "30",
            "BB_BACKOFF_MS": "80",
            "BB_INTEGRATION_TENANT": "merchant",
            "BB_CONNECTOR": adapter,
            "BB_CONNECTOR_URL": endpoint + ("/mcp" if adapter == "mcp" else ""),
            "BB_CONNECTOR_TOKEN": merchant.api_key,
            "BB_MODEL_URL": endpoint + "/responses",
            "BB_MODEL_KEY": merchant.model_key,
            "BB_MODEL_NAME": "fixture-router",
            "BB_WEBHOOK_URL": endpoint + "/hook",
            "BB_WEBHOOK_SECRET": merchant.hook_secret,
            "BB_OUTBOUND_CA_FILE": str(folder / "ca.pem"),
        }
        stack.enter_context(process(folder, env, "api", "--port", str(port)))
        with httpx.Client(base_url=address, trust_env=False) as client:
            wait_for(client, "/readyz", "status", "ready", timeout=15)
        stack.enter_context(process(folder, env, "worker"))
        robot = Blackbox(address, token=agent_token)
        reviewer = Blackbox(address, token=reviewer_token)

        # Exercise a model response that changes a single cent. No payment is sent.
        wrong = robot.refund("ORD-WRONG", 500_000, model="remote", key="mismatch")
        blocked = robot.wait(wrong["id"], interval=0.05, timeout=15)
        assert blocked["status"] == "blocked" and blocked["error"] == "plan.outside_intent"

        job = robot.refund(
            "ORD-TEST", 500_000, model="remote", key="request", reason="Returned goods, refund"
        )
        rid = job["id"]
        pending = robot.wait(rid, interval=0.05, timeout=15)
        assert pending["status"] == "awaiting_approval"
        assert merchant.calls["payments.refund"] == 0 and merchant.calls["responses"] == 2
        review = reviewer.evidence(pending["approval_id"])
        assert review["evidence"]["simulation"]["after_cents"] == 350_000
        reviewer.decide(review["id"], "approve", fingerprint=review["fingerprint"])
        result = robot.wait(rid, interval=0.05, timeout=20)
        assert result["status"] == "succeeded" and result["output"]["verified"]
        assert result["receipt"] == {
            "operation_id": rid,
            "order_id": "ORD-TEST",
            "version": 2,
            "currency": "CNY",
            "amount_cents": 500_000,
            "status": "settled",
        }
        events = robot.events(rid)
        names = [event["kind"] for event in events]
        for kind in (
            "gateway.dispatched",
            "gateway.response_unknown",
            "step.retry",
            "run.succeeded",
        ):
            assert names.count(kind) == 1
        assert merchant.calls["payments.refund"] == 1 and merchant.calls["refunds.receipt"] == 2
        assert merchant.calls["orders.lookup"] == 3 and not merchant.sessions
        with closing(sqlite3.connect(merchant.database)) as db:
            assert db.execute("SELECT count(*) FROM payments").fetchone() == (1,)
            assert db.execute(
                "SELECT version,refunded FROM orders WHERE id='ORD-TEST'"
            ).fetchone() == (2, 500_000)
        # The signed workspace feed contains complete audit records. A scoped
        # agent sees an allowlisted projection, with the same sequence and hash.
        projected = robot.events(wrong["id"]) + events
        expected = reviewer.events(wrong["id"]) + reviewer.events(rid)
        assert all(event.get("projection") == "agent" for event in projected)
        assert all("projection" not in event for event in expected)
        for limited, full in zip(projected, expected, strict=True):
            assert (limited["sequence"], limited["hash"]) == (full["sequence"], full["hash"])
            assert all(full["data"][name] == value for name, value in limited["data"].items())
        verify_inbox(merchant, expected)
        before = merchant.calls.copy()
        shadow = robot.replay(rid, key="replay", fault="timeout_once")
        replay = robot.wait(shadow["id"], interval=0.05, timeout=15)
        assert replay["status"] == "succeeded" and replay["sandbox"] and replay["retries"] == 1
        assert reviewer.verify_audit()["valid"] and merchant.calls == before
        with closing(sqlite3.connect(folder / "runtime.db")) as db:
            assert db.execute("SELECT count(*) FROM ledger_entries").fetchone() == (0,)
            assert db.execute("SELECT count(*) FROM deliveries").fetchone() == (len(expected),)
        print(
            json.dumps(
                {
                    "result": "PASS",
                    "transport": adapter,
                    "tls_verified": True,
                    "calls": dict(before),
                    "mismatched_proposal": "blocked",
                    "response": "lost_after_commit",
                    "verified_cents": result["receipt"]["amount_cents"],
                    "unique_signed_events": len(expected),
                    "sandbox_egress": 0,
                }
            ),
            flush=True,
        )


if __name__ == "__main__":
    for adapter in ("http", "mcp"):
        exercise(adapter)
