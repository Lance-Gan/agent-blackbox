"""Loopback-only ticket receiver with a separate SQLite ledger for acceptance tests."""

import hashlib
import json
import secrets
import sqlite3
import threading
import time
from collections import Counter
from contextlib import closing, contextmanager, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

EXAMPLE = json.loads(
    (Path(__file__).resolve().parents[1] / "examples/runtime/tickets.json").read_text()
)


def fingerprint(data):
    body = json.dumps(
        data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    )
    return hashlib.sha256(body.encode()).hexdigest()


class TicketService:
    """Enforce version, expiry and operation deduplication at the receiving boundary."""

    def __init__(self, folder, tenant):
        self.database = folder / "tickets.db"
        self.tenant = tenant
        self.read_key = secrets.token_hex(32)
        self.write_key = secrets.token_hex(32)
        self.calls = Counter()
        self.pending = Counter()
        self.endpoint = ""
        self.applied = threading.Event()
        self.release = threading.Event()
        self.release.set()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executescript("""
                CREATE TABLE tickets (
                    id TEXT PRIMARY KEY, queue TEXT NOT NULL, version INTEGER NOT NULL
                );
                CREATE TABLE receipts (
                    operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
                    ticket TEXT NOT NULL, receipt TEXT NOT NULL
                );
            """)
            db.executemany(
                "INSERT INTO tickets VALUES (?, 'incoming', 3)",
                [(f"TK-{number}",) for number in (42, 43, 99)],
            )

    def settings(self):
        return {
            "runtime_tools": [EXAMPLE["read"]],
            "runtime_tools_url": self.endpoint + "/read",
            "runtime_tools_key": self.read_key,
            "runtime_actions": [EXAMPLE["action"]],
            "runtime_actions_url": self.endpoint + "/changes",
            "runtime_actions_key": self.write_key,
        }

    def snapshot(self, ticket):
        with closing(sqlite3.connect(self.database)) as db:
            return db.execute("SELECT queue,version FROM tickets WHERE id=?", (ticket,)).fetchone()

    def read(self, body, headers):
        call_id = body.pop("call_id")
        assert call_id == fingerprint(body) == headers["Idempotency-Key"]
        assert body["tool"] == "tickets.read" and body["version"] == 1
        ticket = body["arguments"]["ticket"]
        row = self.snapshot(ticket)
        if not row:
            return 404, {}
        queue, version = row
        return 200, {
            "call_id": call_id,
            "output": {"resource_id": ticket, "current_queue": queue, "version": version},
        }

    def advance(self, ticket):
        # Simulate a concurrent update in the independent enterprise system.
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("UPDATE tickets SET version=version+1 WHERE id=?", (ticket,))

    def dispatch(self, body, headers):
        signed = body.pop("request_hash")
        op = body["operation_id"]
        args = body["arguments"]
        ticket, version, queue = args["resource_id"], args["expected_version"], args["queue"]
        assert signed == fingerprint(body) and op == headers["Idempotency-Key"]
        assert body["protocol"] == "record-change-v1" and body["tenant"] == self.tenant
        assert body["tool"] == "tickets.assign" and body["version"] == 1
        assert type(version) is int and headers["If-Match"] == f'"{version}"'
        assert set(args) == {"resource_id", "expected_version", "queue"} and queue in {
            "billing",
            "support",
        }
        assert len(body["review_hash"]) == len(body["action_pin"]) == 64
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            prev = db.execute(
                "SELECT request_hash FROM receipts WHERE operation_id=?", (op,)
            ).fetchone()
            if prev:
                return (202 if prev[0] == signed else 409), {}
            receipt = {"operation_id": op, "request_hash": signed, "status": "declined"}
            if (
                body["expires_at"] > time.time_ns() // 1_000_000
                and db.execute(
                    "UPDATE tickets SET version=version+1, queue=? WHERE id=? AND version=?",
                    (queue, ticket, version),
                ).rowcount
                == 1
            ):
                receipt.update(
                    status="applied",
                    result={"resource_id": ticket, "queue": queue, "version": version + 1},
                )
            db.execute(
                "INSERT INTO receipts VALUES(?,?,?,?)", (op, signed, ticket, json.dumps(receipt))
            )
        if receipt["status"] == "applied":
            self.applied.set()
            if not self.release.wait(timeout=20):
                return 503, {}
        return 202, {}

    def receipt(self, op):
        with closing(sqlite3.connect(self.database)) as db:
            row = db.execute(
                "SELECT ticket, receipt FROM receipts WHERE operation_id=?", (op,)
            ).fetchone()
        if not row:
            return 404, {}
        result = json.loads(row[1])
        # Hold one ticket through exactly one automatic verification cycle.
        if row[0] == "TK-99" and self.pending[op] < 3:
            self.pending[op] += 1
            return 200, {
                "operation_id": op,
                "request_hash": result["request_hash"],
                "status": "pending",
            }
        return 200, result


def endpoint(service):
    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, status, data):
            encoded = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            # The drill intentionally loses a response after the business commit.
            with suppress(OSError):
                self.wfile.write(encoded)

        def authorized(self, key):
            if self.headers.get("Authorization") != "Bearer " + key or "Cookie" in self.headers:
                service.calls["wrong_key"] += 1
                self.reply(401, {})
                return False
            return True

        def do_POST(self):
            if self.path not in {"/read", "/changes/dispatch"}:
                return self.reply(404, {})
            read = self.path == "/read"
            if not self.authorized(service.read_key if read else service.write_key):
                return
            length = int(self.headers["Content-Length"])
            if not 0 < length <= 65536:
                return self.reply(413, {})
            body = json.loads(self.rfile.read(length))
            service.calls["read" if read else "dispatch"] += 1
            handler = service.read if read else service.dispatch
            self.reply(*handler(body, self.headers))

        def do_GET(self):
            if not self.authorized(service.write_key):
                return
            if not self.path.startswith("/changes/receipts/"):
                return self.reply(404, {})
            service.calls["receipt"] += 1
            self.reply(*service.receipt(self.path.rsplit("/", 1)[-1]))

    return Endpoint


@contextmanager
def tickets(folder, tenant, context):
    service = TicketService(folder, tenant)
    with ThreadingHTTPServer(("127.0.0.1", 0), endpoint(service)) as server:
        server.socket = context.wrap_socket(server.socket, server_side=True)
        service.endpoint = f"https://127.0.0.1:{server.server_port}"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield service
        finally:
            service.release.set()
            server.shutdown()
            thread.join(timeout=5)
