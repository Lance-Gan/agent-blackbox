"""Run the official MCP client against our stdio subprocess and a self-hosted Compose stack."""

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

import httpx
from mcp import Client, StdioServerParameters
from self_hosted_check import bootstrap

ROOT = Path(__file__).resolve().parents[1]


def install(directory: Path) -> str:
    """Only the built wheel and its optional dependencies enter the bridge environment."""
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("BB_") and key not in ("PYTHONPATH", "VIRTUAL_ENV")
    }
    folder = directory / "bridge"

    def uv(*args: str) -> None:
        subprocess.run(["uv", *args], cwd=ROOT, env=env, check=True, timeout=120)

    uv("build", "sdk/python", "--wheel", "--out-dir", str(directory))
    uv("venv", "--python", sys.executable, str(folder))
    constraints = directory / "locked.txt"
    uv(
        "export",
        "--locked",
        "--no-emit-project",
        "--no-hashes",
        "--output-file",
        str(constraints),
        "--quiet",
    )
    wheel = next(directory.glob("agent_blackbox_sdk-*.whl"))
    uv(
        "pip",
        "install",
        "--python",
        str(folder / "bin/python"),
        "--constraint",
        str(constraints),
        f"agent-blackbox-sdk[mcp] @ {wheel.as_uri()}",
    )
    return str(folder / "bin/blackbox-mcp")


async def settled(client: Client, run_id: str) -> dict:
    async with asyncio.timeout(25):
        while True:
            result = await client.call_tool("blackbox_run", {"run_id": run_id})
            assert not result.is_error and result.structured_content
            run = result.structured_content
            if run["status"] not in ("queued", "running", "retrying"):
                return run
            await asyncio.sleep(0.1)


async def main() -> None:
    if not (
        os.environ.get("COMPOSE_PROJECT_NAME", "").startswith("blackbox-secure-verif")
        and os.environ.get("BB_MODE") == "self-hosted"
    ):
        raise SystemExit("Use the isolated self-hosted Compose test project")
    url = f"http://127.0.0.1:{int(os.environ['BB_PORT'])}"
    tenant = "mcp-" + uuid.uuid4().hex[:12]
    with (
        tempfile.TemporaryDirectory(prefix="bb-stdio-") as cwd,
        httpx.Client(base_url=url, trust_env=False, timeout=15, headers=bootstrap(tenant)) as admin,
    ):
        command = install(Path(cwd))

        def issue(role: str, agent: str | None = None) -> dict:
            return (
                admin.post(
                    "/v1/tokens",
                    json={
                        "subject": "integration-" + role,
                        "role": role,
                        "agent": agent,
                        "ttl_seconds": 600,
                    },
                )
                .raise_for_status()
                .json()
            )

        operator = issue("operator", "refund-assistant")
        reviewer = {"Authorization": "Bearer " + issue("reviewer")["token"]}

        def bridge(refunds: bool) -> Client:
            return Client(
                StdioServerParameters(
                    command=command,
                    cwd=cwd,
                    env={
                        "BB_URL": url,
                        "BB_TOKEN": operator["token"],
                        "BB_MCP_ALLOW_REFUNDS": "1" if refunds else "0",
                    },
                ),
                read_timeout_seconds=15,
            )

        case = {"case_id": "ticket-33", "order_id": "ORD-7829"}
        request = {**case, "amount_cents": 500_000, "reason": "Returned goods, please refund"}
        name = "blackbox_request_refund"
        async with bridge(False) as client:
            inventory = {tool.name for tool in (await client.list_tools()).tools}
            assert inventory == {"blackbox_lookup_order", "blackbox_run"}
            assert (await client.call_tool(name, request)).is_error
            queued = await client.call_tool("blackbox_lookup_order", case)
            order = await settled(client, queued.structured_content["run_id"])
            assert order["paid_cents"] == 850_000 and order["refunded_cents"] == 0
            assert "reason" not in order and "approval_id" not in order
        async with bridge(True) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            assert set(tools) == inventory | {name}
            assert tools[name].annotations.destructive_hint
            assert tools[name].input_schema["additionalProperties"] is False
            for bad in (
                {"amount_cents": "500000"},
                {"amount_cents": True},
                {"amount_cents": 0},
                {"agent": "other"},
                {"approved": True},
            ):
                result = await client.call_tool(name, {**request, **bad})
                assert result.is_error and operator["token"] not in result.model_dump_json()
            assert len(admin.get("/v1/runs").raise_for_status().json()) == 1
            first = await client.call_tool(name, request)
            rid = first.structured_content["run_id"]
            resolved = (
                admin.post("/v1/refunds/resolve", json={"refund_reference": case["case_id"]})
                .raise_for_status()
                .json()
            )
            assert resolved["id"] == rid and resolved["refund_reference_hash"]
            assert (await client.call_tool(name, request)).structured_content["run_id"] == rid
            conflict = await client.call_tool(name, {**request, "amount_cents": 500_001})
            assert conflict.is_error and "key_conflict" in conflict.model_dump_json()
            pending = await settled(client, rid)
            assert pending["status"] == "awaiting_approval" and not pending["verified"]
            assert (await client.call_tool("approve", {"run_id": rid})).is_error
            (item,) = admin.get("/v1/approvals", headers=reviewer).raise_for_status().json()
            assert (
                item["run_id"] == rid and item["evidence"]["simulation"]["after_cents"] == 350_000
            )
            admin.post(
                "/v1/approvals/" + item["id"] + "/decision",
                headers=reviewer,
                json={"decision": "approve", "fingerprint": item["fingerprint"]},
            ).raise_for_status()
            result = await settled(client, rid)
            assert result["status"] == "succeeded" and result["verified"] and not result["sandbox"]
            assert (await client.call_tool(name, request)).structured_content["run_id"] == rid
            assert len(admin.get("/v1/runs").raise_for_status().json()) == 2
            observed = admin.get("/v1/events", params={"run_id": rid}).raise_for_status().json()
            assert sum(e["kind"] == "gateway.executed" for e in observed) == 1
            admin.delete("/v1/tokens/" + operator["id"]).raise_for_status()
            denied = await client.call_tool("blackbox_run", {"run_id": rid})
            assert denied.is_error and "unauthenticated" in denied.model_dump_json()
            assert admin.get("/v1/audit/verify").raise_for_status().json()["valid"]
            print(
                json.dumps(
                    {
                        "result": "PASS",
                        "transport": "MCP stdio",
                        "read_only_default": True,
                        "strict_arguments": True,
                        "independent_review": True,
                        "verified_cents": result["amount_cents"],
                        "ledger_writes": 1,
                        "revoked": True,
                    }
                )
            )


if __name__ == "__main__":
    asyncio.run(main())
