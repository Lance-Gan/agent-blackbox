"""Single-shot external record changes. Only an independent read can confirm success."""

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import event_body
from ..config import Settings
from ..connectors import Outbound
from ..domain import Data, Problem, digest
from ..ports import Refused, Transient
from ..schema import AgentSession, Event, RuntimeDispatch
from .catalog import same_object
from .contracts import Values
from .gateway import project
from .state import State, emit


@dataclass(frozen=True)
class Dispatch:
    payload: Data
    record: str
    expected: Values
    route: str

    @property
    def version(self) -> int:
        return int(self.payload["arguments"]["expected_version"])


def external(row: AgentSession) -> bool:
    return (
        row.source is None
        and row.replay is None
        and any(
            tool["driver"] == "https-action" and tool["name"] == row.request["target"]
            for tool in row.binding["tools"]
        )
    )


def prepare(state: State, settings: Settings) -> Dispatch:
    row = state.row
    spec, pending = state.operation()
    if (
        not external(row)
        or not row.review
        or row.review["state"] != "approved"
        or spec.driver != "https-action"
        or settings.mode == "demo"
        or settings.integration_tenant != row.tenant
        or not settings.runtime_actions_url
    ):
        raise Problem("runtime.dispatch_disabled", "Action route or approval is unavailable")
    expected = project(row.id, spec, pending)
    payload: Data = {
        "protocol": "record-change-v1",
        "tenant": row.tenant,
        "operation_id": row.id,
        "tool": spec.name,
        "version": spec.version,
        "arguments": pending.arguments,
        "expires_at": row.review["expires_at"],
        "review_hash": row.review["fingerprint"],
        "action_pin": state.binding.profile.grant.action_pins[spec.name],
    }
    record = digest([row.tenant, spec.inputs["resource_id"].source, expected["resource_id"]])
    return Dispatch(
        {**payload, "request_hash": digest(payload)},
        record,
        expected,
        digest([row.tenant, settings.runtime_actions_url]),
    )


def reserve(session: Session, row: AgentSession, change: Dispatch) -> None:
    """Commit before leaving the worker. There is no transition back to apply."""
    if row.step != "apply" or not external(row):
        raise Problem("runtime.dispatch_disabled", "Cannot dispatch this session")
    if session.scalar(
        select(RuntimeDispatch.session_id).where(
            RuntimeDispatch.tenant == row.tenant,
            RuntimeDispatch.record_hash == change.record,
            RuntimeDispatch.expected_version == change.version,
        )
    ):
        raise Problem("runtime.version_reserved", "A dispatch already owns this record version")
    row.step = "verify"
    row.attempt = 0
    # Retain the same lease until the original worker completes the one network attempt.
    emit(
        session,
        row,
        "dispatch_reserved",
        operation_id=row.id,
        request_hash=change.payload["request_hash"],
        route_hash=change.route,
        record_hash=change.record,
        expected_version=change.version,
    )
    session.add(
        RuntimeDispatch(
            tenant=row.tenant,
            session_id=row.id,
            record_hash=change.record,
            expected_version=change.version,
            request_hash=change.payload["request_hash"],
            route_hash=change.route,
            event_sequence=row.event_ids[-1],
        )
    )


def recorded(session: Session, row: AgentSession, change: Dispatch) -> None:
    fence = session.get(RuntimeDispatch, row.id)
    if not fence or fence.tenant != row.tenant or fence.event_sequence not in row.event_ids:
        raise Problem("runtime.dispatch_missing", "Dispatch evidence missing")
    if fence.route_hash != change.route:
        raise Problem("runtime.action_route_changed", "Restore the original receipt route")
    event = session.get(Event, (row.tenant, fence.event_sequence))
    if (
        row.step != "verify"
        or not event
        or event.kind != "runtime.dispatch_reserved"
        or event.hash != digest(event_body(event))
        or event.data.get("operation_id") != row.id
        or event.data.get("request_hash") != fence.request_hash
        or event.data.get("route_hash") != fence.route_hash
        or event.data.get("record_hash") != fence.record_hash
        or event.data.get("expected_version") != fence.expected_version
        or fence.request_hash != change.payload["request_hash"]
        or fence.record_hash != change.record
        or fence.expected_version != change.version
    ):
        raise Problem("runtime.dispatch_changed", "Dispatch evidence does not match the session")


class Actions(Outbound):
    def send(self, change: Dispatch) -> None:
        self.call(
            "POST",
            "/dispatch",
            payload=change.payload,
            headers={
                "Idempotency-Key": change.payload["operation_id"],
                "If-Match": f'"{change.version}"',
            },
            notification=True,
        )

    def receipt(self, change: Dispatch) -> Values:
        operation_id = change.payload["operation_id"]
        try:
            data = self.call("GET", "/receipts/" + operation_id, allow_missing=True)[0]
        except Refused as exc:
            raise Problem("runtime.receipt_invalid", "Unexpected receipt response") from exc
        if not data:
            raise Transient("runtime.receipt_pending")
        expected = {"operation_id": operation_id, "request_hash": change.payload["request_hash"]}
        if same_object(data, {**expected, "status": "pending"}):
            raise Transient("runtime.receipt_pending")
        if same_object(data, {**expected, "status": "declined"}):
            raise Problem(
                "runtime.action_declined", "Provider confirmed that no change was applied"
            )
        if not same_object(data, {**expected, "status": "applied", "result": change.expected}):
            raise Problem(
                "runtime.receipt_mismatch", "Receipt does not confirm the approved change"
            )
        return change.expected
