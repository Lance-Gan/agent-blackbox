"""Pure policy evaluation. No model, network, database or clock dependencies."""

from .domain import Data, Decision, Intent, Policy, Proposal, Snapshot, Tool, Verdict, digest


def preflight(intent: Intent, rules: Policy) -> str | None:
    if rules.suspended:
        return "runtime.suspended"
    if intent.agent not in rules.allowed_agents:
        return "agent.not_allowed"
    if intent.tool not in (Tool.REFUND, Tool.LOOKUP):
        return "tool.denied"
    return None


def decide(
    intent: Intent,
    snap: Snapshot,
    proposal: Proposal,
    rules: Policy,
    version: int,
    target: str,
    operation_id: str,
) -> Decision:
    fingerprint = digest(
        {
            "operation": operation_id,
            "intent": intent.model_dump(),
            "snapshot": snap.model_dump(),
            "proposal": proposal.model_dump(),
            "policy": rules.model_dump(),
            "version": version,
            "target": target,
        }
    )

    def result(verdict: Verdict, rule: str) -> Decision:
        return Decision(verdict=verdict, rule=rule, version=version, fingerprint=fingerprint)

    if violation := preflight(intent, rules):
        return result(Verdict.DENY, violation)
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
    if total > rules.hard_limit_cents:
        return result(Verdict.DENY, "refund.hard_limit")
    if total > rules.auto_limit_cents:
        return result(Verdict.APPROVAL, "refund.approval_required")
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
