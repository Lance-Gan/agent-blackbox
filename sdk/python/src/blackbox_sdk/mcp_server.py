"""Optional stdio adapter. The host supplies a single agent-bound machine identity."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
from typing import Annotated, Any

from mcp import types
from mcp.server import Server, ServerRequestContext
from mcp.server.stdio import stdio_server
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from .client import Blackbox, BlackboxError, Data

Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class Lookup(Contract):
    order_id: Identifier
    case_id: Identifier = Field(
        description="Stable business request ID supplied by the host. Reuse on retry."
    )


class Refund(Lookup):
    amount_cents: int = Field(gt=0, le=1_000_000_000, description="Positive, whole CNY cents")
    reason: str = Field(min_length=1, max_length=300)


class Progress(Contract):
    run_id: Identifier


class State(Contract):
    run_id: Identifier
    order_id: Identifier
    status: str
    tool: str
    amount_cents: int
    sandbox: bool
    verified: bool
    currency: str = "CNY"
    error: str | None = None
    decision: str | None = None
    rule: str | None = None
    paid_cents: int | None = None
    refunded_cents: int | None = None
    order_state: str | None = None


def _state(run: Data) -> State:
    # Exclude customer text, policy details, review identifiers and model output.
    decision = run.get("decision") or {}
    output = run.get("output") or {}
    intent = run["intent"]
    order = output if intent["tool"] == "orders.lookup" and run["status"] == "succeeded" else {}
    return State(
        run_id=run["id"],
        order_id=intent["order_id"],
        status=run["status"],
        tool=intent["tool"],
        amount_cents=intent["amount_cents"],
        sandbox=run["sandbox"],
        verified=output.get("verified") is True and run["status"] == "succeeded",
        error=run.get("error"),
        decision=decision.get("verdict"),
        rule=decision.get("rule"),
        paid_cents=order.get("paid_cents"),
        refunded_cents=order.get("refunded_cents"),
        order_state=order.get("state"),
    )


def _tool(
    name: str, description: str, schema: type[Contract], *, destructive: bool = False
) -> types.Tool:
    return types.Tool(
        name=name,
        description=description,
        input_schema=schema.model_json_schema(),
        output_schema=State.model_json_schema(),
        annotations=types.ToolAnnotations(
            # A lookup queues a durable task even though it never changes an order.
            read_only_hint=schema is Progress,
            destructive_hint=destructive,
            idempotent_hint=True,
            open_world_hint=schema is not Progress,
        ),
    )


def _error(code: str) -> types.CallToolResult:
    return types.CallToolResult(
        is_error=True, content=[types.TextContent(text=json.dumps({"code": code}))]
    )


def create_server(client: Blackbox, *, allow_refunds: bool = False) -> Server[Any]:
    identity = client.me()
    agent = identity.get("agent")
    if (
        identity.get("mode") != "self-hosted"
        or identity.get("role") != "operator"
        or not isinstance(agent, str)
        or not agent
    ):
        raise ValueError("An agent-bound operator credential is required")
    tools = [
        _tool(
            "blackbox_lookup_order",
            "Queue a read-only order lookup. Reuse case_id on retries. Read the result using blackbox_run.",
            Lookup,
        ),
        _tool(
            "blackbox_run",
            "Read this agent's run. Only succeeded with verified=true confirms refund settlement.",
            Progress,
        ),
    ]
    if allow_refunds:
        tools.append(
            _tool(
                "blackbox_request_refund",
                "Submit a live refund in CNY cents. May settle automatically. Use the same case_id for every retry. "
                "If awaiting_approval, stop and ask an independent reviewer to use the console.",
                Refund,
                destructive=True,
            )
        )

    async def discover(
        _ctx: ServerRequestContext[Any], _params: types.PaginatedRequestParams | None
    ) -> types.ListToolsResult:
        return types.ListToolsResult(tools=tools)

    def invoke(name: str, payload: Data) -> State:
        if name == "blackbox_run":
            read = Progress.model_validate(payload)
            return _state(client.get_run(read.run_id))
        if name == "blackbox_lookup_order":
            query = Lookup.model_validate(payload)
            return _state(
                client.lookup(query.order_id, key="mcp:lookup:" + query.case_id, agent=agent)
            )
        if name == "blackbox_request_refund" and allow_refunds:
            refund = Refund.model_validate(payload)
            return _state(
                client.refund(
                    refund.order_id,
                    refund.amount_cents,
                    agent=agent,
                    key="mcp:refund:" + refund.case_id,
                    refund_reference=refund.case_id,
                    reason=refund.reason,
                )
            )
        raise ValueError("Unsupported operation")

    lock = asyncio.Lock()

    async def call(
        _ctx: ServerRequestContext[Any], params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        if params.name not in {tool.name for tool in tools}:
            return _error("unknown_tool")
        try:
            async with lock:
                state = await asyncio.to_thread(invoke, params.name, params.arguments or {})
        except (ValueError, TypeError):
            return _error("invalid_arguments")
        except BlackboxError as exc:
            return _error(exc.code)
        except Exception:
            return _error("bridge_unavailable")
        return types.CallToolResult(
            content=[types.TextContent(text=state.model_dump_json())],
            structured_content=state.model_dump(mode="json"),
        )

    return Server(
        "agent-blackbox",
        version=__version__,
        instructions="Use existing case IDs. Stop on awaiting_approval or needs_reconciliation. "
        "Never resubmit a refund with a different case ID to bypass review.",
        on_list_tools=discover,
        on_call_tool=call,
    )


async def _serve(server: Server[Any]) -> None:
    async with stdio_server() as (reader, writer):
        await server.run(reader, writer, server.create_initialization_options())


def main() -> int:
    argparse.ArgumentParser(
        prog="blackbox-mcp",
        description=(
            "Start the Agent Blackbox stdio server. Set BB_URL and BB_TOKEN for a bound operator. "
            "Only BB_MCP_ALLOW_REFUNDS=1 enables live refund submissions."
        ),
    ).parse_args()
    logging.basicConfig(level=logging.CRITICAL)
    try:
        client = Blackbox(os.environ["BB_URL"], token=os.environ["BB_TOKEN"])
        server = create_server(client, allow_refunds=os.environ.get("BB_MCP_ALLOW_REFUNDS") == "1")
    except (ValueError, KeyError, BlackboxError):
        print(
            "Check BB_URL and BB_TOKEN. Use a self-hosted agent-bound operator identity.",
            file=sys.stderr,
        )
        return 2
    try:
        asyncio.run(_serve(server))
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
