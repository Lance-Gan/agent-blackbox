"""The only local business write boundary. Remote connectors use the same authorization."""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from .commands import approval_for, invalidate
from .domain import (
    Decision,
    Fault,
    Intent,
    Proposal,
    Receipt,
    Role,
    Snapshot,
    Tool,
    Verdict,
    now_ms,
)
from .evidence import matches
from .identity import active_role
from .policy import decide
from .ports import Refused
from .schema import LedgerEntry, Order, Run, Tenant
from .simulation import policy_for


def snapshot_of(order: Order) -> Snapshot:
    return Snapshot.model_validate(
        {
            "order_id": order.id,
            "version": order.version,
            "paid_cents": order.paid_cents,
            "refunded_cents": order.refunded_cents,
            "state": order.state,
        }
    )


def read_local(session: Session, run: Run, *, lock: bool = False) -> Snapshot:
    if run.sandbox and run.snapshot:
        snapshot = Snapshot.model_validate(run.snapshot)
    else:
        order = session.get(Order, (run.tenant, run.intent["order_id"]), with_for_update=lock)
        if not order:
            raise Refused("order.not_found")
        snapshot = snapshot_of(order)
    if run.sandbox and run.fault == Fault.ORDER_FROZEN:
        return snapshot.model_copy(update={"state": "frozen"})
    return snapshot


@dataclass(frozen=True)
class Gate:
    result: Decision
    snapshot: Snapshot
    action: str


def authorize(
    session: Session,
    run: Run,
    workspace: Tenant,
    observed: Snapshot | None,
    *,
    require_credential: bool,
) -> Gate:
    """Called inside the fenced transaction. A changed snapshot cannot inherit an approval."""
    intent = Intent.model_validate(run.intent)
    snap = observed if observed else read_local(session, run, lock=True)
    rules, revision = policy_for(session, run, workspace)
    previous = Decision.model_validate(run.decision)
    decision = decide(
        intent,
        snap,
        Proposal.model_validate(run.proposal),
        rules,
        revision,
        run.target,
        run.id,
        refund_reference_hash=run.refund_reference_hash,
        review_required=bool(run.approval_id) or previous.verdict == Verdict.APPROVAL,
    )
    if decision.verdict == Verdict.DENY:
        invalidate(session, run)
        return Gate(decision, snap, "deny")
    if previous.fingerprint != decision.fingerprint:
        invalidate(session, run)
        return Gate(decision, snap, "resimulate")
    if run.sandbox:
        return Gate(decision, snap, "shadow")
    if decision.verdict == Verdict.APPROVAL or previous.verdict == Verdict.APPROVAL:
        if not run.approval_id:
            return Gate(decision, snap, "deny")
        approval = approval_for(session, run.tenant, run.approval_id, lock=True)
        if (
            approval.state != "approved"
            or approval.fingerprint != decision.fingerprint
            or approval.run_id != run.id
            or not approval.reviewer
            or approval.reviewer == run.submitter
        ):
            return Gate(decision, snap, "deny")
        key = approval.reviewer_credential
        if (require_credential and not key) or (
            key
            and not active_role(
                session,
                key,
                tenant=run.tenant,
                subject=approval.reviewer,
                role=Role.REVIEWER,
                lock=True,
            )
        ):
            invalidate(session, run)
            return Gate(decision, snap, "reviewer_inactive")
        if approval.expires_at <= now_ms():
            invalidate(session, run, "expired")
            return Gate(decision, snap, "expired")
        if not matches(session, run, approval, approved=True):
            invalidate(session, run)
            return Gate(decision, snap, "integrity")
    if intent.tool != Tool.REFUND:
        return Gate(decision, snap, "deny")
    return Gate(decision, snap, "dispatch" if observed else "ledger")


def apply_ledger(session: Session, run: Run, gate: Gate) -> Receipt:
    if gate.action != "ledger" or run.target != "ledger" or run.sandbox:
        raise Refused("gateway.invalid_target")
    order = session.get(Order, (run.tenant, gate.snapshot.order_id), with_for_update=True)
    if not order or snapshot_of(order) != gate.snapshot:
        raise Refused("order.changed")
    amount = Intent.model_validate(run.intent).amount_cents
    order.refunded_cents += amount
    order.version += 1
    receipt = Receipt(
        operation_id=run.id, order_id=order.id, version=order.version, amount_cents=amount
    )
    session.add(
        LedgerEntry(
            run_id=run.id,
            tenant=run.tenant,
            order_id=order.id,
            amount_cents=amount,
            version=order.version,
            created_at=now_ms(),
        )
    )
    return receipt


def read_ledger_receipt(session: Session, run: Run) -> Receipt | None:
    entry = session.get(LedgerEntry, run.id)
    if not entry or entry.tenant != run.tenant:
        return None
    return Receipt(
        operation_id=entry.run_id,
        order_id=entry.order_id,
        amount_cents=entry.amount_cents,
        version=entry.version,
    )


def expected_receipt(run: Run) -> Receipt:
    snap = Snapshot.model_validate(run.snapshot)
    return Receipt(
        operation_id=run.id,
        order_id=snap.order_id,
        version=snap.version + 1,
        amount_cents=Intent.model_validate(run.intent).amount_cents,
    )
