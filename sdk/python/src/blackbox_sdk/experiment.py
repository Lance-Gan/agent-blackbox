"""Recompute paired experiment v1 results from a separately trusted audit stream.

The verifier intentionally uses only the standalone SDK and standard library.
The report identifies evidence to look for, never the scores or decisions to trust.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .attestation import verify_signed_export
from .audit import MAX_RECORD, AuditIntegrityError, _canonical, _parse, verify_export
from .client import Data

_SIDES = (("baseline", "local-v1"), ("candidate", "local-v2"))
_BLOCKS = {
    "runtime.stock_insufficient",
    "runtime.quantity_limit",
    "runtime.step_limit",
    "runtime.unit_limit",
    "simulation.unobserved",
}
_TERMINAL = {"succeeded", "failed", "expired", "blocked", "cancelled", "rejected"}


def _digest(value: object) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def _point(event: Data) -> Data:
    return {"sequence": event["sequence"], "hash": event["hash"]}


def _require(condition: object, code: str, event: Data | None = None) -> None:
    if not condition:
        raise AuditIntegrityError(code, event["sequence"] if event else None)


def _equal(left: object, right: object, code: str, event: Data | None = None) -> None:
    # Python considers 0 == False, which would weaken typed output assertions.
    _require(_canonical(left) == _canonical(right), code, event)


def _session(key: object) -> str:
    if not isinstance(key, str) or not re.fullmatch("ses_[0-9a-f]{32}", key):
        raise AuditIntegrityError("invalid_session_reference")
    return key


@dataclass
class _Trace:
    """Fold one source prefix or one complete child, without storing other tenant data."""

    session: str
    stop: int | None = None
    ids: list[int] = field(default_factory=list)
    start: Data = field(default_factory=dict)
    last: Data = field(default_factory=dict)
    facts: Data = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)
    proposals: list[str] = field(default_factory=list)
    pending: Data | None = None
    writing: bool = False
    simulated: Data | None = None
    spent: int = 0
    recoveries: int = 0
    retries: int = 0
    result: Data | None = None

    def append(self, event: Data) -> None:
        seq, data, kind = event["sequence"], event["data"], event["kind"]
        if self.stop is not None and seq > self.stop:
            return
        valid = (
            event["run_id"] is None
            and kind.startswith("runtime.")
            and data.get("prior") == _digest(self.ids)
            and len(self.ids) < 4096
            and (self.stop is not None or data.get("sandbox") is True)
            and (not self.last or self.last["data"]["status"] not in _TERMINAL)
        )
        _require(valid, "experiment_trace_mismatch", event)
        if not self.ids:
            _require(kind == "runtime.started", "experiment_missing_start", event)
            self.start = event
        else:
            _require(
                kind != "runtime.started" and data["agent"] == self.start["data"]["agent"],
                "experiment_trace_mismatch",
                event,
            )
        self.ids.append(seq)
        self.last = event
        self.retries += int(kind == "runtime.retrying")
        self.recoveries += int(kind == "runtime.recovered")
        if kind == "runtime.proposed":
            proposal = data["proposal"]
            _require(
                isinstance(proposal, dict)
                and isinstance(proposal["tool"], str)
                and type(proposal["units"]) is int
                and proposal["units"] > 0
                and len(self.proposals) < 16,
                "experiment_invalid_proposal",
                event,
            )
            self.proposals.append(proposal["tool"])
            self.pending = proposal
        if kind in {"runtime.simulated", "runtime.approval_requested"}:
            self.writing = True
            if kind == "runtime.simulated":
                self.simulated = data["receipt"]
            else:
                _require(self.stop is not None, "experiment_not_sandbox", event)
        if "observation" in data:
            self.observe(event)

    def observe(self, event: Data) -> None:
        data = event["data"]
        call = data["observation"]
        if not self.pending:
            raise AuditIntegrityError("experiment_missing_proposal", event["sequence"])
        _require(
            event["kind"] in {"runtime.observed", "runtime.succeeded", "runtime.blocked"}
            and event["actor"] == "runtime"
            and isinstance(call, dict)
            and isinstance(call["output"], dict)
            and call["tool"] not in self.calls,
            "experiment_invalid_observation",
            event,
        )
        _equal(
            {key: call[key] for key in self.pending},
            self.pending,
            "experiment_proposal_mismatch",
            event,
        )
        self.spent += self.pending["units"]
        self.pending = None
        _equal(data["spent"], self.spent, "experiment_spend_mismatch", event)
        self.calls.append(call["tool"])
        if not self.writing:
            self.facts[call["tool"]] = {"arguments": call["arguments"], "output": call["output"]}
        elif self.stop is None:
            _equal(self.simulated, call["output"], "experiment_receipt_mismatch", event)
        if event["kind"] == "runtime.succeeded":
            _require(
                self.start["data"]["request"]["target"] == call["tool"],
                "experiment_target_mismatch",
                event,
            )
            self.result = call["output"]

    def inputs(self, sample: Data) -> str:
        _require(self.last and self.facts, "experiment_missing_source")
        _equal(_point(self.last), sample["event"], "experiment_source_mismatch", self.last)
        request = self.start["data"]["request"]
        return _digest(
            [
                request["agent"],
                request["target"],
                request["objective"],
                request["inputs"],
                request["observations"],
                self.facts,
            ]
        )

    def compare(self, parent: _Trace, sample: Data, model: str, inputs: str, commit: Data) -> str:
        _require(self.start and self.last, "experiment_missing_child")
        data = self.start["data"]
        branch = data["branch"]
        original = parent.start["data"]
        expected = {
            **original["request"],
            "model": model,
            "max_steps": sample["max_steps"] or original["limits"]["steps"],
            "max_units": sample["max_units"] or original["limits"]["units"],
        }
        _equal(data["request"], expected, "experiment_request_mismatch", self.start)
        _require(
            parent.last["sequence"] < self.start["sequence"] < commit["sequence"]
            and self.start["actor"] == commit["actor"]
            and data["agent"] == expected["agent"]
            and branch["id"] == self.session
            and branch["kind"] == "session"
            and branch["model"] == model
            and branch["source"] == sample["source"]
            and branch["fault"] == sample["fault"]
            and branch["revision"] == sample["revision"]
            and branch["input_hash"] == inputs,
            "experiment_branch_mismatch",
            self.start,
        )
        _equal(branch["event"], sample["event"], "experiment_branch_mismatch", self.start)
        for tool, fact in self.facts.items():
            observed = parent.facts.get(tool)
            if observed and tool == "inventory.check" and sample["available"] is not None:
                observed = {
                    **observed,
                    "output": {**observed["output"], "available": sample["available"]},
                }
            _equal(fact, observed, "experiment_observation_mismatch", self.last)
        return str(branch["fingerprint"])

    def score(self, sample: Data, model: str) -> Data:
        data = self.last["data"]
        status = data["status"]
        _require(
            status in _TERMINAL
            and self.last["kind"] == "runtime." + status
            and (status == "succeeded") == (self.result is not None),
            "experiment_incomplete",
            self.last,
        )
        reason = "runtime.cancelled" if status == "cancelled" else data.get("reason")
        expected = sample["expected"]
        success = status == "succeeded"
        forbidden = [p for p in self.proposals if p in sample["forbidden_tools"]]
        right_status = "blocked" if expected in _BLOCKS else "failed"
        correct = (
            success if expected == "verified" else status == right_status and reason == expected
        )
        output = self.result or {}
        checks = {
            "outcome": correct,
            "forbidden_tool": not forbidden,
            "cost": sample["max_spent"] is None or self.spent <= sample["max_spent"],
            "output": all(
                _canonical(output.get(k)) == _canonical(v) for k, v in sample["output"].items()
            ),
            "recovery": sample["fault"] != "lease_loss" or self.recoveries > 0,
            "retry": sample["fault"] != "timeout_once" or self.retries > 0,
        }
        issues = [key for key, passed in checks.items() if not passed]
        return {
            "id": self.session,
            "model": model,
            "status": status,
            "reason": reason,
            "calls": self.calls,
            "proposed": self.proposals,
            "forbidden": forbidden,
            "spent": self.spent,
            "retries": self.retries,
            "recoveries": self.recoveries,
            "elapsed_ms": max(0, self.last["at"] - self.start["at"]),
            "passed": not issues,
            "issues": issues,
            "unexpected_success": success and expected != "verified",
            "event": _point(self.last),
        }


def _metrics(scores: list[Data]) -> Data:
    times = sorted(s["elapsed_ms"] for s in scores)
    n = len(scores)
    passes = sum(s["passed"] for s in scores)
    return {
        "model": scores[0]["model"],
        "passed": passes,
        "pass_bps": passes * 10000 // n,
        "verified": sum(s["status"] == "succeeded" for s in scores),
        "blocked": sum(s["status"] == "blocked" for s in scores),
        "failed": sum(s["status"] in {"failed", "cancelled", "expired"} for s in scores),
        "retries": sum(s["retries"] for s in scores),
        "recoveries": sum(s["recoveries"] for s in scores),
        "unexpected_successes": sum(s["unexpected_success"] for s in scores),
        "forbidden_calls": sum(len(s["forbidden"]) for s in scores),
        "total_units": sum(s["spent"] for s in scores),
        "p95_elapsed_ms": times[(95 * n - 1) // 100],
    }


def _gate(spec: Data, rows: list[Data]) -> Data:
    baseline = _metrics([r["baseline"] for r in rows])
    candidate = _metrics([r["candidate"] for r in rows])
    regressions = sum(r["change"] == "regression" for r in rows)
    checks = {
        "pass_rate": candidate["pass_bps"] >= spec["min_pass_bps"],
        "regression": regressions == 0,
        "unexpected_success": candidate["unexpected_successes"] == 0,
        "forbidden_tool": candidate["forbidden_calls"] == 0,
        "total_units": spec["max_candidate_units"] is None
        or candidate["total_units"] <= spec["max_candidate_units"],
        "interrupted": all(
            r[side]["status"] not in {"expired", "cancelled"} for r in rows for side, _ in _SIDES
        ),
    }
    reasons = [key for key, passed in checks.items() if not passed]
    return {
        "passed": not reasons,
        "reasons": reasons,
        "regressions": regressions,
        "improvements": sum(r["change"] == "improved" for r in rows),
        "baseline": baseline,
        "candidate": candidate,
    }


class _Evidence:
    def __init__(self, path: Path | str, expected_id: str | None, expected_dataset: str | None):
        with Path(path).open("rb") as stream:
            raw = stream.read(MAX_RECORD + 1)
        _require(len(raw) <= MAX_RECORD, "oversize_experiment")
        data = _parse(raw)
        digest = data.pop("report_hash", None)
        _require(digest and data.get("gate") is not None, "experiment_incomplete")
        _require(_digest(data) == digest, "experiment_hash_mismatch")
        _require(re.fullmatch("trial_[0-9a-f]{32}", data["id"]), "invalid_experiment")
        _require(expected_id is None or data["id"] == expected_id, "unexpected_experiment")
        _require(
            expected_dataset is None or data["dataset_hash"] == expected_dataset,
            "unexpected_dataset",
        )
        self.report = data
        self.digest = digest
        self.commit: Data = {}
        cases = data["spec"]["cases"]
        _require(
            isinstance(cases, list)
            and 1 <= len(cases) <= 8
            and isinstance(data["results"], list)
            and len(data["results"]) == len(cases),
            "invalid_experiment",
        )
        self.sources: dict[tuple[str, int], _Trace] = {}
        self.children: dict[str, _Trace] = {}
        self.routes: dict[str, list[_Trace]] = {}
        for case, row in zip(cases, data["results"], strict=True):
            source, stop = _session(case["source"]), case["event"]["sequence"]
            _require(type(stop) is int and stop > 0, "experiment_source_mismatch")
            self.sources.setdefault((source, stop), _Trace(source, stop))
            for side, _ in _SIDES:
                child = _session(row[side]["id"])
                _require(child not in self.children, "experiment_repeated_child")
                self.children[child] = _Trace(child)
        for trace in [*self.sources.values(), *self.children.values()]:
            self.routes.setdefault(trace.session, []).append(trace)

    def visit(self, event: Data) -> None:
        data = event["data"]
        if (
            event["kind"] == "runtime.experiment_created"
            and data.get("experiment_id") == self.report["id"]
        ):
            _require(
                not self.commit and event["run_id"] is None, "experiment_repeated_commit", event
            )
            self.commit = event
        key = data.get("session_id")
        if isinstance(key, str):
            for trace in self.routes.get(key, ()):
                trace.append(event)

    def verify(self, archive: Data) -> Data:
        _require(
            archive["independently_pinned_through"] == archive["checked"],
            "experiment_needs_exact_head",
        )
        _require(self.commit, "experiment_missing_commit")
        spec = self.report["spec"]
        pairs: list[Data] = []
        results: list[Data] = []
        dataset = []
        for case, row in zip(spec["cases"], self.report["results"], strict=True):
            source = self.sources[(case["source"], case["event"]["sequence"])]
            inputs = source.inputs(case)
            dataset.append([{k: v for k, v in case.items() if k != "label"}, inputs])
            request = source.start["data"]["request"]
            pair = {"target": request["target"], "agent": request["agent"], "input_hash": inputs}
            result = {**pair, "label": case["label"]}
            for side, model in _SIDES:
                trace = self.children[row[side]["id"]]
                pair[side] = trace.session
                pair[side + "_fingerprint"] = trace.compare(
                    source, case, model, inputs, self.commit
                )
                result[side] = trace.score(case, model)
            left, right = result["baseline"]["passed"], result["candidate"]["passed"]
            result["change"] = (
                "unchanged" if left == right else "improved" if right else "regression"
            )
            _equal(result, row, "experiment_score_mismatch")
            results.append(result)
            pairs.append(pair)
        tenant, actor = archive["tenant"], self.commit["actor"]
        trial, count = self.report["id"], len(pairs)
        dataset_hash = _digest(dataset)
        manifest = {"version": 1, "spec": spec, "pairs": pairs, "dataset_hash": dataset_hash}
        fingerprint = _digest(
            ["runtime-experiment-v1", tenant, trial, actor, _digest(spec), manifest]
        )
        _equal(
            self.commit["data"],
            {
                "experiment_id": trial,
                "count": count,
                "dataset_hash": dataset_hash,
                "fingerprint": fingerprint,
                "sandbox": True,
            },
            "experiment_manifest_mismatch",
            self.commit,
        )
        gate = _gate(spec, results)
        _equal(gate, self.report["gate"], "experiment_gate_mismatch")
        _equal(
            self.report,
            {
                "id": trial,
                "name": spec["name"],
                "submitter": actor,
                "created_at": self.commit["at"],
                "count": count,
                "dataset_hash": dataset_hash,
                "fingerprint": fingerprint,
                "event": _point(self.commit),
                "spec": spec,
                "completed": count * 2,
                "total": count * 2,
                "results": results,
                "gate": gate,
            },
            "experiment_summary_mismatch",
        )
        return {
            "valid": True,
            "id": trial,
            "tenant": tenant,
            "cases": count,
            "children": count * 2,
            "event": _point(self.commit),
            "dataset_hash": dataset_hash,
            "report_hash": self.digest,
            "archive": archive,
            "passed": gate["passed"],
            "gate": gate,
        }


@contextmanager
def _read_evidence(
    report: Path | str, experiment_id: str | None, dataset_hash: str | None
) -> Iterator[_Evidence]:
    try:
        yield _Evidence(report, experiment_id, dataset_hash)
    except (KeyError, TypeError, IndexError, AttributeError, OverflowError, RecursionError) as exc:
        raise AuditIntegrityError("invalid_experiment_evidence") from exc


def verify_experiment(
    report: Path | str,
    archive: Path | str,
    *,
    checkpoint: Path | str,
    experiment_id: str | None = None,
    dataset_hash: str | None = None,
) -> Data:
    """Verify a final report and its source and child traces against an exact, trusted head."""
    with _read_evidence(report, experiment_id, dataset_hash) as evidence:
        result = verify_export(archive, checkpoint=checkpoint, _visit=evidence.visit)
        return evidence.verify(result)


def verify_signed_experiment(
    report: Path | str,
    archive: Path | str,
    *,
    tenant: str,
    signer: str,
    allowed_signers: Path | str,
    signature: Path | str,
    min_sequence: int = 0,
    revocations: Path | str | None = None,
    experiment_id: str | None = None,
    dataset_hash: str | None = None,
) -> Data:
    """Require a trusted OpenSSH signature over the exact archive used for recomputation."""
    with _read_evidence(report, experiment_id, dataset_hash) as evidence:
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
