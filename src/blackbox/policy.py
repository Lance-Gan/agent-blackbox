"""Pure policy evaluation. No model, network, database or clock dependencies."""

import re
import unicodedata

from .domain import Data, Decision, Intent, Policy, Proposal, Snapshot, Tool, Verdict, digest

# A conservative ambiguity check, never an authorizing signal. The API still
# requires an explicit typed request and enforces the full policy on every write.
NEGATION = re.compile(
    r"\b(?:do not|don['’]t|never|no|without)\s+(?:(?:issue|process|make|send|give|initiate)\s+)?"
    r"(?:(?:a|any|another|the|me|my)\s+){0,2}refund(?:ing|s)?\b"
    r"|(?:不要|无需|不用|不需要|禁止|别|不想|不允许|不可)(?:再|给我|发起|处理|申请|执行|办理|进行|直接|自动|任何|新的|重复|原路){0,4}退(?:款|钱|费)"
)


def negates_refund(text: str) -> bool:
    return (
        NEGATION.search(" ".join(unicodedata.normalize("NFKC", text).casefold().split()))
        is not None
    )


def preflight(intent: Intent, rules: Policy) -> str | None:
    if rules.suspended:
        return "runtime.suspended"
    if intent.agent not in rules.allowed_agents:
        return "agent.not_allowed"
    if intent.tool not in (Tool.REFUND, Tool.LOOKUP):
        return "tool.denied"
    grant = rules.agent_grants.get(intent.agent)
    if intent.tool == Tool.REFUND and grant and not grant.allow_refunds:
        return "agent.read_only"
    if intent.tool == Tool.REFUND and negates_refund(intent.reason):
        return "intent.conflicting_instructions"
    if intent.tool == Tool.REFUND and rules.refund_budget:
        cap = rules.refund_budget.workspace_cents
        if cap is not None and intent.amount_cents > cap:
            return "budget.workspace"
        cap = rules.refund_budget.agent_cents.get(intent.agent)
        if cap is not None and intent.amount_cents > cap:
            return "budget.agent"
    return None


def decide(
    intent: Intent,
    snap: Snapshot,
    proposal: Proposal,
    rules: Policy,
    version: int,
    target: str,
    operation_id: str,
    *,
    review_required: bool = False,
    refund_reference_hash: str | None = None,
) -> Decision:
    fingerprint = digest(
        {
            "operation": operation_id,
            **({"refund_reference_hash": refund_reference_hash} if refund_reference_hash else {}),
            "intent": intent.model_dump(),
            "snapshot": snap.model_dump(),
            "proposal": proposal.model_dump(),
            # Preserve fingerprints for policies stored before scoped grants.
            "policy": rules.model_dump(
                exclude={"agent_grants"} if not rules.agent_grants else set()
            ),
            "version": version,
            "target": target,
        }
    )

    def result(verdict: Verdict, rule: str) -> Decision:
        return Decision(verdict=verdict, rule=rule, version=version, fingerprint=fingerprint)

    if violation := preflight(intent, rules):
        return result(Verdict.DENY, violation)
    if (
        intent.tool == Tool.REFUND
        and rules.require_refund_reference
        and target not in {"sandbox", "evaluation"}
        and not refund_reference_hash
    ):
        return result(Verdict.DENY, "reference.required")
    if snap.order_id != intent.order_id:
        return result(Verdict.DENY, "order.mismatch")
    if (intent.tool, intent.order_id, intent.amount_cents) != (
        proposal.tool,
        proposal.order_id,
        proposal.amount_cents,
    ):
        return result(Verdict.DENY, "plan.outside_intent")
    if intent.tool == Tool.LOOKUP:
        return result(Verdict.ALLOW, "read.only")
    if snap.state != "paid":
        return result(Verdict.DENY, "order.unavailable")
    total = snap.refunded_cents + intent.amount_cents
    if total > snap.paid_cents:
        return result(Verdict.DENY, "payment.insufficient")
    auto_limit, hard_limit = rules.limits_for(intent.agent)
    if total > hard_limit:
        return result(Verdict.DENY, "refund.hard_limit")
    if total > auto_limit:
        return result(Verdict.APPROVAL, "refund.approval_required")
    # Re-evaluating or invalidating an approval must never silently downgrade it.
    if review_required:
        return result(Verdict.APPROVAL, "evidence.changed")
    return result(Verdict.ALLOW, "refund.within_limit")


def simulate(intent: Intent, snapshot: Snapshot) -> Data:
    balance = snapshot.paid_cents - snapshot.refunded_cents
    return {
        "currency": snapshot.currency,
        "before_cents": balance,
        "delta_cents": -intent.amount_cents,
        "after_cents": balance - intent.amount_cents,
        "version": snapshot.version,
        "writes": 0,
    }
