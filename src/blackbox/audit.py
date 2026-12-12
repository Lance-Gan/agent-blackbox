"""Tenant-local event sequence and transactional webhook outbox."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from .domain import Data, digest, now_ms, uid
from .schema import AuditHead, Delivery, Event, Run


def event_body(event: Event) -> Data:
    return {
        "tenant": event.tenant,
        "sequence": event.sequence,
        "run_id": event.run_id,
        "at": event.at,
        "kind": event.kind,
        "actor": event.actor,
        "data": event.data,
        "previous_hash": event.previous_hash,
    }


def serialize_event(event: Event) -> Data:
    return {**event_body(event), "hash": event.hash}


def record(
    session: Session,
    tenant: str,
    kind: str,
    actor: str,
    data: Data,
    *,
    run: Run | None = None,
    webhook: str | None = None,
) -> Event:
    if run and tenant != run.tenant:
        raise ValueError("Cross-tenant event")
    # Acquire last, after business data locks. All callers share the same lock order.
    head = session.scalar(
        select(AuditHead)
        .where(AuditHead.tenant == tenant)
        .execution_options(populate_existing=True)
        .with_for_update()
    )
    if head is None:
        raise RuntimeError("Missing audit head")
    at = now_ms()
    if run:
        run.updated_at = at
        data = {**data, "step": run.step, "status": run.status}
    event = Event(
        tenant=tenant,
        sequence=head.sequence + 1,
        run_id=run.id if run else None,
        at=at,
        kind=kind,
        actor=actor,
        data=data,
        previous_hash=head.hash,
    )
    event.hash = digest(event_body(event))
    head.sequence = event.sequence
    head.hash = event.hash
    session.add(event)
    session.flush()
    if webhook:
        session.add(
            Delivery(
                id=uid("wh"),
                tenant=tenant,
                sequence=event.sequence,
                destination=digest(webhook),
                state="pending",
                due_at=at,
            )
        )
    return event


def verify_chain(session: Session, tenant: str) -> Data:
    head = session.get(AuditHead, tenant)
    if not head:
        raise RuntimeError("Missing audit head")
    # Verify through a captured high-water mark, allowing concurrent appends.
    events = session.scalars(
        select(Event)
        .where(Event.tenant == tenant, Event.sequence <= head.sequence)
        .order_by(Event.sequence)
        .execution_options(yield_per=256)
    )
    previous = "0" * 64
    count = 0
    for event in events:
        if (
            event.sequence != count + 1
            or event.previous_hash != previous
            or digest(event_body(event)) != event.hash
        ):
            return {"valid": False, "checked": count, "first_invalid": count + 1}
        previous = event.hash
        count += 1
    valid = count == head.sequence and previous == head.hash
    return {
        "valid": valid,
        "checked": count,
        "hash": previous,
        "first_invalid": None if valid else count + 1,
    }
