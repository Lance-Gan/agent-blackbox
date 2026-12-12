"""Narrow integration interfaces. Implementations never receive a database session."""

from typing import Protocol

from .domain import Data, Decline, Intent, Proposal, Receipt, Snapshot


class Transient(Exception):
    """A read-only operation failed and may safely be retried."""


class Refused(Exception):
    """A connector rejected a request or returned invalid data."""


class Uncertain(Exception):
    """A write may have reached the provider. Only reconcile from here."""


class BusinessConnector(Protocol):
    def read(self, order_id: str) -> Snapshot: ...
    def refund(self, intent: Intent, snapshot: Snapshot, operation_id: str) -> Receipt: ...
    def receipt(self, operation_id: str) -> Receipt | Decline | None: ...


class Planner(Protocol):
    def plan(self, intent: Intent, snapshot: Snapshot) -> tuple[Proposal, Data]: ...
