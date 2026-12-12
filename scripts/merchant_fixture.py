"""Loopback-only settlement service for connector_drill.py.

An independent SQLite ledger accepts a conditional refund but intentionally
drops the network response after commit. It never contacts a payment system.
"""

import json
import secrets
import socket
import sqlite3
import ssl
import threading
from collections import Counter
from contextlib import closing, contextmanager, suppress
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

MCP_VERSION = "2025-11-25"


def fixture_proposal(request):
    assert request["model"] == "fixture-router" and request["store"] is False
    assert request["tools"][0]["strict"] and request["tool_choice"]["name"] == "propose_operation"
    intent = json.loads(request["input"])["intent"]
    args = {
        "order_id": intent["order_id"],
        "tool": intent["tool"],
        "amount_cents": intent["amount_cents"] + int(intent["order_id"] == "ORD-WRONG"),
        "rationale": "Confirmed return",
    }
    return {
        "status": "completed",
        "output": [
            {
                "type": "function_call",
                "name": "propose_operation",
                "arguments": json.dumps(args),
            }
        ],
        "usage": {"input_tokens": 90, "output_tokens": 40},
    }


def tls(folder: Path) -> ssl.SSLContext:
    """Ephemeral private trust root, valid for this single loopback test."""
    now = datetime.now(UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Blackbox drill CA")])
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Merchant drill")])

    def cert(subject, key, *, is_ca):
        builder = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(ca_name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(minutes=15))
            .add_extension(x509.BasicConstraints(ca=is_ca, path_length=0 if is_ca else None), True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), False)
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), False
            )
            .add_extension(
                x509.KeyUsage(
                    digital_signature=True,
                    content_commitment=False,
                    key_encipherment=False,
                    data_encipherment=False,
                    key_agreement=False,
                    key_cert_sign=is_ca,
                    crl_sign=is_ca,
                    encipher_only=False,
                    decipher_only=False,
                ),
                True,
            )
        )
        if not is_ca:
            builder = builder.add_extension(
                x509.SubjectAlternativeName(
                    [x509.IPAddress(ip_address("127.0.0.1")), x509.DNSName("localhost")]
                ),
                False,
            ).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), False)
        return builder.sign(ca_key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM)

    (folder / "ca.pem").write_bytes(cert(ca_name, ca_key, is_ca=True))
    (folder / "merchant.pem").write_bytes(cert(leaf_name, leaf_key, is_ca=False))
    (folder / "merchant.key").write_bytes(
        leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / "merchant.pem", folder / "merchant.key")
    return context


class Merchant:
    def __init__(self, folder: Path):
        self.database = folder / "merchant.db"
        self.api_key = secrets.token_hex(32)
        self.model_key = secrets.token_hex(32)
        self.hook_secret = secrets.token_hex(32)
        self.calls = Counter()
        self.sessions = {}
        self.lock = threading.Lock()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executescript("""
                CREATE TABLE orders (id TEXT PRIMARY KEY, version INTEGER, refunded INTEGER);
                INSERT INTO orders VALUES ('ORD-TEST', 1, 0), ('ORD-WRONG', 1, 0);
                CREATE TABLE payments (id TEXT PRIMARY KEY, request TEXT, receipt TEXT);
                CREATE TABLE closed (id TEXT PRIMARY KEY, proof TEXT);
                CREATE TABLE inbox (id TEXT PRIMARY KEY, event TEXT, attempts INTEGER);
            """)

    def close_unsettled(self, operation_id, *, order_id, amount_cents, expected_version):
        """An independent merchant-side reconciliation decision, never exposed as a runtime tool."""
        proof = {
            "status": "declined",
            "finality": "permanently_closed",
            "decision_id": "close_" + secrets.token_hex(10),
            "reason": "operation_closed",
            "order_id": order_id,
            "currency": "CNY",
            "amount_cents": amount_cents,
            "expected_version": expected_version,
            "operation_id": operation_id,
        }
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            assert not db.execute("SELECT 1 FROM payments WHERE id=?", (operation_id,)).fetchone()
            db.execute("INSERT INTO closed VALUES (?,?)", (operation_id, json.dumps(proof)))
        return proof

    def tool(self, name, args):
        """Serialize version check, idempotency lookup, balance and receipt in one transaction."""
        self.calls[name] += 1
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if name == "refunds.receipt":
                # Emulate a read replica one poll behind the primary.
                if self.calls[name] == 1:
                    return {}
                row = db.execute(
                    "SELECT receipt FROM payments WHERE id=?", (args["operation_id"],)
                ).fetchone()
                if not row:
                    row = db.execute(
                        "SELECT proof FROM closed WHERE id=?", (args["operation_id"],)
                    ).fetchone()
                return json.loads(row[0]) if row else {}
            oid = args["order_id"]
            version, refunded = db.execute(
                "SELECT version, refunded FROM orders WHERE id=?", (oid,)
            ).fetchone()
            if name == "orders.lookup":
                return {
                    "order_id": oid,
                    "version": version,
                    "currency": "CNY",
                    "paid_cents": 850_000,
                    "refunded_cents": refunded,
                    "state": "paid",
                }
            assert name == "payments.refund"
            operation, amount = args["operation_id"], args["amount_cents"]
            closed = db.execute("SELECT proof FROM closed WHERE id=?", (operation,)).fetchone()
            if closed:
                return json.loads(closed[0])
            canonical = json.dumps(args, sort_keys=True)
            prior = db.execute(
                "SELECT request,receipt FROM payments WHERE id=?", (operation,)
            ).fetchone()
            if prior:
                assert prior[0] == canonical
                return json.loads(prior[1])
            assert type(amount) is int and 0 < amount <= 850_000 - refunded
            assert args["currency"] == "CNY" and args["expected_version"] == version
            updated = db.execute(
                "UPDATE orders SET version=version+1,refunded=refunded+? WHERE id=? AND version=?",
                (amount, oid, args["expected_version"]),
            )
            assert updated.rowcount == 1
            receipt = {
                "order_id": oid,
                "version": version + 1,
                "operation_id": operation,
                "amount_cents": amount,
                "currency": "CNY",
                "status": "settled",
            }
            db.execute(
                "INSERT INTO payments VALUES (?,?,?)", (operation, canonical, json.dumps(receipt))
            )
            return receipt

    def planner(self, request):
        self.calls["responses"] += 1
        return fixture_proposal(request)

    def receive(self, headers, body):
        self.calls["webhook"] += 1
        from blackbox_sdk import verify_webhook

        verified = verify_webhook(headers, body, secret=self.hook_secret, tenant="merchant")
        delivery = verified.delivery_id
        assert verified.event == json.loads(body)
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute(
                "INSERT INTO inbox VALUES (?,?,1) ON CONFLICT(id) DO UPDATE SET attempts=attempts+1",
                (delivery, body.decode()),
            )
            assert (
                db.execute("SELECT event FROM inbox WHERE id=?", (delivery,)).fetchone()[0]
                == body.decode()
            )
        # Commit, then make the sender retry its first delivery with the same ID.
        return 503 if self.calls["webhook"] == 1 else 204


