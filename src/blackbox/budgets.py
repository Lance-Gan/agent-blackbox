"""Cross-order exposure. The tenant lock serializes the final check with the write."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .domain import Contract, Intent, Policy, Slug, Tool, now_ms
from .schema import Run, Tenant

WINDOW_MS = 24 * 60 * 60 * 1000
# Internal database sentinel. It must never be sent as a JS timestamp.
RESERVED = 2**63 - 1


class Balance(Contract):
    limit_cents: int | None
    confirmed_cents: int
    reserved_cents: int
    remaining_cents: int | None


class BudgetReport(Contract):
    as_of: int
    revision: int
    window_seconds: int
    workspace: Balance
    agents: dict[Slug, Balance]


class Check(Contract):
    as_of: int
    revision: int
    amount_cents: int
    workspace: Balance
    agent: Balance
    rule: str | None


def _balance(cap: int | None, confirmed: int, reserved: int) -> Balance:
    return Balance(
        limit_cents=cap,
        confirmed_cents=confirmed,
        reserved_cents=reserved,
        remaining_cents=None if cap is None else max(0, cap - confirmed - reserved),
    )


def report(session: Session, workspace: Tenant) -> BudgetReport:
    policy = Policy.model_validate(workspace.policy)
    budget = policy.refund_budget
    at = now_ms()
    totals = [0, 0]
    by_agent = {agent: [0, 0] for agent in policy.allowed_agents}
    # Group only the indexed active window. Removed agents still contribute
    # to the workspace cap, and re-adding an agent restores its spend.
    amounts = (
        select(
            Run.intent["agent"].as_string().label("agent_name"),
            (Run.exposure_until == RESERVED).label("is_reserved"),
            func.sum(Run.intent["amount_cents"].as_integer()),
        )
        .where(
            Run.tenant == workspace.id,
            Run.exposure_until > at,
            Run.sandbox.is_(False),
        )
        .group_by("agent_name", "is_reserved")
    )
    for agent, pending, total in session.execute(amounts):
        index = int(pending)
        totals[index] += int(total)
        if agent in by_agent:
            by_agent[agent][index] += int(total)
    return BudgetReport(
        as_of=at,
        revision=workspace.revision,
        window_seconds=WINDOW_MS // 1000,
        workspace=_balance(budget.workspace_cents if budget else None, totals[0], totals[1]),
        agents={
            name: _balance(budget.agent_cents.get(name) if budget else None, amounts[0], amounts[1])
            for name, amounts in by_agent.items()
        },
    )


def assess(session: Session, workspace: Tenant, intent: Intent) -> Check | None:
    if intent.tool != Tool.REFUND or not workspace.policy.get("refund_budget"):
        return None
    snapshot = report(session, workspace)
    target = snapshot.agents[intent.agent]
    rule = None
    for scope, balance in (("workspace", snapshot.workspace), ("agent", target)):
        if balance.remaining_cents is not None and intent.amount_cents > balance.remaining_cents:
            rule = "budget." + scope
            break
    return Check(
        as_of=snapshot.as_of,
        revision=snapshot.revision,
        amount_cents=intent.amount_cents,
        workspace=snapshot.workspace,
        agent=target,
        rule=rule,
    )
