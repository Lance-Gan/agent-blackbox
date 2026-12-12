"""Narrow integration interfaces. Implementations never receive a database session."""

from typing import Protocol

from .domain import Data, Intent, Proposal, Receipt, Snapshot


class Transient(Exception):
    """A read-only operation failed and may safely be retried."""


class Refused(Exception):
    """A connector rejected a request or returned invalid data."""


class Uncertain(Exception):
    """A write may have reached the provider. Only reconcile from here."""


class BusinessConnector(Protocol):
    def read(self, order_id: str) -> Snapshot: ...
    def refund(self, intent: Intent, snapshot: Snapshot, operation_id: str) -> Receipt: ...
    def receipt(self, operation_id: str) -> Receipt | None: ...


class Planner(Protocol):
    def plan(self, intent: Intent, snapshot: Snapshot) -> tuple[Proposal, Data]: ...


class LocalPlanner:
    def plan(self, intent: Intent, snapshot: Snapshot) -> tuple[Proposal, Data]:
        return Proposal(
            tool=intent.tool,
            amount_cents=intent.amount_cents,
            order_id=intent.order_id,
            rationale="Apply the requested operation to the original order, subject to policy.",
        ), {"input_tokens": 0, "output_tokens": 0, "cost_usd": 0, "source": "local"}
