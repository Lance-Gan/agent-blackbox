"""Transactional outbox. Deliveries are at least once, with a stable signed event ID."""

import hashlib
import hmac

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from .audit import record, serialize_event
from .config import Settings
from .db import Database
from .domain import Actor, Data, Problem, Role, canonical, digest, now_ms, uid
from .schema import Delivery, Event

MAX_ATTEMPTS = 6


def describe_delivery(row: Delivery) -> Data:
    return {
        name: getattr(row, name)
        for name in ("id", "sequence", "state", "attempts", "due_at", "error")
    }


def redeliver(session: Session, actor: Actor, delivery_id: str, config: Settings) -> Data:
    actor.require(Role.ADMIN)
    item = session.scalar(
        select(Delivery)
        .where(Delivery.tenant == actor.tenant, Delivery.id == delivery_id)
        .with_for_update()
    )
    if not item:
        raise Problem("delivery_not_found", "Delivery not found", 404)
    if item.state != "dead":
        raise Problem("delivery_active", "Only dead letters can be requeued")
    destination = config.webhook(actor.tenant)
    if not destination or item.destination != digest(destination):
        raise Problem(
            "delivery_destination_changed", "Restore the original destination before retrying"
        )
    item.lease = None
    item.state, item.due_at, item.attempts, item.error = "pending", now_ms(), 0, None
    record(session, actor.tenant, "webhook.requeued", actor.subject, {"delivery_id": item.id})
    return describe_delivery(item)


def signature(secret: str, stamp: str, delivery_id: str, body: bytes) -> str:
    signed = f"{stamp}.{delivery_id}.".encode() + body
    return "v1=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()


class Dispatcher:
    def __init__(self, db: Database, config: Settings, client: httpx.Client):
        self.db, self.config, self.client = db, config, client

    def tick(self) -> bool:
        if not self.config.webhook_url or not self.config.webhook_secret:
            return False
        now = now_ms()
        with self.db.transaction(write=True) as session:
            item = session.scalar(
                select(Delivery)
                .where(
                    Delivery.tenant == self.config.integration_tenant,
                    Delivery.state.in_(("pending", "sending")),
                    Delivery.due_at <= now,
                )
                .order_by(Delivery.due_at, Delivery.sequence)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if not item:
                return False
            if item.attempts >= MAX_ATTEMPTS:
                # The last process may have died after transmitting the payload.
                item.state, item.error, item.lease = "dead", "webhook.lease_exhausted", None
                return True
            event = session.get(Event, (item.tenant, item.sequence))
            if not event or item.destination != digest(self.config.webhook_url):
                item.state, item.error, item.lease = "dead", "webhook.destination_changed", None
                return True
            item.state, item.lease = "sending", uid("outbox")
            item.due_at = now + 60_000
            item.attempts += 1
            body = canonical(serialize_event(event)).encode()
        stamp = str(now_ms() // 1000)
        secret = self.config.webhook_secret.get_secret_value()
        headers = {
            "X-Blackbox-Signature": signature(secret, stamp, item.id, body),
            "X-Blackbox-Timestamp": stamp,
            "X-Blackbox-Delivery": item.id,
            "Content-Type": "application/json",
        }
        error = None
        try:
            with self.client.stream(
                "POST",
                self.config.webhook_url,
                content=body,
                headers=headers,
                follow_redirects=False,
                timeout=5.0,
            ) as response:
                if not response.is_success:
                    error = f"http.{response.status_code}"
        except httpx.HTTPError:
            error = "webhook.transport"
        with self.db.transaction(write=True) as session:
            current = session.get(Delivery, item.id, with_for_update=True)
            if not current or item.lease != current.lease:
                return True
            current.lease, current.error = None, error
            if error:
                current.due_at = now_ms() + min(300_000, 2000 * 2 ** (item.attempts - 1))
                current.state = "dead" if item.attempts >= MAX_ATTEMPTS else "pending"
            else:
                current.state = "delivered"
                current.due_at = now_ms()
        return True
