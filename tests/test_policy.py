import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import ValidationError

from blackbox.domain import Intent, Policy, Proposal, Snapshot, Verdict
from blackbox.local_model import LocalPlanner
from blackbox.policy import decide, simulate


@given(
    amount=st.integers(min_value=1, max_value=1_500_000),
    refunded=st.integers(min_value=0, max_value=2_000_000),
)
def test_cumulative_limits_and_balances(amount, refunded):
    intent = Intent(order_id="order", amount_cents=amount)
    snap = Snapshot(order_id="order", paid_cents=2_000_000, refunded_cents=refunded, version=1)
    proposal, _ = LocalPlanner().plan(intent, snap)
    result = decide(intent, snap, proposal, Policy(), 1, "ledger", "op")
    total = amount + refunded
    expected = (
        Verdict.DENY
        if total > 1_000_000
        else Verdict.APPROVAL
        if total > 100_000
        else Verdict.ALLOW
    )
    assert result.verdict == expected
    if result.verdict != Verdict.DENY:
        assert simulate(intent, snap)["after_cents"] == 2_000_000 - total


@pytest.mark.parametrize("amount", [-1, 0, 1.23, True, "5000", 10**12])
def test_invalid_amount(amount):
    with pytest.raises(ValidationError):
        Intent(order_id="order", amount_cents=amount)


def test_model_cannot_change_scope():
    intent = Intent(order_id="order", amount_cents=999)
    snap = Snapshot(order_id="order", paid_cents=2_000_000, refunded_cents=0, version=1)
    proposal = Proposal(
        tool="payments.refund", order_id="order", amount_cents=1000, rationale="incorrect"
    )
    result = decide(intent, snap, proposal, Policy(), 1, "ledger", "op")
    assert result.verdict == Verdict.DENY
    assert result.rule == "plan.outside_intent"


@pytest.mark.parametrize(
    "reason",
    [
        "Do not issue a refund, only email me the receipt",
        "Don't refund the order",
        "NO REFUNDS",
        "请不要给我发起退款",
        "无需办理退款，只查到账时间",
        "请别再退钱",
    ],
)
def test_negation_can_only_remove_write_permission(reason):
    from blackbox.domain import Tool
    from blackbox.policy import preflight

    intent = Intent(order_id="order", amount_cents=100, reason=reason)
    assert preflight(intent, Policy()) == "intent.conflicting_instructions"
    read = Intent(order_id="order", tool=Tool.LOOKUP, reason=reason)
    proposal, _ = LocalPlanner().plan(
        read, Snapshot(order_id="order", paid_cents=100, refunded_cents=0, version=1)
    )
    assert proposal.tool == Tool.LOOKUP


@given(
    base=st.integers(min_value=0, max_value=500_000),
    cap=st.integers(min_value=0, max_value=500_000),
    agent_base=st.integers(min_value=0, max_value=1_000_000),
    agent_cap=st.integers(min_value=0, max_value=1_000_000),
)
def test_agent_grant_cannot_expand_tenant_authority(base, cap, agent_base, agent_cap):
    from blackbox.domain import AgentGrant

    limits = sorted([base, cap])
    narrower = sorted([agent_base, agent_cap])
    grant = AgentGrant(auto_limit_cents=narrower[0], hard_limit_cents=narrower[1])
    policy = Policy(
        auto_limit_cents=limits[0],
        hard_limit_cents=limits[1],
        allowed_agents=["specialist", "ordinary"],
        agent_grants={"specialist": grant},
    )
    auto, hard = policy.limits_for("specialist")
    assert (auto, hard) == (min(limits[0], narrower[0]), min(limits[1], narrower[1]))
    assert policy.limits_for("ordinary") == tuple(limits)


@pytest.mark.parametrize(
    "grant",
    [
        {"allow_refunds": False, "auto_limit_cents": 100},
        {"allow_refunds": "false"},
        {"auto_limit_cents": 200, "hard_limit_cents": 100},
        {"auto_limit_cents": -1},
    ],
)
def test_reject_invalid_agent_grants(grant):
    with pytest.raises(ValidationError):
        Policy(agent_grants={"refund-assistant": grant})
    with pytest.raises(ValidationError):
        Policy(agent_grants={"unknown-agent": {"allow_refunds": False}})
