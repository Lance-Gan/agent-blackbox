"""Exercise a real MCP SDK server, HTTPS read bridge and bounded model contract on loopback."""

import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from contextlib import ExitStack, contextmanager
from importlib.metadata import version
from pathlib import Path

import httpx
import uvicorn
from connector_drill import ROOT, Blackbox, Role, identities, process
from mcp.server.mcpserver import MCPServer
from merchant_fixture import tls
from pydantic import BaseModel
from smoke import wait_for
from starlette.requests import Request
from starlette.responses import JSONResponse, Response


class Discount(BaseModel):
    percent: int


def fixtures(keys, calls):
    mcp = MCPServer("runtime-drill", log_level="WARNING")

    @mcp.tool(name="pricing.discount", structured_output=True)
    async def discount(level: str) -> Discount:
        """Return the discount for the authorized CRM tier."""
        assert level == "gold"
        calls["pricing.discount"] += 1
        return Discount(percent=15)

    @mcp.tool(name="supply.unlisted")
    async def unlisted() -> str:
        calls["unlisted"] += 1
        return "outside the manifest"

    @mcp.custom_route("/crm", methods=["POST"])
    async def member(request: Request):
        body = await request.json()
        assert body["tool"] == "crm.lookup" and body["version"] == 1
        assert request.headers["Idempotency-Key"] == body["call_id"]
        assert body["arguments"] == {"customer": "customer-42"}
        calls["crm.lookup"] += 1
        return JSONResponse({"call_id": body["call_id"], "output": {"tier": "gold"}})

    @mcp.custom_route("/responses", methods=["POST"])
    async def select_action(request: Request):
        # A deterministic protocol fixture. This never calls a paid model.
        body = await request.json()
        assert body["model"] in {"fixture-router", "fixture-candidate"} and body["store"] is False
        assert body["tools"][0]["strict"] and body["tool_choice"]["name"] == "select_tool"
        assert body["parallel_tool_calls"] is False
        context = json.loads(body["input"])
        assert len(context["options"]) == 1
        chosen = context["options"][0]
        if context["observations"]:
            assert context["observations"] == [{"name": "crm.lookup", "output": {"tier": "gold"}}]
            assert chosen["name"] == "pricing.discount" and chosen["arguments"] == {"level": "gold"}
            assert "customer-42" not in body["input"]
        else:
            assert chosen["name"] == "crm.lookup"
        calls["responses"] += 1
        return JSONResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "function_call",
                        "name": "select_tool",
                        "arguments": json.dumps(
                            {"tool": chosen["name"], "rationale": "Select the declared dependency."}
                        ),
                    }
                ],
                "usage": {"input_tokens": 72, "output_tokens": 32},
            }
        )

    app = mcp.streamable_http_app()

    async def protected(scope, receive, send):
        if scope["type"] == "http":
            path = scope["path"]
            calls["http"] += 1
            auth = dict(scope["headers"]).get(b"authorization")
            if path not in keys or auth != ("Bearer " + keys[path]).encode():
                calls["wrong_key"] += 1
                await Response(status_code=401)(scope, receive, send)
                return
            if path == "/mcp":
                calls["mcp_" + scope["method"]] += 1
        await app(scope, receive, send)

    return protected


@contextmanager
def remote(folder, keys, calls):
    tls(folder)
    config = uvicorn.Config(
        fixtures(keys, calls),
        log_level="warning",
        ssl_certfile=str(folder / "merchant.pem"),
        ssl_keyfile=str(folder / "merchant.key"),
        host="127.0.0.1",
        port=0,
    )
    server = uvicorn.Server(config)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"https://127.0.0.1:{sock.getsockname()[1]}"
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            timeout = time.monotonic() + 10
            while not server.started:
                if not thread.is_alive() or time.monotonic() >= timeout:
                    raise RuntimeError("Loopback TLS service unavailable")
                time.sleep(0.01)
            yield address
        finally:
            server.should_exit = True
            thread.join(timeout=8)
            assert not thread.is_alive()