def handler(merchant: Merchant):
    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, payload=None, *, code=200, session=None, sse=False):
            body = b"" if payload is None else json.dumps(payload).encode()
            if sse:
                body = b": open\r\n\r\nevent: message\r\ndata: " + body + b"\r\n\r\n"
            self.send_response(code)
            self.send_header("Content-Type", "text/event-stream" if sse else "application/json")
            self.send_header("Content-Length", str(len(body)))
            if session:
                self.send_header("Mcp-Session-Id", session)
            self.end_headers()
            if body:
                self.wfile.write(body)

        def tool(self, name, args, rpc_id=None):
            output = merchant.tool(name, args)
            if name == "payments.refund":
                # No success or error response. The merchant transaction has already committed.
                self.close_connection = True
                with suppress(OSError):  # The crash test may already have closed the peer.
                    self.connection.shutdown(socket.SHUT_RDWR)
                return
            if rpc_id:
                self.send(
                    {"jsonrpc": "2.0", "id": rpc_id, "result": {"structuredContent": output}},
                    sse=True,
                )
            else:
                self.send(output, code=200 if output else 404)

        def mcp(self, request):
            sid = self.headers.get("Mcp-Session-Id")
            if self.command == "DELETE":
                del merchant.sessions[sid]
                self.send(code=204)
                return
            assert request["jsonrpc"] == "2.0" and "text/event-stream" in self.headers["Accept"]
            method = request["method"]
            if method == "initialize":
                assert request["params"]["protocolVersion"] == MCP_VERSION
                session = secrets.token_hex(16)
                merchant.sessions[session] = False
                self.send(
                    {
                        "jsonrpc": "2.0",
                        "id": request["id"],
                        "result": {
                            "protocolVersion": MCP_VERSION,
                            "capabilities": {"tools": {}},
                            "serverInfo": {"name": "merchant-fixture", "version": "1"},
                        },
                    },
                    session=session,
                )
                return
            assert self.headers["Mcp-Protocol-Version"] == MCP_VERSION
            if method == "notifications/initialized":
                assert merchant.sessions[sid] is False
                merchant.sessions[sid] = True
                self.send(code=202)
                return
            assert method == "tools/call" and merchant.sessions[sid]
            self.tool(request["params"]["name"], request["params"]["arguments"], request["id"])

        def route(self):
            with merchant.lock:
                length = int(self.headers.get("Content-Length", "0"))
                assert 0 <= length < 65536
                body = self.rfile.read(length)
                if self.path == "/hook":
                    assert "Authorization" not in self.headers
                    self.send(code=merchant.receive(self.headers, body))
                    return
                request = json.loads(body) if body else {}
                if self.path == "/responses":
                    assert self.headers["Authorization"] == "Bearer " + merchant.model_key
                    self.send(merchant.planner(request))
                    return
                assert self.headers["Authorization"] == "Bearer " + merchant.api_key
                if self.path == "/mcp":
                    self.mcp(request)
                elif self.command == "GET" and self.path.startswith("/orders/"):
                    self.tool("orders.lookup", {"order_id": self.path.rsplit("/", 1)[1]})
                elif self.command == "GET" and self.path.startswith("/refunds/"):
                    self.tool("refunds.receipt", {"operation_id": self.path.rsplit("/", 1)[1]})
                else:
                    assert self.command == "POST" and self.path == "/refunds"
                    assert self.headers["Idempotency-Key"] == request["operation_id"]
                    assert self.headers["If-Match"] == f'"{request["expected_version"]}"'
                    self.tool("payments.refund", request)

        do_GET = do_POST = do_DELETE = route

    return Endpoint


@contextmanager
def serve(folder: Path):
    merchant = Merchant(folder)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler(merchant)) as server:
        server.socket = tls(folder).wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield merchant, f"https://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join(timeout=5)
