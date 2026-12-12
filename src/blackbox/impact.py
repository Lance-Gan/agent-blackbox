"""Read-only policy comparison with recorded inputs. Never invokes a planner or a tool."""

from typing import Literal

from pydantic import Field
from sqlalchemy import select

from .db import Database, tenant_for
from .domain import (
    Actor,
    Contract,
    Data,
    Hash,
    Intent,
    Money,
    Policy,
    Problem,
    Proposal,
    Role,
    Slug,
    Snapshot,
    Tool,
    Verdict,
    digest,
    now_ms,
)
from .policy import decide, preflight
from .schema import Run

Direction = Literal["relaxed", "tightened"]
FieldName = Literal[
    "execution",
    "without_reference",
    "approval_seconds",
    "auto_cents",
    "hard_cents",
    "budget_cents",
    "access",
]
Access = Literal["none", "lookup", "refund"]
Value = int | Access | None


class Candidate(Contract):
    revision: int = Field(ge=1, strict=True)
    policy: Policy
    limit: int = Field(default=50, ge=1, le=200, strict=True)


class Change(Contract):
    field: FieldName
    agent: Slug | None
    before: Value
    after: Value
    effect: Direction


class Finding(Contract):
    verdict: Verdict | None
    rule: str


class Comparison(Contract):
    run_id: Slug
    agent: Slug
    tool: Tool
    amount_cents: Money
    before: Finding
    after: Finding
    effect: Literal["relaxed", "tightened", "unchanged", "unknown"]


class Report(Contract):
    revision: int
    current_hash: Hash
    proposed_hash: Hash
    sample_hash: Hash
    at: int
    changes: list[Change]
    rows: list[Comparison]
    more: bool
    examined: int
    relaxed: int
    tightened: int
    unchanged: int
    unknown: int
    newly_automatic: int


def validate_replacement(
    current: Data, revision: int, proposed: Policy, expected: int, expected_hash: str | None = None
) -> None:
    if revision != expected:
        raise Problem("revision_conflict", "Policy has changed. Reload before saving.")
    if (
        current.get("require_refund_reference")
        and "require_refund_reference" not in proposed.model_fields_set
    ):
        raise Problem(
            "reference_setting_required",
            "Preserve or explicitly disable the refund reference requirement",
        )
    if current.get("refund_budget") and "refund_budget" not in proposed.model_fields_set:
        raise Problem(
            "budget_required", "Preserve budget limits or explicitly set refund_budget to null"
        )
    if current.get("agent_grants") and "agent_grants" not in proposed.model_fields_set:
        raise Problem(
            "agent_grants_required", "Preserve per-agent grants or explicitly provide a replacement"
        )
    if expected_hash is not None and digest(proposed.model_dump(mode="json")) != expected_hash:
        raise Problem("policy_hash_mismatch", "The policy differs from the reviewed proposal")


def _access(policy: Policy, name: str) -> Access:
    if name not in policy.allowed_agents:
        return "none"
    grant = policy.agent_grants.get(name)
    return "lookup" if grant and not grant.allow_refunds else "refund"


def _budget(policy: Policy, agent: str | None = None) -> int | None:
    limit = policy.refund_budget
    if not limit:
        return None
    return limit.agent_cents.get(agent) if agent else limit.workspace_cents


def _rank(value: Value) -> int:
    if isinstance(value, int):
        return value
    if value is None:
        # A missing rolling budget has no ceiling.
        return 2**63 - 1
    return {"none": 0, "lookup": 1, "refund": 2}[value]


def changes(old: Policy, new: Policy) -> list[Change]:
    """Compare individual controls; do not net off simultaneous relaxations and restrictions."""
    items: list[Change] = []

    def check(field: FieldName, before: Value, after: Value, name: str | None = None) -> None:
        if before == after:
            return
        items.append(
            Change(
                field=field,
                agent=name,
                before=before,
                after=after,
                effect="relaxed" if _rank(after) > _rank(before) else "tightened",
            )
        )

    check("execution", int(not old.suspended), int(not new.suspended))
    check(
        "without_reference",
        int(not old.require_refund_reference),
        int(not new.require_refund_reference),
    )
    check("approval_seconds", old.approval_ttl_seconds, new.approval_ttl_seconds)
    check("auto_cents", old.auto_limit_cents, new.auto_limit_cents)
    check("hard_cents", old.hard_limit_cents, new.hard_limit_cents)
    check("budget_cents", _budget(old), _budget(new))
    for name in sorted(set(old.allowed_agents) | set(new.allowed_agents)):
        before, after = _access(old, name), _access(new, name)
        check("access", before, after, name)
        if before == after == "refund":
            auto, hard = old.limits_for(name)
            next_auto, next_hard = new.limits_for(name)
            check("auto_cents", auto, next_auto, name)
            check("hard_cents", hard, next_hard, name)
            check("budget_cents", _budget(old, name), _budget(new, name), name)
    return items


