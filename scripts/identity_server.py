"""Local TLS application and disposable OIDC provider for browser role tests.

No accounts, keys, redirects or databases are shared with a real deployment.
"""

import base64
import hashlib
import json
import os
import secrets
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import jwt
import uvicorn
from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
from merchant_fixture import fixture_proposal, tls
from sqlalchemy import select
from ticket_fixture import tickets

DECISIONS = "--decisions" in sys.argv
PORT = 18789 if DECISIONS else 18788
ORIGIN = f"https://localhost:{PORT}"
REDIRECT = ORIGIN + "/auth/callback"
ROLES = ("admin", "operator", "reviewer", "viewer")


def next_tool(body: dict) -> dict:
    """Model protocol fixture for the isolated comparison workspace."""
    assert body["model"] in {"prior-router", "fixture-router"} and body["store"] is False
    assert body["tools"][0]["strict"] and body["tool_choice"]["name"] == "select_tool"
    assert body["parallel_tool_calls"] is False
    context = json.loads(body["input"])
    assert "expected" not in context and "forbidden" not in context
    names = [option["name"] for option in context["options"]]
    choice = (
        "delivery.quote"
        if body["model"] == "prior-router" and "delivery.quote" in names
        else names[0]
    )
    return {
        "status": "completed",
        "output": [
            {
                "type": "function_call",
                "name": "select_tool",
                "arguments": json.dumps(
                    {"tool": choice, "rationale": "Apply the selected ordering."}
                ),
            }
        ],
        "usage": {"input_tokens": 100, "output_tokens": 40},
    }


def provider(secret: str, hook_key: str, model_key: str):
    private = generate_private_key(public_exponent=65537, key_size=2048)
    public = {
        **json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key())),
        "kid": "browser-key",
        "alg": "RS256",
        "use": "sig",
    }
    pending: dict[str, dict[str, list[str]]] = {}
    codes: dict[str, tuple[dict[str, list[str]], str]] = {}
    credentials = base64.b64encode(("browser:" + secret).encode()).decode()

    class Endpoint(BaseHTTPRequestHandler):
        @property
        def issuer(self):
            return f"https://127.0.0.1:{self.server.server_port}"

        def log_message(self, *_):
            pass

        def send(self, document, *, html=False):
            self.send_response(200)
            self.send_header(
                "Content-Type", "text/html; charset=utf-8" if html else "application/json"
            )
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.wfile.write((document if html else json.dumps(document)).encode())

        def do_GET(self):
            url = urlsplit(self.path)
            assert "Cookie" not in self.headers, "Application cookie crossed hosts"
            if url.path == "/.well-known/openid-configuration":
                return self.send(
                    {
                        "issuer": self.issuer,
                        "authorization_endpoint": self.issuer + "/authorize",
                        "token_endpoint": self.issuer + "/token",
                        "jwks_uri": self.issuer + "/keys",
                    }
                )
            if url.path == "/keys":
                return self.send({"keys": [public]})
            if url.path != "/authorize":
                return self.send_error(404)
            params = parse_qs(url.query)
            assert params["client_id"] == ["browser"] and params["response_type"] == ["code"]
            assert params["redirect_uri"] == [REDIRECT] and params["code_challenge_method"] == [
                "S256"
            ]
            assert "openid" in params["scope"][0].split()
            assert params["state"][0] and params["nonce"][0] and params["code_challenge"][0]
            handle = secrets.token_urlsafe()
            pending[handle] = params
            options = "".join(
                f'<button name="role" value="{role}">{role}</button>'
                for role in (*ROLES, "unassigned", "ambiguous")
            )
            self.send(
                "<!doctype html><title>Local test identity</title>"
                '<form method="post" action="/consent">'
                f'<input type="hidden" name="handle" value="{handle}">{options}</form>',
                html=True,
            )

        def do_POST(self):
            size = int(self.headers["Content-Length"])
            assert size <= 65536 and "Cookie" not in self.headers
            body = self.rfile.read(size)
            if self.path == "/responses":
                assert secrets.compare_digest(self.headers["Authorization"], "Bearer " + model_key)
                fn = next_tool if DECISIONS else fixture_proposal
                return self.send(fn(json.loads(body)))
            if self.path == "/hook":
                from blackbox_sdk import verify_webhook

                verify_webhook(self.headers, body, secret=hook_key, tenant="workspace")
                self.send_response(204)
                self.end_headers()
                return
            form = parse_qs(body.decode())
            if self.path == "/consent":
                params = pending.pop(form["handle"][0])
                code = secrets.token_urlsafe()
                codes[code] = (params, form["role"][0])
                self.send_response(303)
                self.send_header("Cache-Control", "no-store")
                self.send_header(
                    "Location",
                    REDIRECT + "?" + urlencode({"state": params["state"][0], "code": code}),
                )
                self.end_headers()
                return
            assert self.path == "/token"
            assert secrets.compare_digest(self.headers["Authorization"], "Basic " + credentials)
            params, role = codes.pop(form["code"][0])
            assert form["redirect_uri"] == [REDIRECT] and form["grant_type"] == [
                "authorization_code"
            ]
            challenge = (
                base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"][0].encode()).digest())
                .decode()
                .rstrip("=")
            )
            assert challenge == params["code_challenge"][0]
            now = int(time.time())
            groups = ["admin", "operator"] if role == "ambiguous" else [role]
            claims = {
                "iss": self.issuer,
                "iat": now,
                "exp": now + 600,
                "aud": "browser",
                "sub": "user-" + role,
                "nonce": params["nonce"][0],
                "groups": groups,
            }
            self.send(
                {
                    "id_token": jwt.encode(
                        claims, private, algorithm="RS256", headers={"kid": "browser-key"}
                    )
                }
            )

    return Endpoint


