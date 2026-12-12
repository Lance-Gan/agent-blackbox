"""Check the reviewed presentation, execution inputs and append-only approval events."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from .audit import event_body
from .domain import Decision, Intent, Policy, Proposal, Snapshot, Verdict, digest
from .policy import decide, simulate
from .schema import Approval, Event, Run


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
