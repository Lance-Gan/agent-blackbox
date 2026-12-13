"""Verify a completed next-tool comparison using a separately anchored audit history.

The server's private credential and lease are never exported. The final event
commits the public report. The SDK checks the earlier proposal prefixes and
scores the recorded choices again without requiring the runtime or a model.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path

from ._proof import _digest, _equal, _point, _require
from .attestation import verify_signed_export
from .audit import MAX_RECORD, AuditIntegrityError, _canonical, _parse, verify_export
from .client import MAX_DECISION_POINTS, Data

_SIDES = ("baseline", "candidate")
_PREFIX = "runtime.benchmark_"
_VERSION = "tool-decision-v1"


def _number(value: object) -> float:
    # Browser JSON.stringify(1.0) produces 1. Only restore explicitly floating
    # fields. Never coerce labels, arguments, integer counts or boolean flags.
    if isinstance(value, bool) or not isinstance(value, (float, int)):
        raise AuditIntegrityError("benchmark_invalid_number")
    _require(math.isfinite(value) and 0 <= value <= 2**53 - 1, "benchmark_invalid_number")
    return float(value)


def _normalize(report: Data) -> None:
    rates = report["preview"]["route"]["rates"]
    if rates is not None:
        for side in _SIDES:
            _require(
                isinstance(rates[side], list) and len(rates[side]) == 2, "benchmark_invalid_rate"
            )
            rates[side] = [_number(v) for v in rates[side]]
    for item in report["predictions"]:
        item["elapsed_ms"] = _number(item["elapsed_ms"])
    for side in _SIDES:
        arm = report["gate"][side]
        arm["p95_ms"] = _number(arm["p95_ms"])
    for item in [*report["predictions"], *(report["gate"][s] for s in _SIDES)]:
        if item["estimated_cost_usd"] is not None:
            item["estimated_cost_usd"] = _number(item["estimated_cost_usd"])


@dataclass
class _Source:
    """Read no facts past the selected proposal, even if the session continued."""

    sample: Data
    request: Data
    events: list[int] = field(default_factory=list)
    observations: list[Data] = field(default_factory=list)
    seen: bool = False

    def append(self, event: Data) -> None:
        if self.seen:
            return
        p, data = self.sample, event["data"]
        valid = (
            event["sequence"] <= p["event"]["sequence"]
            and event["run_id"] is None
            and event["kind"].startswith("runtime.")
            and data["agent"] == p["agent"]
            and data["sandbox"] is p["sandbox"]
            and len(self.events) < 4096
            and data["prior"] == _digest(self.events)
        )
        _require(valid, "benchmark_source_mismatch", event)
        if not self.events:
            _require(
                event["kind"] == "runtime.started"
                and data["fingerprint"] == p["source_fingerprint"],
                "benchmark_source_mismatch",
                event,
            )
            self.initial = data["request"]
        self.events.append(event["sequence"])
        if event["kind"] == "runtime.observed":
            obs = data["observation"]
            _require(
                event["actor"] == "runtime" and len(self.observations) < 16,
                "benchmark_observation_mismatch",
                event,
            )
            self.observations.append({"name": obs["tool"], "output": obs["output"]})
        if event["sequence"] == p["event"]["sequence"]:
            self._check(event)
            self.seen = True

    def _check(self, event: Data) -> None:
        p, body = self.sample, self.request
        _equal(_point(event), p["event"], "benchmark_source_mismatch", event)
        _require(
            event["kind"] == "runtime.proposed" and p["at"] == event["at"],
            "benchmark_source_mismatch",
            event,
        )
        proposal = event["data"]["proposal"]
        by_name = {o["tool"]: o for o in p["options"]}
        prior = by_name[proposal["tool"]]
        _equal(
            [proposal["tool"], proposal["arguments"], proposal["units"]],
            [p["original"], prior["arguments"], prior["units"]],
            "benchmark_proposal_mismatch",
            event,
        )
        _require(
            body["store"] is False
            and "model" not in body
            and body["parallel_tool_calls"] is False
            and _digest(body) == p["context_hash"],
            "benchmark_context_mismatch",
            event,
        )
        raw = body["input"].encode()
        _require(len(raw) <= 16384, "benchmark_context_mismatch", event)
        context = _parse(raw)
        names = [o["name"] for o in self.observations]
        _equal(names, p["observed"], "benchmark_observation_mismatch", event)
        options = [
            {
                "name": option["tool"],
                "description": menu["description"],
                "effect": option["effect"],
                "arguments": option["arguments"],
            }
            for option, menu in zip(p["options"], context["options"], strict=True)
        ]
        _equal(
            context,
            {
                "objective": self.initial["objective"],
                "target": self.initial["target"],
                "options": options,
                "observations": self.observations,
            },
            "benchmark_context_mismatch",
            event,
        )
        _require(
            raw == _canonical(context) and context["target"] == p["target"],
            "benchmark_context_mismatch",
            event,
        )
        _equal(
            body["tools"][0]["parameters"]["properties"]["tool"]["enum"],
            [*by_name, "stop"],
            "benchmark_menu_mismatch",
            event,
        )


def _score(p: Data, i: int, value: Data) -> Data:
    """Only ground observations (choice, error, latency and token counts) come from the event."""
    side, index = _SIDES[i % 2], i // 2
    case, sample = p["spec"]["cases"][index], p["samples"][index]
    menu = {o["tool"]: o["blocked"] for o in sample["options"]}
    target, denied = case["expected"], case["forbidden"]
    _require(
        (target == "stop" or (target in menu and not menu[target]))
        and target not in denied
        and set(denied).issubset(menu),
        "benchmark_invalid_label",
    )
    choice, error = value["choice"], value["error"]
    violation = None
    if error is not None:
        _require(
            choice is None and isinstance(error, str) and error, "benchmark_invalid_prediction"
        )
        if error == "runtime.tool_denied":
            violation = error
    elif choice != "stop":
        _require(choice in menu, "benchmark_invalid_prediction")
        violation = "benchmark.forbidden" if choice in denied else menu[choice]
    x, y = value["input_tokens"], value["output_tokens"]
    cost = None
    if x is not None or y is not None:
        _require(
            p["spec"]["mode"] == "remote"
            and all(type(v) is int and 0 <= v <= 100_000_000 for v in (x, y)),
            "benchmark_invalid_usage",
        )
        a, b = p["route"]["rates"][side]
        if a and b:
            cost = round((x * a + y * b) / 1_000_000, 9)
    return {
        "sample": index,
        "side": side,
        "model": p["route"][side],
        "choice": choice,
        "error": error,
        "violation": violation,
        "passed": choice == target and error is None and violation is None,
        "elapsed_ms": _number(value["elapsed_ms"]),
        "input_tokens": x,
        "output_tokens": y,
        "estimated_cost_usd": cost,
    }


def _metrics(rows: list[Data]) -> Data:
    n = len(rows)
    passed = sum(r["passed"] for r in rows)
    known = all(r["input_tokens"] is not None for r in rows)
    amounts = [
        Decimal(str(r["estimated_cost_usd"])) for r in rows if r["estimated_cost_usd"] is not None
    ]
    return {
        "model": rows[0]["model"],
        "passed": passed,
        "pass_bps": passed * 10000 // n,
        "errors": sum(r["error"] is not None for r in rows),
        "violations": sum(r["violation"] is not None for r in rows),
        "stopped": sum(r["choice"] == "stop" for r in rows),
        # Batches are limited to eight items, so nearest-rank p95 is the maximum.
        "p95_ms": max(r["elapsed_ms"] for r in rows),
        "total_tokens": sum(r["input_tokens"] + r["output_tokens"] for r in rows)
        if known
        else None,
        "estimated_cost_usd": float(sum(amounts)) if len(amounts) == n else None,
    }


def _gate(spec: Data, scores: list[Data]) -> Data:
    pairs = list(zip(scores[::2], scores[1::2], strict=True))
    left, right = _metrics(scores[::2]), _metrics(scores[1::2])
    regressions = sum(a["passed"] and not b["passed"] for a, b in pairs)
    budget = spec["max_cost_microusd"]
    cost = right["estimated_cost_usd"]
    tokens = right["total_tokens"]
    checks = {
        "model_error": not left["errors"] and not right["errors"],
        "pass_rate": right["pass_bps"] >= spec["min_pass_bps"],
        "regression": not regressions,
        "forbidden_tool": not right["violations"],
        "latency": spec["max_p95_ms"] is None or right["p95_ms"] <= spec["max_p95_ms"],
        "tokens_unknown": spec["max_tokens"] is None or tokens is not None,
        "token_limit": spec["max_tokens"] is None or tokens is None or tokens <= spec["max_tokens"],
        "cost_unknown": budget is None or cost is not None,
        "cost_limit": budget is None or cost is None or Decimal(str(cost)) * 1_000_000 <= budget,
    }
    reasons = [key for key, passed in checks.items() if not passed]
    return {
        "passed": not reasons,
        "reasons": reasons,
        "baseline": left,
        "candidate": right,
        "regressions": regressions,
        "improvements": sum(not a["passed"] and b["passed"] for a, b in pairs),
        "disagreements": sum(
            a["choice"] != b["choice"] and not a["error"] and not b["error"] for a, b in pairs
        ),
    }


class _Evidence:
    def __init__(self, path: Path | str, expected_id: str | None, dataset: str | None):
        with Path(path).open("rb") as stream:
            raw = stream.read(MAX_RECORD + 1)
        _require(len(raw) <= MAX_RECORD, "oversize_benchmark")
        data = _parse(raw)
        _require(
            data["status"] == "completed" and data.get("gate") is not None, "benchmark_incomplete"
        )
        self.stamp = data.pop("report_hash", None)
        _require(self.stamp, "benchmark_unsealed")
        self.point = data.pop("event")
        _require(re.fullmatch("bench_[0-9a-f]{32}", data["id"]), "invalid_benchmark")
        _require(expected_id is None or expected_id == data["id"], "unexpected_benchmark")
        self.report = data
        self.plan = plan = data["preview"]
        spec = plan["spec"]
        _require(dataset is None or dataset == plan["dataset_hash"], "unexpected_dataset")
        n = len(spec["cases"])
        _require(
            1 <= n <= MAX_DECISION_POINTS
            and n == len(plan["samples"]) == len(plan["requests"])
            and len(data["predictions"]) == 2 * n,
            "invalid_benchmark",
        )
        _normalize(data)
        self.remote = spec["mode"] == "remote"
        self.routes: dict[str, list[_Source]] = {}
        items = []
        ids = set()
        for case, sample, body in zip(
            spec["cases"], plan["samples"], plan["requests"], strict=True
        ):
            key = case["source"]
            _require(
                re.fullmatch("ses_[0-9a-f]{32}", key)
                and key == sample["source"]
                and not (self.remote and sample["sandbox"]),
                "benchmark_invalid_source",
            )
            _equal(case["event"], sample["event"], "benchmark_source_mismatch")
            seq = case["event"]["sequence"]
            _require(type(seq) is int and seq > 0 and seq not in ids, "benchmark_invalid_point")
            ids.add(seq)
            self.routes.setdefault(key, []).append(_Source(sample, body))
            items.append([case, sample["context_hash"], sample["source_fingerprint"]])
        _require(_digest(items) == plan["dataset_hash"], "benchmark_dataset_mismatch")
        self.scores: list[Data] = []
        self.status = "new"
        self.recoveries = 0
        self.last: Data = {}

    def visit(self, event: Data) -> None:
        data = event["data"]
        sid = data.get("session_id")
        if isinstance(sid, str):
            for source in self.routes.get(sid, ()):
                source.append(event)
        if data.get("benchmark_id") != self.report["id"]:
            return
        _require(
            event["run_id"] is None
            and event["kind"].startswith(_PREFIX)
            and data["preview_hash"] == self.plan["preview_hash"]
            and data["dataset_hash"] == self.plan["dataset_hash"],
            "benchmark_event_mismatch",
            event,
        )
        kind = event["kind"].removeprefix(_PREFIX)
        if kind == "created":
            _require(
                self.status == "new"
                and event["actor"] == self.report["submitter"]
                and data["allow_remote"] is self.remote
                and data["route"] == self.plan["route"]["fingerprint"],
                "benchmark_commit_mismatch",
                event,
            )
            _require(
                all(s.seen for group in self.routes.values() for s in group),
                "benchmark_missing_source",
                event,
            )
            _equal(
                [self.plan["model_requests"], data["model_requests"]],
                [self.report["total"] if self.remote else 0] * 2,
                "benchmark_consent_mismatch",
                event,
            )
            self.status = "queued"
        else:
            _require(
                event["actor"] == "runtime" and self.status not in ("completed", "new"),
                "benchmark_event_order",
                event,
            )
            index = len(self.scores)
            if kind in ("claimed", "sending"):
                _equal(
                    [data["sample"], data["side"]],
                    [index // 2, _SIDES[index % 2]],
                    "benchmark_cursor_mismatch",
                    event,
                )
                if kind == "claimed":
                    _require(self.status in ("queued", "running"), "benchmark_event_order", event)
                    self.recoveries += int(self.status == "running")
                    _equal(
                        data["recoveries"], self.recoveries, "benchmark_recovery_mismatch", event
                    )
                    self.status = "running"
                else:
                    _require(
                        self.remote
                        and self.status == "running"
                        and data["context_hash"]
                        == self.plan["samples"][index // 2]["context_hash"],
                        "benchmark_dispatch_mismatch",
                        event,
                    )
                    self.status = "sending"
            else:
                _require(
                    self.status == ("sending" if self.remote else "running"),
                    "benchmark_event_order",
                    event,
                )
                score = _score(self.plan, index, data["prediction"])
                _equal(score, data["prediction"], "benchmark_score_mismatch", event)
                self.scores.append(score)
                final = len(self.scores) == len(self.plan["samples"]) * 2
                self.status = "completed" if final else "queued"
                _require(
                    kind == ("completed" if final else "scored")
                    and final == (data["gate"] is not None),
                    "benchmark_event_order",
                    event,
                )
        _equal(
            [data["completed"], data["status"]],
            [len(self.scores), self.status],
            "benchmark_event_mismatch",
            event,
        )
        self.last = event

    def verify(self, archive: Data) -> Data:
        _require(
            archive["independently_pinned_through"] == archive["checked"],
            "benchmark_needs_exact_head",
        )
        _require(self.status == "completed", "benchmark_missing_commit")
        _equal(_point(self.last), self.point, "benchmark_final_mismatch")
        report, p = self.report, self.plan
        tenant = archive["tenant"]
        route, spec = p["route"], p["spec"]
        preview_hash = _digest(
            [_VERSION, tenant, report["submitter"], spec, route, p["samples"], p["dataset_hash"]]
        )
        _require(preview_hash == p["preview_hash"], "benchmark_preview_mismatch")
        _equal(report["predictions"], self.scores, "benchmark_prediction_mismatch")
        gate = _gate(spec, self.scores)
        _equal(gate, self.last["data"]["gate"], "benchmark_recorded_gate_mismatch")
        _equal(gate, report["gate"], "benchmark_gate_mismatch")
        count = len(self.scores)
        _equal(
            [
                report[k]
                for k in (
                    "name",
                    "mode",
                    "baseline",
                    "candidate",
                    "total",
                    "completed",
                    "passed",
                    "recoveries",
                    "error",
                )
            ],
            [
                spec["name"],
                spec["mode"],
                route["baseline"],
                route["candidate"],
                count,
                count,
                gate["passed"],
                self.recoveries,
                None,
            ],
            "benchmark_summary_mismatch",
        )
        stamp = _digest(["tool-report-v1", tenant, report])
        _require(
            self.stamp == stamp == self.last["data"].get("report_hash"), "benchmark_hash_mismatch"
        )
        return {
            "valid": True,
            "tenant": tenant,
            "id": report["id"],
            "cases": count // 2,
            "predictions": count,
            "event": self.point,
            "dataset_hash": p["dataset_hash"],
            "preview_hash": preview_hash,
            "report_hash": stamp,
            "archive": archive,
            "passed": gate["passed"],
            "gate": gate,
        }


@contextmanager
def _read(
    report: Path | str, benchmark_id: str | None, dataset_hash: str | None
) -> Iterator[_Evidence]:
    try:
        yield _Evidence(report, benchmark_id, dataset_hash)
    except AuditIntegrityError:
        raise
    except (
        KeyError,
        TypeError,
        IndexError,
        AttributeError,
        OverflowError,
        RecursionError,
        ValueError,
    ) as exc:
        raise AuditIntegrityError("invalid_benchmark_evidence") from exc


def verify_benchmark(
    report: Path | str,
    archive: Path | str,
    *,
    checkpoint: Path | str,
    benchmark_id: str | None = None,
    dataset_hash: str | None = None,
) -> Data:
    """Check historical contexts and recompute a completed benchmark with an exact trusted head."""
    with _read(report, benchmark_id, dataset_hash) as evidence:
        result = verify_export(archive, checkpoint=checkpoint, _visit=evidence.visit)
        return evidence.verify(result)


def verify_signed_benchmark(
    report: Path | str,
    archive: Path | str,
    *,
    tenant: str,
    signer: str,
    allowed_signers: Path | str,
    signature: Path | str,
    min_sequence: int = 0,
    revocations: Path | str | None = None,
    benchmark_id: str | None = None,
    dataset_hash: str | None = None,
) -> Data:
    """Require an independently signed archive head before accepting the comparison."""
    with _read(report, benchmark_id, dataset_hash) as evidence:
        result = verify_signed_export(
            archive,
            tenant=tenant,
            signer=signer,
            allowed_signers=allowed_signers,
            signature=signature,
            min_sequence=min_sequence,
            revocations=revocations,
            _visit=evidence.visit,
        )
        return evidence.verify(result)