def serve(folder: Path) -> None:
    for name in list(os.environ):
        if name.startswith("BB_"):
            del os.environ[name]
    os.environ["BB_ENV_FILE"] = ""
    from blackbox.api import create_app
    from blackbox.audit import record
    from blackbox.config import Settings
    from blackbox.db import Database, check_mode, provision
    from blackbox.runtime.catalog import DEFAULTS
    from blackbox.schema import AgentProfile, Delivery

    secret, hook_key, model_key = (
        secrets.token_hex(32),
        secrets.token_hex(32),
        secrets.token_hex(32),
    )
    context = tls(folder)
    with (
        tickets(folder, "workspace", context) as service,
        ThreadingHTTPServer(("127.0.0.1", 0), provider(secret, hook_key, model_key)) as server,
    ):
        server.socket = context.wrap_socket(server.socket, server_side=True)
        issuer = f"https://127.0.0.1:{server.server_port}"
        settings = Settings(
            mode="self-hosted",
            public_url=ORIGIN,
            embedded_worker=True,
            tick_ms=50,
            backoff_ms=75,
            **service.settings(),
            database_url="sqlite:///" + str(folder / "identity.db"),
            oidc_issuer=issuer,
            oidc_client_id="browser",
            oidc_client_secret=secret,
            oidc_tenant="workspace",
            oidc_groups={role: role for role in ROLES},
            oidc_ca_file=folder / "ca.pem",
            integration_tenant="workspace",
            model_url=issuer + "/responses",
            model_name="prior-router",
            candidate_model="fixture-router",
            model_key=model_key,
            model_release_required=not DECISIONS,
            runtime_model_enabled=DECISIONS,
            runtime_remote_benchmarks=DECISIONS,
            runtime_release_required=DECISIONS,
            input_price_per_million=1 if DECISIONS else 0,
            output_price_per_million=2 if DECISIONS else 0,
            candidate_input_price_per_million=2 if DECISIONS else 0,
            candidate_output_price_per_million=3 if DECISIONS else 0,
            webhook_url=issuer + "/hook",
            webhook_secret=hook_key,
            outbound_ca_file=folder / "ca.pem",
        )
        db = Database(settings.database_url)
        db.create_schema()
        check_mode(db, "self-hosted", initialize=True)
        with db.transaction(write=True) as session:
            provision(session, "workspace", "Example Workspace", demo_orders=True)
            if DECISIONS:
                grant = DEFAULTS["fulfillment"].model_copy(update={"allow_remote": True})
                session.add(
                    AgentProfile(
                        tenant="workspace",
                        agent="fulfillment",
                        revision=1,
                        grant=grant.model_dump(mode="json"),
                    )
                )
            # A historical dead letter behind a full page of newer, live deliveries.
            for i in range(13):
                record(
                    session,
                    "workspace",
                    "test.delivery",
                    "fixture",
                    {"number": i},
                    webhook=settings.webhook_url,
                )
            session.flush()
            oldest = session.scalar(select(Delivery).order_by(Delivery.sequence).limit(1))
            oldest.state, oldest.attempts, oldest.error = "dead", 6, "http.503"
        db.dispose()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            uvicorn.run(
                create_app(settings),
                host="127.0.0.1",
                port=PORT,
                access_log=False,
                proxy_headers=False,
                ssl_certfile=str(folder / "merchant.pem"),
                ssl_keyfile=str(folder / "merchant.key"),
                timeout_graceful_shutdown=5,
            )
        finally:
            server.shutdown()
            thread.join(timeout=5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="blackbox-oidc-") as directory:
        serve(Path(directory))
