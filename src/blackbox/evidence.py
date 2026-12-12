"""Check the reviewed presentation, execution inputs and append-only approval events."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from .audit import event_body
from .domain import (
    Decision,
    Intent,
    Policy,
    Problem,
    Proposal,
    Snapshot,
    SnapshotEvent,
    Verdict,
    digest,
)
from .policy import decide, simulate
from .schema import Approval, Event, Run


def captured_snapshot(session: Session, run: Run, point: SnapshotEvent | None) -> Snapshot:
    """Resolve a point in this run without consulting the live order or merchant."""
    data = run.snapshot
    if point is not None:
        invalid = Problem("snapshot_event_invalid", "Choose an order observation from this run")
        event = session.get(Event, (run.tenant, point.sequence))
        if (
            event is None
            or event.run_id != run.id
            or event.actor != "runtime"
            or event.kind not in {"order.read", "evidence.changed", "policy.blocked"}
            or event.hash != point.hash
            or event.hash != digest(event_body(event))
        ):
            raise invalid
        data = event.data.get("output" if event.kind == "order.read" else "snapshot")
        # Bind the original intent too, so a changed materialized run cannot
        # pair a different operation with a historical order observation.
        origin = session.scalar(
            select(Event)
            .where(Event.tenant == run.tenant, Event.run_id == run.id)
            .order_by(Event.sequence)
            .limit(1)
        )
        if (
            not data
            or not origin
            or origin.kind != "run.queued"
            or origin.sequence >= event.sequence
            or origin.hash != digest(event_body(origin))
            or origin.data.get("input") != run.intent
            or origin.actor != run.submitter
        ):
            raise invalid
    if not data:
        raise Problem("no_snapshot", "No captured order is available")
    try:
        source = Snapshot.model_validate(data)
    except ValueError as exc:
        raise Problem("snapshot_mismatch", "Order snapshot is inconsistent") from exc
    if source.order_id != run.intent["order_id"]:
        raise Problem("snapshot_mismatch", "Order snapshot is inconsistent")
    return source


def reviewer_binding(approval: Approval) -> str:
    # Bind the exact credential identifier without exporting it to webhook recipients.
    return digest(
        [approval.id, approval.reviewer, approval.reviewer_credential, approval.decided_at]
    )


def _event(session: Session, approval: Approval, kind: str) -> Event | None:
    events = list(
        session.scalars(
            select(Event)
            .where(
                Event.tenant == approval.tenant,
                Event.run_id == approval.run_id,
                Event.kind == kind,
                Event.data["approval_id"].as_string() == approval.id,
            )
            .limit(2)
        )
    )
    if len(events) != 1:
        return None
    event = events[0]
    if (
        event.hash != digest(event_body(event))
        or event.data.get("fingerprint") != approval.fingerprint
    ):
        return None
    return event


def matches(session: Session, run: Run, approval: Approval, *, approved: bool) -> bool:
    """Check historical evidence only. The live order and policy are evaluated separately."""
    try:
        if (
            run.approval_id != approval.id
            or run.id != approval.run_id
            or run.tenant != approval.tenant
        ):
            return False
        proof = approval.evidence
        frozen = Policy.model_validate(proof["policy"])
        intent = Intent.model_validate(run.intent)
        snapshot = Snapshot.model_validate(run.snapshot)
        previous = Decision.model_validate(run.decision)
        checked = decide(
            intent,
            snapshot,
            Proposal.model_validate(run.proposal),
            frozen,
            previous.version,
            run.target,
            run.id,
            refund_reference_hash=run.refund_reference_hash,
            review_required=True,
        )
        if (
            checked != previous
            or checked.verdict != Verdict.APPROVAL
            or checked.fingerprint != approval.fingerprint
            or run.simulation != simulate(intent, snapshot)
            or approval.expires_at != approval.created_at + frozen.approval_ttl_seconds * 1000
        ):
            return False
        displayed = {
            "intent": run.intent,
            "snapshot": run.snapshot,
            "decision": run.decision,
            "simulation": run.simulation,
            "policy": proof["policy"],
            "target": run.target,
            "proposal": run.proposal,
            "submitter": run.submitter,
            **(
                {"refund_reference_hash": run.refund_reference_hash}
                if run.refund_reference_hash
                else {}
            ),
        }
        if digest(proof) != digest(displayed):
            return False
        request = _event(session, approval, "approval.requested")
        if (
            not request
            or request.actor != "runtime"
            or request.data.get("expires_at") != approval.expires_at
        ):
            return False
        # Older events have the operation fingerprint but predate the display commitment.
        if "evidence_hash" in request.data and request.data["evidence_hash"] != digest(proof):
            return False
        if not approved:
            return approval.state == "pending"
        accepted = _event(session, approval, "approval.approved")
        return bool(
            approval.state == "approved"
            and accepted
            and accepted.actor == approval.reviewer
            and accepted.sequence > request.sequence
            and accepted.data.get("comment") == approval.comment
            and accepted.data.get("reviewer_binding", reviewer_binding(approval))
            == reviewer_binding(approval)
        )
    except (KeyError, ValueError, TypeError, AttributeError):
        return False