def exercise():
    with ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="blackbox-graph-")))
        keys = {path: secrets.token_hex(24) for path in ["/mcp", "/crm", "/responses"]}
        calls = Counter()
        endpoint = stack.enter_context(remote(folder, keys, calls))
        db_url = "sqlite:///" + str(folder / "local.db")
        (token,) = identities(db_url, roles=(Role.ADMIN,))
        with socket.socket() as bound:
            bound.bind(("127.0.0.1", 0))
            port = bound.getsockname()[1]
        address = f"http://127.0.0.1:{port}"
        examples = ROOT / "examples" / "runtime"
        crm, rate = json.loads((examples / "tools.json").read_text())
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("BB_")},
            "PYTHONPATH": str(ROOT / "src"),
            "BB_ENV_FILE": "",
            "BB_MODE": "self-hosted",
            "BB_DATABASE_URL": db_url,
            "BB_PUBLIC_URL": address,
            "BB_INTEGRATION_TENANT": "merchant",
            "BB_OUTBOUND_CA_FILE": str(folder / "ca.pem"),
            "BB_RUNTIME_TOOLS_URL": endpoint + "/crm",
            "BB_RUNTIME_TOOLS": json.dumps([crm]),
            "BB_RUNTIME_MCP_URL": endpoint + "/mcp",
            "BB_RUNTIME_MCP_TOOLS": json.dumps([rate]),
            "BB_RUNTIME_MODEL_ENABLED": "true",
            "BB_RUNTIME_REMOTE_BENCHMARKS": "true",
            "BB_CANDIDATE_MODEL": "fixture-candidate",
            "BB_INPUT_PRICE_PER_MILLION": "1",
            "BB_OUTPUT_PRICE_PER_MILLION": "2",
            "BB_CANDIDATE_INPUT_PRICE_PER_MILLION": "2",
            "BB_CANDIDATE_OUTPUT_PRICE_PER_MILLION": "3",
            "BB_MODEL_URL": endpoint + "/responses",
            "BB_MODEL_NAME": "fixture-router",
            "BB_TICK_MS": "35",
            "BB_BACKOFF_MS": "35",
        }
        auth = {
            "BB_RUNTIME_TOOLS_KEY": keys["/crm"],
            "BB_RUNTIME_MCP_KEY": keys["/mcp"],
            "BB_MODEL_KEY": keys["/responses"],
        }

        def restart(config):
            processes = stack.enter_context(ExitStack())
            # SQLite requires the fields to be present. Give the API no usable keys.
            processes.enter_context(
                process(
                    folder,
                    {**config, **dict.fromkeys(auth, "disabled")},
                    "api",
                    "--port",
                    str(port),
                )
            )
            with httpx.Client(base_url=address, trust_env=False) as client:
                wait_for(client, "/readyz", "status", "ready", timeout=15)
            processes.enter_context(process(folder, {**config, **auth}, "worker"))
            return processes

        def cli(*args, expected=0):
            result = subprocess.run(
                [sys.executable, "-m", "blackbox_sdk", *args],
                env={
                    **env,
                    "PYTHONPATH": str(ROOT / "sdk/python/src"),
                    "BB_TOKEN": token,
                    "BB_URL": address,
                },
                cwd=folder,
                text=True,
                capture_output=True,
                timeout=15,
            )
            assert result.returncode == expected, (result.returncode, result.stderr)
            return json.loads(result.stdout)

        evaluation = restart(env)
        admin = Blackbox(address, token=token)
        grant = json.loads((examples / "agent-grant.json").read_text())
        profile = admin.set_runtime_grant("crm-agent", {**grant, "allow_remote": True}, revision=0)
        catalog = {
            t["manifest"]["name"]: t["manifest"]["driver"] for t in admin.runtime_catalog()["tools"]
        }
        assert catalog["crm.lookup"] == "https" and catalog["pricing.discount"] == "mcp"
        assert "supply.unlisted" not in catalog
        job = admin.start_session(
            {**json.loads((examples / "discount.json").read_text()), "model": "remote"},
            key="mixed-driver",
        )
        result = admin.wait_session(job["id"], interval=0.05, timeout=20)
        assert result["status"] == "succeeded", (result["status"], result["error"])
        assert (
            result["result"] == {"percent": 15}
            and result["spent"] == 4
            and result["model_calls"] == 2
        )
        assert calls == Counter(
            {
                "responses": 2,
                "crm.lookup": 1,
                "pricing.discount": 1,
                "mcp_POST": 3,
                "mcp_DELETE": 1,
                "http": 7,
            }
        ), calls
        log = admin.session_events(job["id"])
        exported = json.dumps([result, log])
        assert all(secret not in exported for secret in (*keys.values(), endpoint))
        before = calls.copy()
        case = {
            "label": "Discount",
            "source": job["id"],
            "event": log[-1],
            "revision": profile["revision"],
            "expected": "verified",
            "output": {"percent": 15},
        }
        trial = admin.start_experiment(
            {
                "name": "Hybrid session",
                "cases": [case, {**case, "label": "Retry", "fault": "timeout_once"}],
            },
            key="replay",
        )
        report = admin.wait_experiment(trial["id"], interval=0.05, timeout=30)
        assert report["gate"]["passed"] and report["completed"] == 4
        assert before == calls and admin.verify_audit()["valid"]
        decisions = admin.session_decisions(job["id"])
        assert (
            len(decisions["points"]) == 2
            and decisions["remote"]["candidate"] == "fixture-candidate"
        )
        paired = {
            "name": "Evaluate without re-invoking CRM or MCP",
            "mode": "remote",
            "max_cost_microusd": 480,
            "max_tokens": 208,
            "cases": [
                {"source": job["id"], "event": p["event"], "expected": p["original"]}
                for p in decisions["points"]
            ],
        }
        review = admin.preview_benchmark(paired)
        assert calls == before and review["model_requests"] == 4
        assert "customer-42" not in review["requests"][1]["input"]
        submitted = admin.start_benchmark(
            paired, key="decision", preview_hash=review["preview_hash"], allow_remote=True
        )
        comparison = admin.wait_benchmark(submitted["id"], interval=0.05, timeout=20)
        assert comparison["gate"]["passed"] and comparison["completed"] == 4, comparison["error"]
        assert comparison["gate"]["candidate"]["estimated_cost_usd"] == 0.00048
        assert comparison["gate"]["candidate"]["total_tokens"] == 208
        assert calls - before == Counter(http=4, responses=4), calls
        assert (
            admin.start_benchmark(
                paired, key="decision", preview_hash=review["preview_hash"], allow_remote=True
            )
            == comparison
        )
        assert calls - before == Counter(http=4, responses=4) and admin.verify_audit()["valid"]
        assert all(secret not in json.dumps(comparison) for secret in (*keys.values(), endpoint))
        assert admin.get_session(job["id"]) == result
        # Explicit redeployments use the same ledger. A new name without its release pin
        # cannot start live planning, including when the refund model is also locked down.
        pin = admin.benchmark_release_pin(submitted["id"], min_cases=2)
        assert cli("benchmark-release-pin", submitted["id"], "--min-cases", "2") == pin
        assert admin.runtime_releases()["state"] == "open"
        before_switch = calls.copy()
        evaluation.close()
        active = {
            **env,
            "BB_RUNTIME_REMOTE_BENCHMARKS": "false",
            "BB_CANDIDATE_MODEL": "",
            "BB_MODEL_NAME": "fixture-candidate",
            "BB_MODEL_RELEASE_REQUIRED": "true",
            "BB_RUNTIME_RELEASE_REQUIRED": "true",
            "BB_INPUT_PRICE_PER_MILLION": "2",
            "BB_OUTPUT_PRICE_PER_MILLION": "3",
        }
        live = {**json.loads((examples / "discount.json").read_text()), "model": "remote"}
        with restart(active):
            assert cli("runtime-releases", expected=3)["state"] == "pending"
            with httpx.Client(base_url=address, trust_env=False) as client:
                rejected = client.post(
                    "/v1/runtime/sessions",
                    headers={"Authorization": "Bearer " + token, "Idempotency-Key": "no-approval"},
                    json=live,
                )
                assert (
                    rejected.status_code == 403
                    and rejected.json()["code"] == "runtime.release_missing"
                )
            assert calls == before_switch
        restart({**active, "BB_RUNTIME_RELEASES": json.dumps([pin])})
        admitted = admin.runtime_releases()
        assert admitted == cli("runtime-releases") and admitted["state"] == "approved"
        assert not admin.model_release()["allowed"]
        assert admin.preview_session(live)["remote_model"] == "fixture-candidate"
        assert calls == before_switch
        after = admin.start_session(live, key="reviewed-upgrade")
        promoted = admin.wait_session(after["id"], interval=0.05, timeout=20)
        assert promoted["result"] == result["result"] and promoted["spent"] == 4
        assert [item["usage"]["model"] for item in promoted["history"]] == ["fixture-candidate"] * 2
        assert calls - before_switch == before and admin.verify_audit()["valid"]
        print(
            json.dumps(
                {
                    "result": "PASS",
                    "mcp_sdk": version("mcp"),
                    "calls": dict(calls),
                    "release_missing_requests": 0,
                    "promoted_calls": dict(calls - before_switch),
                    "promoted_model": admitted["model"],
                    "output": result["result"],
                    "units": result["spent"],
                    "paired_branches": report["completed"],
                    "decision_predictions": comparison["completed"],
                    "decision_tool_calls": 0,
                    "candidate_tokens": comparison["gate"]["candidate"]["total_tokens"],
                    "sandbox_egress": 0,
                    "report_hash": report["report_hash"],
                }
            ),
            flush=True,
        )


if __name__ == "__main__":
    exercise()
