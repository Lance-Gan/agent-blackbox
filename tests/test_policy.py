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
