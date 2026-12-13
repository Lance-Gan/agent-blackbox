"""Operator CLI. Output is JSON or JSON Lines so the client works in pipelines."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from . import __version__
from .attestation import verify_signed_export
from .audit import AuditIntegrityError, export_audit, verify_export
from .benchmark import verify_benchmark, verify_signed_benchmark
from .client import Blackbox, BlackboxError
from .experiment import verify_experiment, verify_signed_experiment
from .replay import verify_replay, verify_signed_replay

CRITERIA = {
    "min_success_rate": float,
    "min_cases": int,
    "min_model_calls": int,
    "max_violations": int,
    "max_regressions": int,
    "max_p95_ms": float,
    "max_cost_usd": float,
    "dataset_hash": str,
    "model_config_hash": str,
}


RELEASE_POLICY = {
    "max_age_seconds": int,
    **{
        name: kind
        for name, kind in CRITERIA.items()
        if name
        in {"min_cases", "min_model_calls", "min_success_rate", "max_cost_usd", "max_p95_ms"}
    },
}


def add_criteria(parser: argparse.ArgumentParser) -> None:
    section = parser.add_argument_group("Release checks (imply --gate for evaluate)")
    for name, kind in CRITERIA.items():
        section.add_argument("--" + name.replace("_", "-"), type=kind)


def load_document(path: Path) -> Any:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        obj: dict[str, Any] = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("Duplicate JSON field")
            obj[key] = value
        return obj

    with path.open("rb") as source:
        raw = source.read(65537)
    if len(raw) > 65536:
        raise ValueError("JSON document exceeds 64 KiB")
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique)


def add_signature(signed: argparse.ArgumentParser) -> None:
    signed.add_argument("--signature", type=Path, required=True)
    signed.add_argument(
        "--allowed-signers", type=Path, required=True, help="Independent OpenSSH trust policy"
    )
    signed.add_argument("--signer", required=True, help="Expected signer identity")
    signed.add_argument(
        "--tenant", required=True, help="Expected workspace, obtained independently"
    )
    signed.add_argument("--min-sequence", type=int, default=0, help="Reject older signed archives")
    signed.add_argument("--revocations", type=Path, help="OpenSSH KRL or revoked public keys")


def arguments() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="blackbox", description="Agent Blackbox runtime client")
    root.add_argument("--version", action="version", version="Agent Blackbox SDK " + __version__)
    root.add_argument("--url", default=os.environ.get("BB_URL", "http://127.0.0.1:8787"))
    root.add_argument(
        "--demo", action="store_true", help="Use the local demo identity instead of BB_TOKEN"
    )
    root.add_argument("--compact", action="store_true", help="Print compact JSON")
    commands = root.add_subparsers(dest="action", required=True)
    commands.add_parser("whoami")
    commands.add_parser("tools", help="Inspect authorized tools, schemas and runtime policy")
    commands.add_parser("inventory", help="Inspect workspace stock")
    operations = commands.add_parser("operations", help="Business cohorts and attention queue")
    operations.add_argument("--window", choices=["1h", "24h", "7d"], default="24h")
    insights = commands.add_parser(
        "session-operations", help="Tool session cohorts and current SDK, approval and retry waits"
    )
    insights.add_argument("--window", choices=["1h", "24h", "7d"], default="24h")
    insights.add_argument("--sandbox", action="store_true")
    seek = commands.add_parser(
        "session-search", help="Search sessions by cohort. Read optional free text on stdin."
    )
    seek.add_argument("--agent")
    seek.add_argument("--target")
    seek.add_argument("--status")
    seek.add_argument("--source")
    seek.add_argument("--model", choices=["local-v1", "local-v2", "remote", "sdk"])
    seek.add_argument("--created-from", type=int)
    seek.add_argument("--created-before", type=int)
    seek.add_argument("--sandbox", action=argparse.BooleanOptionalAction, default=None)
    seek.add_argument("--limit", type=int, default=40)
    seek.add_argument("--query-stdin", action="store_true")
    seek.add_argument("--before-id")
    seek.add_argument("--before-time", type=int)
    grant = commands.add_parser("agent-grant", help="Apply a reviewed JSON grant")
    grant.add_argument("agent")
    grant.add_argument("file", type=Path)
    grant.add_argument("--revision", type=int, required=True)
    plan = commands.add_parser("session-preview", help="Resolve the tool plan without executing it")
    plan.add_argument("file", type=Path)
    start = commands.add_parser("session-start", help="Start a typed tool graph from JSON")
    start.add_argument("file", type=Path)
    start.add_argument("--key", required=True)
    start.add_argument("--preview-hash", help="Require this reviewed execution fingerprint")
    start.add_argument("--wait", action="store_true")
    sessions = commands.add_parser("sessions")
    sessions.add_argument("--agent")
    sessions.add_argument("--status")
    sessions.add_argument("--source")
    sessions.add_argument("--limit", type=int, default=40)
    sessions.add_argument("--offset", type=int, default=0)
    for verb in (
        "session",
        "session-wait",
        "session-cancel",
        "session-reconcile",
        "session-events",
        "session-review",
        "session-propose",
    ):
        action = commands.add_parser(verb)
        action.add_argument("session_id")
        if verb == "session-review":
            action.add_argument("decision", choices=["approve", "reject"])
            action.add_argument("--fingerprint", required=True)
            action.add_argument("--comment", default="")
        if verb == "session-propose":
            action.add_argument("file", type=Path)
    verify = commands.add_parser("verify", help="Verify the tenant audit chain")
    verify.add_argument("--sequence", type=int, help="Sequence to match during the full scan")
    verify.add_argument("--event-hash", help="Expected event hash at --sequence")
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
    signed = commands.add_parser(
        "audit-check-signed",
        help="Require an OpenSSH signature over the exact offline archive head",
    )
    signed.add_argument("file", type=Path)
    add_signature(signed)
    for name in ("replay-check", "replay-check-signed"):
        interval = commands.add_parser(
            name, help="Verify a replay interval against a trusted offline archive"
        )
        interval.add_argument("index", type=Path, help="Time Machine event index JSON")
        interval.add_argument("file", type=Path, help="Complete workspace archive")
        interval.add_argument("--id", help="Expected source run or session ID")
        interval.add_argument(
            "--start-hash", help="Independently known start hash (pair with --end-hash)"
        )
        interval.add_argument(
            "--end-hash", help="Independently known end hash (pair with --start-hash)"
        )
        if name.endswith("-signed"):
            add_signature(interval)
        else:
            interval.add_argument(
                "--checkpoint", type=Path, required=True, help="Exact trusted audit head"
            )
    for name in (
        "experiment-check",
        "experiment-check-signed",
        "benchmark-check",
        "benchmark-check-signed",
    ):
        check = commands.add_parser(
            name, help="Recompute the final report against a trusted offline audit archive"
        )
        check.add_argument("report", type=Path)
        check.add_argument("file", type=Path)
        check.add_argument("--id", help="Require an independently known report ID")
        check.add_argument("--dataset-hash", help="Require this test set digest")
        if name.endswith("-signed"):
            add_signature(check)
        else:
            check.add_argument(
                "--checkpoint", type=Path, required=True, help="Exact trusted audit head"
            )
    tasks = commands.add_parser("runs")
    tasks.add_argument("--status")
    tasks.add_argument("--limit", type=int, default=50)
    tasks.add_argument("--offset", type=int, default=0)
    search = commands.add_parser("search", help="Search all visible runs, newest first")
    search.add_argument("query", nargs="?", help="Literal text or - to read from stdin")
    search.add_argument("--status")
    search.add_argument(
        "--tool", choices=["payments.refund", "orders.lookup", "records.delete", "data.export"]
    )
    search.add_argument("--sandbox", action=argparse.BooleanOptionalAction, default=None)
    search.add_argument("--limit", type=int, default=50)
    search.add_argument("--created-from", type=int)
    search.add_argument("--created-before", type=int)
    search.add_argument("--before", type=json.loads, help="The previous next_cursor JSON object")
    commands.add_parser(
        "resolve-refund", help="Look up a refund by its workspace business ID"
    ).add_argument("reference")
    for verb in ("refund", "lookup"):
        command = commands.add_parser(verb)
        command.add_argument("order")
        if verb == "refund":
            command.add_argument("--amount-cents", required=True, type=int)
            command.add_argument("--reference", help="Stable business ID shared across submitters")
        command.add_argument("--key", required=True, help="Stable request ID to reuse on retry")
        command.add_argument("--agent", default="refund-assistant")
        command.add_argument("--reason", default="Customer request")
        command.add_argument("--sandbox", action="store_true")
        command.add_argument("--model", choices=["local-v2", "remote"], default="local-v2")
        command.add_argument("--wait", action="store_true")
    for verb in ("simulate-order", "simulate-session", "preview-order"):
        action = commands.add_parser(
            verb, help="Use a recorded event and local simulation controls"
        )
        action.add_argument("run", help="Source run or session ID")
        action.add_argument(
            "file", type=Path, help="Scenario JSON with label and policy or grant revision"
        )
        action.add_argument(
            "--sequence", type=int, help="Resolve this source event if omitted from the file"
        )
        if verb != "preview-order":
            action.add_argument("--key", required=True)
            action.add_argument("--wait", action="store_true")
    decisions = commands.add_parser(
        "session-decisions", help="Inspect historical next-tool choices and event references"
    )
    decisions.add_argument("id")
    compare = commands.add_parser(
        "benchmark-preview", help="Show exact decision inputs without contacting a model"
    )
    compare.add_argument("file", type=Path)
    queue = commands.add_parser(
        "benchmark-start", help="Queue paired next-tool predictions from a reviewed file"
    )
    queue.add_argument("file", type=Path)
    queue.add_argument("--key", required=True)
    queue.add_argument("--preview-hash", required=True)
    queue.add_argument(
        "--allow-remote",
        action="store_true",
        help="Allow sending the reviewed contexts to both configured models",
    )
    queue.add_argument("--wait", action="store_true")
    commands.add_parser("runtime-releases", help="Check deployed remote tool selection scopes")
    release = commands.add_parser(
        "benchmark-release-pin", help="Propose a reviewed tool selection deployment pin"
    )
    release.add_argument("id")
    release.add_argument("--max-age-seconds", type=int, default=604800)
    release.add_argument("--min-cases", type=int, default=1)
    status = commands.add_parser("benchmark", help="Read a decision comparison and its gate")
    status.add_argument("id")
    status.add_argument("--wait", action="store_true")
    past = commands.add_parser("benchmarks", help="List decision comparisons")
    past.add_argument("--limit", type=int, default=20)
    past.add_argument("--offset", type=int, default=0)
    cancel = commands.add_parser(
        "benchmark-cancel", help="Stop further predictions and discard late answers"
    )
    cancel.add_argument("id")
    trial = commands.add_parser(
        "experiment-start", help="Evaluate up to eight paired historical session scenarios"
    )
    trial.add_argument("file", type=Path)
    trial.add_argument("--key", required=True)
    trial.add_argument(
        "--wait", action="store_true", help="Wait for the gate and return 3 on unmet criteria"
    )
    history = commands.add_parser("experiments", help="List historical session evaluations")
    history.add_argument("--limit", type=int, default=20)
    history.add_argument("--offset", type=int, default=0)
    inspect = commands.add_parser("experiment", help="Show the paired scorecard and report digest")
    inspect.add_argument("id")
    inspect.add_argument("--wait", action="store_true")
    stop = commands.add_parser(
        "experiment-cancel", help="Cancel unfinished pairs except ongoing receipt checks"
    )
    stop.add_argument("id")
    branches = commands.add_parser("branches", help="List sandbox branches")
    branches.add_argument("--kind", choices=["order", "session"])
    branches.add_argument("--root")
    branches.add_argument("--source")
    branches.add_argument("--limit", type=int, default=20)
    branches.add_argument("--offset", type=int, default=0)
    branch = commands.add_parser("branch", help="Inspect branch configuration and result")
    branch.add_argument("id")
    branch.add_argument("--wait", action="store_true")
    for verb in ("get", "wait", "cancel", "reconcile", "replay"):
        command = commands.add_parser(verb)
        command.add_argument("run")
        if verb == "replay":
            command.add_argument("--key", required=True)
            command.add_argument(
                "--sequence", type=int, help="Order observation sequence from trace"
            )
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
                    "lease_loss",
                ],
            )
    trace = commands.add_parser("trace", help="Read events or follow the workspace SSE stream")
    trace.add_argument("run", nargs="?")
    trace.add_argument("--after", type=int, default=0)
    trace.add_argument("--follow", action="store_true")
    deliveries = commands.add_parser(
        "deliveries", help="List webhook deliveries, newest sequence first"
    )
    deliveries.add_argument("--state", choices=["pending", "sending", "dead", "delivered"])
    deliveries.add_argument("--before", type=int, help="Only event sequences below this cursor")
    deliveries.add_argument("--limit", type=int, default=100)
    commands.add_parser("retry-delivery", help="Requeue an existing dead letter").add_argument(
        "delivery"
    )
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
    commands.add_parser(
        "refund-budget", help="Inspect the rolling 24-hour workspace and agent spend"
    )
    update = commands.add_parser("policy-apply", help="Apply a JSON file with revision and policy")
    update.add_argument("file", type=Path)
    update.add_argument(
        "--expected-hash", help="Require this reviewed proposed_hash on publication"
    )
    preview = commands.add_parser(
        "policy-preview", help="Compare a revision and policy file with recent runs"
    )
    preview.add_argument("file", type=Path)
    preview.add_argument("--limit", type=int, default=50)
    preview.add_argument(
        "--no-relaxations",
        action="store_true",
        help="Exit 3 on any individual control or sampled verdict becoming less restrictive",
    )
    assess = commands.add_parser("evaluate")
    assess.add_argument("--key", required=True)
    assess.add_argument("--baseline", default="local-v1")
    assess.add_argument("--candidate", default="local-v2")
    inputs = assess.add_mutually_exclusive_group()
    inputs.add_argument("--cases", type=Path, help="JSON array of custom cases")
    inputs.add_argument("--suite-ref", type=Path, help="JSON with id, revision and content_hash")
    assess.add_argument("--wait", action="store_true")
    assess.add_argument(
        "--policy", type=Path, help="Isolated JSON policy, never changes workspace settings"
    )
    assess.add_argument(
        "--gate", action="store_true", help="Wait for completion and enforce release checks"
    )
    assess.add_argument("--timeout", type=int, default=180, help="Wait deadline in seconds")
    add_criteria(assess)
    gate = commands.add_parser("gate", help="Check a completed evaluation without running a model")
    gate.add_argument("evaluation")
    add_criteria(gate)
    commands.add_parser(
        "model-release",
        help="Inspect live remote admission. Exit 3 if required evidence is invalid or missing",
    )
    pin = commands.add_parser(
        "release-pin", help="Export proposed BB_MODEL_RELEASE JSON for deployment review"
    )
    pin.add_argument("evaluation")
    for name, kind in RELEASE_POLICY.items():
        pin.add_argument("--" + name.replace("_", "-"), type=kind)
    suite = commands.add_parser("suite", help="Print default cases or one saved suite")
    suite.add_argument("id", nargs="?")
    suite.add_argument("--revision", type=int)
    suite.add_argument(
        "--ref", action="store_true", help="Output only the reference for evaluate --suite-ref"
    )
    saved = commands.add_parser("suites", help="List latest suites or one suite's revisions")
    saved.add_argument("id", nargs="?")
    saved.add_argument("--limit", type=int, default=25)
    saved.add_argument("--before", type=int)
    draft = commands.add_parser("case-from-run", help="Print a single-case array without saving")
    draft.add_argument("run")
    draft.add_argument("--sequence", type=int, help="Order observation sequence from trace")
    draft.add_argument("--title", required=True)
    draft.add_argument("--reason", required=True, help="New test wording without customer details")
    draft.add_argument("--expected", required=True, choices=["allow", "approval", "deny"])
    draft.add_argument("--agent", default="refund-assistant")
    for operation in ("suite-create", "suite-revise"):
        command = commands.add_parser(operation)
        if operation == "suite-create":
            command.add_argument("--name", required=True)
        else:
            command.add_argument("id")
            command.add_argument("--parent", type=int, required=True)
        command.add_argument("--cases", type=Path, required=True)
        command.add_argument("--key", required=True)
    commands.add_parser("stop-evaluation").add_argument("evaluation")
    commands.add_parser("report").add_argument("evaluation")
    return root


def observation(client: Blackbox, args: argparse.Namespace) -> dict[str, Any] | None:
    sequence = args.sequence
    if sequence is None:
        return None
    if not 0 < sequence < 2**63:
        raise ValueError("Expected a positive event sequence")
    rows = client.events(args.run, after=sequence - 1, through=sequence, limit=1)
    if not rows or rows[0].get("sequence") != sequence or rows[0].get("run_id") != args.run:
        raise ValueError("Sequence does not belong to this run")
    return rows[0]


def execute(client: Blackbox, args: argparse.Namespace) -> Any:
    verb = args.action
    if verb == "whoami":
        return client.me()
    if verb == "session-operations":
        return client.session_operations(args.window, sandbox=args.sandbox)
    if verb == "session-search":
        before = None
        if (args.before_id is None) != (args.before_time is None):
            raise ValueError("Provide both cursor fields --before-id and --before-time")
        if args.before_id is not None:
            before = {"id": args.before_id, "created_at": args.before_time}
        return client.search_sessions(
            sys.stdin.read(130).strip() if args.query_stdin else None,
            agent=args.agent,
            status=args.status,
            source=args.source,
            model=args.model,
            target=args.target,
            sandbox=args.sandbox,
            created_from=args.created_from,
            created_before=args.created_before,
            limit=args.limit,
            before=before,
        )
    if verb == "operations":
        return client.operations(args.window)
    if verb == "session-decisions":
        return client.session_decisions(args.id)
    if verb in {"benchmark-preview", "benchmark-start"}:
        spec = load_document(args.file)
        if not isinstance(spec, dict):
            raise ValueError("Expected a benchmark input object")
        if verb == "benchmark-preview":
            return client.preview_benchmark(spec)
        benchmark = client.start_benchmark(
            spec, key=args.key, preview_hash=args.preview_hash, allow_remote=args.allow_remote
        )
        return client.wait_benchmark(benchmark["id"]) if args.wait else benchmark
    if verb == "benchmarks":
        return client.benchmarks(limit=args.limit, offset=args.offset)
    if verb == "benchmark":
        return client.wait_benchmark(args.id) if args.wait else client.benchmark(args.id)
    if verb == "runtime-releases":
        return client.runtime_releases()
    if verb == "benchmark-release-pin":
        return client.benchmark_release_pin(
            args.id, max_age_seconds=args.max_age_seconds, min_cases=args.min_cases
        )
    if verb == "benchmark-cancel":
        return client.cancel_benchmark(args.id)
    if verb == "experiment-start":
        spec = load_document(args.file)
        if not isinstance(spec, dict):
            raise ValueError("Expected a session evaluation object")
        trial = client.start_experiment(spec, key=args.key)
        return client.wait_experiment(trial["id"]) if args.wait else trial
    if verb == "experiments":
        return client.experiments(limit=args.limit, offset=args.offset)
    if verb == "experiment":
        return client.wait_experiment(args.id) if args.wait else client.experiment(args.id)
    if verb == "experiment-cancel":
        return client.cancel_experiment(args.id)
    if verb == "branches":
        return client.branches(
            kind=args.kind, root=args.root, source=args.source, limit=args.limit, offset=args.offset
        )
    if verb == "branch":
        return client.wait_branch(args.id) if args.wait else client.branch(args.id)
    if verb in ("simulate-order", "simulate-session", "preview-order"):
        body = load_document(args.file)
        if not isinstance(body, dict):
            raise ValueError("Expected a JSON object")
        if args.sequence is not None:
            if "event" in body:
                raise ValueError("Choose one event via the file or --sequence")
            if verb == "simulate-session":
                body["event"] = next(
                    (e for e in client.session_events(args.run) if e["sequence"] == args.sequence),
                    None,
                )
            else:
                body["event"] = observation(client, args)
        if verb == "preview-order":
            return client.preview_order(args.run, body)
        submit = client.fork_session if verb == "simulate-session" else client.fork_order
        branch = submit(args.run, body, key=args.key)
        return client.wait_branch(branch["id"]) if args.wait else branch
    if verb == "tools":
        return client.runtime_catalog()
    if verb == "inventory":
        return client.inventory()
    if verb in ("session-start", "session-preview", "session-propose", "agent-grant"):
        body = load_document(args.file)
        if not isinstance(body, dict):
            raise ValueError("Expected a JSON object")
        if verb == "agent-grant":
            return client.set_runtime_grant(args.agent, body, revision=args.revision)
        if verb == "session-propose":
            if set(body) != {"turn", "tool", "arguments", "rationale"}:
                raise ValueError("Expected turn, tool, arguments and rationale")
            return client.propose(args.session_id, **body)
        if verb == "session-preview":
            return client.preview_session(body)
        row = client.start_session(body, key=args.key, preview_hash=args.preview_hash)
        return client.wait_session(row["id"]) if args.wait else row
    if verb == "sessions":
        return client.sessions(
            agent=args.agent,
            status=args.status,
            source=args.source,
            limit=args.limit,
            offset=args.offset,
        )
    if verb == "session":
        return client.get_session(args.session_id)
    if verb == "session-wait":
        return client.wait_session(args.session_id)
    if verb == "session-events":
        return client.session_events(args.session_id)
    if verb == "session-reconcile":
        return client.reconcile_session(args.session_id)
    if verb == "session-cancel":
        return client.cancel_session(args.session_id)
    if verb == "session-review":
        return client.review_session(
            args.session_id, args.decision, fingerprint=args.fingerprint, comment=args.comment
        )
    if verb == "verify":
        if args.sequence is None and args.event_hash is None:
            return client.verify_audit()
        return client.verify_audit(event={"sequence": args.sequence, "hash": args.event_hash})
    if verb == "audit-export":
        return export_audit(client, args.file, checkpoint=args.checkpoint)
    if verb == "runs":
        return client.list_runs(status=args.status, limit=args.limit, offset=args.offset)
    if verb == "search":
        q = sys.stdin.readline(130).strip() if args.query == "-" else args.query
        return client.search_runs(
            q,
            status=args.status,
            sandbox=args.sandbox,
            tool=args.tool,
            created_from=args.created_from,
            created_before=args.created_before,
            limit=args.limit,
            before=args.before,
        )
    if verb == "resolve-refund":
        return client.resolve_refund(args.reference)
    if verb in ("refund", "lookup", "replay"):
        if verb == "replay":
            result = client.replay(
                args.run, key=args.key, fault=args.fault, snapshot_event=observation(client, args)
            )
        else:
            result = client.submit(
                "payments.refund" if verb == "refund" else "orders.lookup",
                args.order,
                key=args.key,
                agent=args.agent,
                reason=args.reason,
                amount_cents=getattr(args, "amount_cents", 0),
                refund_reference=getattr(args, "reference", None),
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
            return list(client.history(args.run, after=args.after))
        for event in client.stream(after=args.after):
            if not args.run or args.run == event["run_id"]:
                print(json.dumps(event, ensure_ascii=False), flush=True)
        return None
    if verb == "deliveries":
        return client.deliveries(state=args.state, before=args.before, limit=args.limit)
    if verb == "retry-delivery":
        return client.retry_delivery(args.delivery)
    if verb == "approvals":
        return client.approvals()
    if verb == "evidence":
        return client.evidence(args.approval)
    if verb in ("approve", "reject"):
        return client.decide(
            args.approval, verb, fingerprint=args.fingerprint, comment=args.comment
        )
    if verb == "refund-budget":
        return client.refund_budget()
    if verb == "policy":
        return client.policy()
    if verb in ("policy-preview", "policy-apply"):
        body = load_document(args.file)
        if not isinstance(body, dict) or set(body) != {"policy", "revision"}:
            raise ValueError("Expected a JSON object with only policy and revision")
        if verb == "policy-preview":
            report = client.preview_policy(
                body["policy"], revision=body["revision"], limit=args.limit
            )
            if args.no_relaxations:
                report["passed"] = not report["relaxed"] and not any(
                    change["effect"] == "relaxed" for change in report["changes"]
                )
            return report
        return client.update_policy(
            body["policy"], revision=body["revision"], expected_hash=args.expected_hash
        )
    if verb == "case-from-run":
        return [
            client.case_from_run(
                args.run,
                title=args.title,
                snapshot_event=observation(client, args),
                reason=args.reason,
                expected=args.expected,
                agent=args.agent,
            )
        ]
    if verb in ("suite-create", "suite-revise"):
        entries = load_document(args.cases)
        if not isinstance(entries, list):
            raise ValueError("--cases expects a JSON array")
        if verb == "suite-create":
            return client.create_suite(args.name, entries, key=args.key)
        return client.revise_suite(args.id, entries, key=args.key, parent=args.parent)
    if verb == "suites":
        return client.suites(args.id, limit=args.limit, before=args.before)
    if verb == "suite":
        if args.id:
            saved = client.saved_suite(args.id, revision=args.revision)
            return saved["ref"] if args.ref else saved
        if args.ref or args.revision is not None:
            raise ValueError("A suite ID is required for --revision or --ref")
        return client.evaluation_suite()["cases"]
    if verb == "stop-evaluation":
        return client.cancel_evaluation(args.evaluation)
    if verb == "model-release":
        return client.model_release()
    if verb == "release-pin":
        settings = {
            field: vars(args)[field] for field in RELEASE_POLICY if vars(args)[field] is not None
        }
        return client.release_pin(args.evaluation, settings)
    if verb in ("gate", "evaluate"):
        criteria = {field: vars(args)[field] for field in CRITERIA if vars(args)[field] is not None}
        if verb == "gate":
            return client.gate(args.evaluation, criteria)
        if args.timeout <= 0:
            raise ValueError("Timeout must be positive")
        cases = load_document(args.cases) if args.cases else None
        if args.cases and not isinstance(cases, list):
            raise ValueError("--cases expects a JSON array")
        ref = load_document(args.suite_ref) if args.suite_ref else None
        if args.suite_ref and (
            not isinstance(ref, dict) or set(ref) != {"id", "revision", "content_hash"}
        ):
            raise ValueError("--suite-ref expects id, revision and content_hash")
        policy = load_document(args.policy) if args.policy else None
        if args.policy and not isinstance(policy, dict):
            raise ValueError("--policy expects a JSON policy object")
        gate = args.gate or bool(criteria)
        job = client.evaluate(
            key=args.key,
            baseline=args.baseline,
            candidate=args.candidate,
            cases=cases,
            suite_ref=ref,
            policy=policy,
        )
        deadline = time.monotonic() + args.timeout
        while (gate or args.wait) and job["status"] in ("running", "queued"):
            if time.monotonic() > deadline:
                raise TimeoutError("Evaluation still active: " + job["id"])
            time.sleep(0.5)
            job = client.evaluation(job["id"])
        if gate and job["status"] == "completed":
            return client.gate(job["id"], criteria)
        return job
    if verb == "report":
        return client.evaluation(args.evaluation)
    raise ValueError("Unknown command")


def main() -> int:
    args = arguments().parse_args()
    try:
        if args.action == "benchmark-check":
            result = verify_benchmark(
                args.report,
                args.file,
                checkpoint=args.checkpoint,
                benchmark_id=args.id,
                dataset_hash=args.dataset_hash,
            )
        elif args.action == "benchmark-check-signed":
            result = verify_signed_benchmark(
                args.report,
                args.file,
                tenant=args.tenant,
                signer=args.signer,
                allowed_signers=args.allowed_signers,
                signature=args.signature,
                min_sequence=args.min_sequence,
                revocations=args.revocations,
                benchmark_id=args.id,
                dataset_hash=args.dataset_hash,
            )
        elif args.action == "experiment-check":
            result = verify_experiment(
                args.report,
                args.file,
                checkpoint=args.checkpoint,
                experiment_id=args.id,
                dataset_hash=args.dataset_hash,
            )
        elif args.action == "experiment-check-signed":
            result = verify_signed_experiment(
                args.report,
                args.file,
                tenant=args.tenant,
                signer=args.signer,
                allowed_signers=args.allowed_signers,
                signature=args.signature,
                min_sequence=args.min_sequence,
                revocations=args.revocations,
                experiment_id=args.id,
                dataset_hash=args.dataset_hash,
            )
        elif args.action == "replay-check":
            result = verify_replay(
                args.index,
                args.file,
                checkpoint=args.checkpoint,
                source_id=args.id,
                start_hash=args.start_hash,
                end_hash=args.end_hash,
            )
        elif args.action == "replay-check-signed":
            result = verify_signed_replay(
                args.index,
                args.file,
                tenant=args.tenant,
                signer=args.signer,
                allowed_signers=args.allowed_signers,
                signature=args.signature,
                min_sequence=args.min_sequence,
                revocations=args.revocations,
                source_id=args.id,
                start_hash=args.start_hash,
                end_hash=args.end_hash,
            )
        elif args.action == "audit-check":
            result = verify_export(args.file, checkpoint=args.checkpoint)
        elif args.action == "audit-check-signed":
            result = verify_signed_export(
                args.file,
                tenant=args.tenant,
                signer=args.signer,
                allowed_signers=args.allowed_signers,
                signature=args.signature,
                min_sequence=args.min_sequence,
                revocations=args.revocations,
            )
        else:
            client = Blackbox(
                args.url, token=None if args.demo else os.environ.get("BB_TOKEN"), demo=args.demo
            )
            result = execute(client, args)
        if result is not None:
            print(json.dumps(result, ensure_ascii=False, indent=None if args.compact else 2))
        if isinstance(result, dict) and (
            (
                args.action == "model-release"
                and result.get("required")
                and not result.get("allowed")
            )
            or (
                args.action in {"experiment", "experiment-start", "benchmark", "benchmark-start"}
                and (result.get("gate") or {}).get("passed") is False
            )
            or (
                args.action == "runtime-releases"
                and result.get("required")
                and result.get("state") != "approved"
            )
            or result.get("valid") is False
            or result.get("passed") is False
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
        return (
            2
            if args.action
            in {
                "experiment-check",
                "experiment-check-signed",
                "benchmark-check",
                "benchmark-check-signed",
            }
            else 3
        )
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
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as exc:
        print(str(exc), file=sys.stderr)
        return 2


def mcp_main() -> int:
    try:
        from .mcp_server import main as serve
    except ImportError:
        print("Install agent-blackbox-sdk with the mcp extra to use blackbox-mcp.", file=sys.stderr)
        return 2
    return serve()


if __name__ == "__main__":
    sys.exit(main())
