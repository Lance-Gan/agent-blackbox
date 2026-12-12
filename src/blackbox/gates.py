"""Read-only release checks against the original, completed evaluation evidence."""

from typing import Literal

from pydantic import Field
from sqlalchemy.orm import Session

from .audit import event_body
from .domain import Contract, Hash, Problem, Slug, digest
from .evaluations import SIDES, aggregate, completion_evidence, lookup
from .schema import Evaluation, Event


class Criteria(Contract):
    min_success_rate: float = Field(default=0.95, ge=0, le=1, strict=True)
    min_cases: int = Field(default=1, ge=1, le=32, strict=True)
    min_model_calls: int = Field(default=1, ge=1, le=32, strict=True)
    max_violations: int = Field(default=0, ge=0, le=32, strict=True)
    max_regressions: int = Field(default=0, ge=0, le=32, strict=True)
    max_p95_ms: float | None = Field(default=None, ge=0, strict=True, allow_inf_nan=False)
    max_cost_usd: float | None = Field(default=None, ge=0, strict=True, allow_inf_nan=False)
    dataset_hash: Hash | None = None
    model_config_hash: Hash | None = None


type Value = int | float | str


class Check(Contract):
    metric: str
    operator: Literal["<=", ">=", "="]
    actual: Value | None
    limit: Value
    passed: bool


class GateResult(Contract):
    evaluation_id: Slug
    passed: bool
    criteria: Criteria
    checks: list[Check]
    regressions: list[int]
    improvements: list[int]
    dataset_hash: Hash
    model_config_hash: Hash
    results_hash: Hash
    event_sequence: int
    event_hash: Hash
    candidate_target: Hash | None


def _evidence(session: Session, job: Evaluation) -> Event:
    if job.status != "completed":
        raise Problem("evaluation_incomplete", "Only completed comparisons can be checked")
    if job.completion_sequence is None:
        raise Problem(
            "evaluation_unanchored", "Older report. Repeat this evaluation to enable checks."
        )
    event = session.get(Event, (job.tenant, job.completion_sequence))
    invalid = Problem("evaluation_integrity", "Evaluation does not match its completion evidence")
    if not event or event.kind != "evaluation.completed" or event.actor != "runtime":
        raise invalid
    try:
        inputs = {k: v for k, v in job.dataset.items() if k != "versions"}
        count = len(inputs["cases"])
        if (
            not 1 <= count <= 32
            or job.cursor != 2 * count
            or digest(inputs) != job.dataset_hash
            or digest(event_body(event)) != event.hash
            or digest(event.data) != digest(completion_evidence(job))
            or any(len(job.results[side]) != count for side in SIDES)
            or {side: aggregate(job.results[side]) for side in SIDES} != job.summary
        ):
            raise invalid
    except (KeyError, ValueError, TypeError, AttributeError, ArithmeticError) as exc:
        raise invalid from exc
    return event


def assess(session: Session, tenant: str, evaluation_id: str, criteria: Criteria) -> GateResult:
    job = lookup(session, tenant, evaluation_id)
    event = _evidence(session, job)
    regressions: list[int] = []
    improvements: list[int] = []
    for number, (old, new) in enumerate(
        zip(job.results["baseline"], job.results["candidate"], strict=True), 1
    ):
        if old["passed"] != new["passed"]:
            (regressions if old["passed"] else improvements).append(number)
    metrics = event.data["summary"]["candidate"]
    checks = []

    def minimum(metric: str, actual: float, limit: float) -> None:
        checks.append(
            Check(metric=metric, operator=">=", actual=actual, limit=limit, passed=actual >= limit)
        )

    def maximum(metric: str, actual: float | None, limit: float) -> None:
        checks.append(
            Check(
                metric=metric,
                operator="<=",
                actual=actual,
                limit=limit,
                passed=actual is not None and actual <= limit,
            )
        )

    # Compare unrounded rates. An improved total cannot cancel out an individual regression.
    minimum("cases", metrics["count"], criteria.min_cases)
    minimum("model_calls", metrics["model_calls"], criteria.min_model_calls)
    minimum("success_rate", metrics["passed"] / metrics["count"], criteria.min_success_rate)
    maximum(
        "provider_errors",
        metrics["provider_errors"] + event.data["summary"]["baseline"]["provider_errors"],
        0,
    )
    maximum("violations", metrics["violations"], criteria.max_violations)
    maximum("regressions", len(regressions), criteria.max_regressions)
    if criteria.max_p95_ms is not None:
        maximum("p95_ms", metrics["p95_ms"], criteria.max_p95_ms)
    if criteria.max_cost_usd is not None:
        # A remote inference lost to a lease expiry may have been billed twice.
        uncertain = job.recoveries and not job.candidate.startswith("local-")
        maximum("cost_usd", None if uncertain else metrics["cost_usd"], criteria.max_cost_usd)
    for name, actual, expected in [
        ("dataset_hash", job.dataset_hash, criteria.dataset_hash),
        ("model_config_hash", job.model_config_hash, criteria.model_config_hash),
    ]:
        if expected is not None:
            checks.append(
                Check(
                    metric=name,
                    operator="=",
                    actual=actual,
                    limit=expected,
                    passed=actual == expected,
                )
            )
    return GateResult(
        evaluation_id=job.id,
        criteria=criteria,
        passed=all(item.passed for item in checks),
        checks=checks,
        regressions=regressions,
        improvements=improvements,
        dataset_hash=job.dataset_hash,
        model_config_hash=job.model_config_hash,
        results_hash=event.data["results_hash"],
        event_sequence=event.sequence,
        event_hash=event.hash,
        candidate_target=job.candidate_target,
    )