def _evaluate(run: Run, policy: Policy, revision: int) -> Finding:
    intent = Intent.model_validate(run.intent)
    if (
        policy.require_refund_reference
        and intent.tool == Tool.REFUND
        and not run.refund_reference_hash
    ):
        return Finding(verdict=Verdict.DENY, rule="reference.required")
    if violation := preflight(intent, policy):
        return Finding(verdict=Verdict.DENY, rule=violation)
    # A preflight refusal may never have produced a proposal. A newly admitted
    # request must not be counted as allowed without the missing observations.
    if not run.snapshot or not run.proposal:
        return Finding(verdict=None, rule="evidence.missing")
    decision = decide(
        intent,
        Snapshot.model_validate(run.snapshot),
        Proposal.model_validate(run.proposal),
        policy,
        revision,
        run.target,
        run.id,
        refund_reference_hash=run.refund_reference_hash,
    )
    return Finding(verdict=decision.verdict, rule=decision.rule)


def _compare(run: Run, current: Policy, candidate: Candidate) -> Comparison:
    before = _evaluate(run, current, candidate.revision)
    after = _evaluate(run, candidate.policy, candidate.revision + 1)
    rank = {Verdict.DENY: 0, Verdict.APPROVAL: 1, Verdict.ALLOW: 2}
    effect: Literal["unknown", "relaxed", "tightened", "unchanged"]
    if before.verdict is None or after.verdict is None:
        effect = "unknown"
    elif before.verdict == after.verdict:
        effect = "unchanged"
    else:
        effect = "relaxed" if rank[before.verdict] < rank[after.verdict] else "tightened"
    return Comparison(
        run_id=run.id,
        agent=run.intent["agent"],
        tool=run.intent["tool"],
        amount_cents=run.intent["amount_cents"],
        before=before,
        after=after,
        effect=effect,
    )


def preview(db: Database, actor: Actor, candidate: Candidate) -> Report:
    actor.require(Role.ADMIN)
    with db.transaction(tenant=actor.tenant) as session:
        tenant = tenant_for(session, actor.tenant)
        validate_replacement(tenant.policy, tenant.revision, candidate.policy, candidate.revision)
        current = Policy.model_validate(tenant.policy)
        observed = now_ms()
        sample = list(
            session.scalars(
                select(Run)
                .where(Run.tenant == actor.tenant, Run.sandbox.is_(False))
                .order_by(Run.created_at.desc(), Run.id.desc())
                .limit(candidate.limit + 1)
            )
        )
    runs = sample[: candidate.limit]
    rows = [_compare(run, current, candidate) for run in runs]
    return Report(
        revision=candidate.revision,
        current_hash=digest(current.model_dump(mode="json")),
        proposed_hash=digest(candidate.policy.model_dump(mode="json")),
        sample_hash=digest(
            [
                [r.id, r.intent, r.snapshot, r.proposal, r.target, r.refund_reference_hash]
                for r in runs
            ]
        ),
        at=observed,
        changes=changes(current, candidate.policy),
        rows=rows,
        more=len(sample) > candidate.limit,
        examined=len(rows),
        relaxed=sum(row.effect == "relaxed" for row in rows),
        tightened=sum(row.effect == "tightened" for row in rows),
        unchanged=sum(row.effect == "unchanged" for row in rows),
        unknown=sum(row.effect == "unknown" for row in rows),
        newly_automatic=sum(
            row.effect == "relaxed"
            and row.after.verdict == Verdict.ALLOW
            and row.tool == Tool.REFUND
            for row in rows
        ),
    )
