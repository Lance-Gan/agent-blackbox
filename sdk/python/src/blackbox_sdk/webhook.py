"""Authenticate incoming Agent Blackbox deliveries before reading event JSON."""

from __future__ import annotations

import hashlib
import hmac
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass

from .audit import FIELDS, MAX_RECORD, AuditIntegrityError, _parse
from .client import Data

HEADERS = ("x-blackbox-timestamp", "x-blackbox-delivery", "x-blackbox-signature")


class WebhookError(ValueError):
    """The delivery must not be processed. No signature or event data is included."""


@dataclass(frozen=True)
class VerifiedWebhook:
    delivery_id: str
    timestamp: int
    event: Data


def verify_webhook(
    headers: Mapping[str, str], body: bytes, *, secret: str, tenant: str, now: int | None = None
) -> VerifiedWebhook:
    """Authenticate the original bytes and a five-minute timestamp window.

    The caller must durably deduplicate by (tenant, delivery_id) before processing.
    now is trusted wall time in seconds, never an argument supplied by the sender.
    """
    clock = int(time.time()) if now is None else now
    if (
        not isinstance(secret, str)
        or len(secret) < 32
        or not isinstance(tenant, str)
        or not re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", tenant)
        or type(clock) is not int
        or clock < 0
    ):
        raise ValueError("Invalid webhook verifier configuration")
    values: dict[str, str] = {}
    for name, value in headers.items():
        key = name.lower()
        if key in HEADERS:
            if key in values or not isinstance(value, str):
                raise WebhookError("Invalid webhook headers")
            values[key] = value
    stamp, identifier, signature = (values.get(key, "") for key in HEADERS)
    if (
        not isinstance(body, bytes)
        or not 0 < len(body) <= MAX_RECORD
        or not re.fullmatch(r"[1-9][0-9]{0,11}", stamp)
        or not re.fullmatch(r"wh_[0-9a-f]{32}", identifier)
        or not re.fullmatch(r"v1=[0-9a-f]{64}", signature)
        or abs(clock - int(stamp)) > 300
    ):
        raise WebhookError("Invalid webhook delivery")
    framed = f"{stamp}.{identifier}.".encode("ascii") + body
    expected = "v1=" + hmac.new(secret.encode("utf-8"), framed, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise WebhookError("Invalid webhook delivery")
    try:
        event = _parse(body)
    except AuditIntegrityError:
        raise WebhookError("Invalid webhook event") from None
    if (
        set(event) != FIELDS
        or event["tenant"] != tenant
        or type(event["sequence"]) is not int
        or not 0 < event["sequence"] < 2**53
        or type(event["at"]) is not int
        or not 0 <= event["at"] < 2**53
        or any(not isinstance(event[key], str) for key in ("kind", "actor"))
        or (event["run_id"] is not None and not isinstance(event["run_id"], str))
        or not isinstance(event["data"], dict)
        or any(
            not isinstance(event[key], str) or not re.fullmatch("[a-f0-9]{64}", event[key])
            for key in ("hash", "previous_hash")
        )
    ):
        raise WebhookError("Invalid webhook event")
    return VerifiedWebhook(identifier, int(stamp), event)
