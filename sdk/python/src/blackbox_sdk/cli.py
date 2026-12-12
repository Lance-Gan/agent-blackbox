"""Operator CLI. Output is JSON or JSON Lines so the client works in pipelines."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from .audit import AuditIntegrityError, export_audit, verify_export
from .client import Blackbox, BlackboxError


def arguments() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="blackbox", description="Agent Blackbox runtime client")
    root.add_argument("--url", default=os.environ.get("BB_URL", "http://127.0.0.1:8787"))
    root.add_argument(
        "--demo", action="store_true", help="Use the local demo identity instead of BB_TOKEN"
    )
    root.add_argument("--compact", action="store_true", help="Print compact JSON")
    commands = root.add_subparsers(dest="action", required=True)
    commands.add_parser("whoami")
    commands.add_parser("verify", help="Verify the tenant audit chain")
    export = commands.add_parser(
        "audit-export", help="Export an entire verified workspace prefix to NDJSON"
    )
    export.add_argument("file", type=Path)
    export.add_argument(
        "--checkpoint", type=Path, help="Write the corresponding head to a separate new file"
    )
    audit_check = commands.add_parser(
        "audit-check", help="Offline verification, no server or token required"
    )
    audit_check.add_argument("file", type=Path)
    audit_check.add_argument(
        "--checkpoint", type=Path, help="Verify the prefix against a trusted saved head"
    )
    tasks = commands.add_parser("runs")
    tasks.add_argument("--status")
    tasks.add_argument("--limit", type=int, default=50)
    tasks.add_argument("--offset", type=int, default=0)
    for verb in ("refund", "lookup"):
        command = commands.add_parser(verb)
        command.add_argument("order")
        if verb == "refund":
            command.add_argument("--amount-cents", required=True, type=int)
        command.add_argument("--key", required=True, help="Stable request ID to reuse on retry")
        command.add_argument("--agent", default="refund-assistant")
        command.add_argument("--reason", default="Customer request")
        command.add_argument("--sandbox", action="store_true")
        command.add_argument("--model", choices=["local-v2", "remote"], default="local-v2")
        command.add_argument("--wait", action="store_true")
    for verb in ("get", "wait", "cancel", "reconcile", "replay"):
        command = commands.add_parser(verb)
        command.add_argument("run")
        if verb == "replay":
            command.add_argument("--key", required=True)
            command.add_argument("--wait", action="store_true")
            command.add_argument(
                "--fault",
                default="none",
                choices=[
                    "none",
                    "timeout_once",
                    "timeout_always",
                    "verify_mismatch",
                    "order_frozen",
                ],
            )
    trace = commands.add_parser("trace", help="Read events or follow the workspace SSE stream")
    trace.add_argument("run", nargs="?")
    trace.add_argument("--after", type=int, default=0)
    trace.add_argument("--follow", action="store_true")
    commands.add_parser("approvals")
    commands.add_parser("evidence").add_argument("approval")
    for verb in ("approve", "reject"):
        decision = commands.add_parser(verb)
        decision.add_argument("approval")
        decision.add_argument(
            "--fingerprint", required=True, help="Exact digest from reviewed evidence"
        )
        decision.add_argument("--comment", default="")
    commands.add_parser("policy")
    update = commands.add_parser("policy-apply", help="Apply a JSON file with revision and policy")
    update.add_argument("file", type=Path)
    assess = commands.add_parser("evaluate")
    assess.add_argument("--key", required=True)
    assess.add_argument("--baseline", default="local-v1")
    assess.add_argument("--candidate", default="local-v2")
    assess.add_argument("--cases", type=Path, help="JSON array of custom cases")
    assess.add_argument("--wait", action="store_true")
    commands.add_parser("report").add_argument("evaluation")
    return root


def execute(client: Blackbox, args: argparse.Namespace) -> Any:
    verb = args.action
    if verb == "whoami":
        return client.me()
    if verb == "verify":
        return client.verify_audit()
    if verb == "audit-export":
        return export_audit(client, args.file, checkpoint=args.checkpoint)
    if verb == "runs":
        return client.list_runs(status=args.status, limit=args.limit, offset=args.offset)
    if verb in ("refund", "lookup", "replay"):
        if verb == "replay":
            result = client.replay(args.run, key=args.key, fault=args.fault)
        else:
            result = client.submit(
                "payments.refund" if verb == "refund" else "orders.lookup",
                args.order,
                key=args.key,
                agent=args.agent,
                reason=args.reason,
                amount_cents=getattr(args, "amount_cents", 0),
                model=args.model,
                sandbox=args.sandbox,
            )
        return client.wait(result["id"]) if args.wait else result
    if verb == "get":
        return client.get_run(args.run)
    if verb == "wait":
        return client.wait(args.run)
    if verb == "cancel":
        return client.cancel(args.run)
    if verb == "reconcile":
        return client.reconcile(args.run)
    if verb == "trace":
        if not args.follow:
            return client.events(args.run, after=args.after)
        for event in client.stream(after=args.after):
            if not args.run or args.run == event["run_id"]:
                print(json.dumps(event, ensure_ascii=False), flush=True)
        return None
    if verb == "approvals":
        return client.approvals()
    if verb == "evidence":
        return client.evidence(args.approval)
    if verb in ("approve", "reject"):
        return client.decide(
            args.approval, verb, fingerprint=args.fingerprint, comment=args.comment
        )
    if verb == "policy":
        return client.policy()
    if verb == "policy-apply":
        body = json.loads(args.file.read_text(encoding="utf-8"))
        return client.update_policy(body["policy"], revision=body["revision"])
    if verb == "evaluate":
        cases = json.loads(args.cases.read_text(encoding="utf-8")) if args.cases else None
        job = client.evaluate(
            key=args.key, baseline=args.baseline, candidate=args.candidate, cases=cases
        )
        deadline = time.monotonic() + 180
        while args.wait and job["status"] in ("running", "queued"):
            if time.monotonic() > deadline:
                raise TimeoutError("Evaluation still active: " + job["id"])
            time.sleep(0.5)
            job = client.evaluation(job["id"])
        return job
    if verb == "report":
        return client.evaluation(args.evaluation)
    raise ValueError("Unknown command")


def main() -> int:
    args = arguments().parse_args()
    try:
        if args.action == "audit-check":
            result = verify_export(args.file, checkpoint=args.checkpoint)
        else:
            client = Blackbox(
                args.url, token=None if args.demo else os.environ.get("BB_TOKEN"), demo=args.demo
            )
            result = execute(client, args)
        if result is not None:
            print(json.dumps(result, ensure_ascii=False, indent=None if args.compact else 2))
        if isinstance(result, dict) and (
            result.get("valid") is False
            or result.get("status")
            in (
                "failed",
                "blocked",
                "cancelled",
                "expired",
                "rejected",
                "needs_reconciliation",
            )
        ):
            return 3
        return 0
    except AuditIntegrityError as exc:
        print(json.dumps({"valid": False, "code": exc.code, "first_invalid": exc.sequence}))
        return 3
    except KeyboardInterrupt:
        return 130
    except BlackboxError as exc:
        print(
            json.dumps(
                {
                    "code": exc.code,
                    "status": exc.status,
                    "message": str(exc),
                    "request_id": exc.request_id,
                }
            ),
            file=sys.stderr,
        )
        return 1
    except (ValueError, OSError, KeyError, TypeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
