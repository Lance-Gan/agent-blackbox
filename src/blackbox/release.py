"""Deployment-controlled admission of remote planners. No inference, writes or live URLs."""

from typing import Literal

from sqlalchemy.orm import Session

from .config import ReleasePin, ReleasePolicy, Settings
from .domain import Contract, Policy, Problem, now_ms
from .evaluations import lookup
from .gates import Criteria, GateResult, assess
from .schema import Event, Tenant


class ReleaseStatus(Contract):
    state: Literal["unconfigured", "open", "pending", "approved", "blocked"]
    required: bool
    allowed: bool
    reason: str | None = None
    model: str | None = None
    pin: ReleasePin | None = None
    completed_at: int | None = None
    expires_at: int | None = None
    failed_checks: list[str] | None = None


def _criteria(policy: ReleasePolicy) -> Criteria:
    return Criteria(
        min_cases=policy.min_cases,
        min_model_calls=policy.min_model_calls,
        min_success_rate=policy.min_success_rate,
        max_p95_ms=policy.max_p95_ms,
        max_cost_usd=policy.max_cost_usd,
    )


def _window(
    session: Session, tenant: str, result: GateResult, rules: ReleasePolicy
) -> tuple[int, int]:
    # Trust only the timestamp inside the hash-checked event, never a mutable job timestamp.
    event = session.get(Event, (tenant, result.event_sequence))
    if event is None:
        raise Problem("evaluation_integrity", "Missing completion event")
    return event.at, event.at + rules.max_age_seconds * 1000


def create_pin(
    session: Session, tenant: str, evaluation_id: str, rules: ReleasePolicy
) -> ReleasePin:
    """Only produce a proposal. Activation requires changing the API and worker deployment."""
    result = assess(session, tenant, evaluation_id, _criteria(rules))
    if not result.candidate_target:
        raise Problem("release_no_target", "Re-evaluate a configured remote candidate")
    if not result.passed:
        failed = ", ".join(check.metric for check in result.checks if not check.passed)
        raise Problem("release_criteria", "Release requirements failed for " + failed)
    start, end = _window(session, tenant, result, rules)
    if not start <= now_ms() < end:
        raise Problem("release_expired", "Completion time is outside the release window")
    return ReleasePin(
        **rules.model_dump(),
        evaluation_id=evaluation_id,
        event_hash=result.event_hash,
        dataset_hash=result.dataset_hash,
    )


def inspect_release(session: Session, config: Settings, workspace: Tenant) -> ReleaseStatus:
    tenant = workspace.id
    target = config.evaluation_target(tenant, "primary")
    if not target:
        return ReleaseStatus(
            state="unconfigured", required=False, allowed=False, reason="model.unavailable"
        )
    model = config.model_name
    if not config.model_release_required:
        return ReleaseStatus(state="open", model=model, required=False, allowed=True)
    pin = config.model_release
    if not pin:
        return ReleaseStatus(
            state="pending",
            model=model,
            required=True,
            allowed=False,
            reason="model.release_missing",
        )

    start = end = None

    def blocked(reason: str, checks: list[str] | None = None) -> ReleaseStatus:
        return ReleaseStatus(
            state="blocked",
            model=model,
            required=True,
            allowed=False,
            pin=pin,
            reason="model.release_" + reason,
            completed_at=start,
            expires_at=end,
            failed_checks=checks,
        )

    try:
        result = assess(session, tenant, pin.evaluation_id, _criteria(pin))
        if result.event_hash != pin.event_hash or result.dataset_hash != pin.dataset_hash:
            return blocked("integrity")
        start, end = _window(session, tenant, result, pin)
        if not start <= now_ms() < end:
            return blocked("expired")
        if result.candidate_target != target:
            return blocked("route")
        job = lookup(session, tenant, pin.evaluation_id)
        if Policy.model_validate(job.dataset["policy"]) != Policy.model_validate(workspace.policy):
            return blocked("policy")
        if not result.passed:
            return blocked(
                "criteria", [check.metric for check in result.checks if not check.passed]
            )
    except (Problem, KeyError, TypeError, ValueError):
        return blocked("integrity")
    return ReleaseStatus(
        state="approved",
        model=model,
        required=True,
        allowed=True,
        pin=pin,
        completed_at=start,
        expires_at=end,
    )
