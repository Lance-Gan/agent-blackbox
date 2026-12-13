"""Native tool implementations and the final transactional write boundary."""

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..domain import Problem, now_ms
from ..schema import AgentSession, Inventory, Reservation
from .catalog import validate_values
from .contracts import MAX_NUMBER, Manifest, Pending, Values


def read_native(session: Session, tenant: str, name: str, args: Values) -> Values:
    if name == "delivery.quote":
        quantities = {"east": (700, 1), "south": (900, 2), "north": (1200, 3), "west": (1800, 4)}
        base, days = quantities[str(args["region"])]
        grams = int(args["quantity"]) * int(args["weight_grams"])
        return {"fee_cents": base + max(0, (grams - 1) // 1000) * 300, "eta_days": days}
    if name not in ("catalog.lookup", "inventory.check"):
        raise Problem("runtime.tool_denied", "Not a native read", 403)
    item = session.get(Inventory, (tenant, args["sku"]))
    if item is None:
        raise Problem("runtime.product_missing", "Product does not exist", 404)
    if name == "catalog.lookup":
        return {
            "product": item.name,
            "warehouse": item.warehouse,
            "weight_grams": item.weight_grams,
        }
    if item.warehouse != args["warehouse"]:
        raise Problem("runtime.stock_changed", "Warehouse has changed")
    return {"available": item.available, "stock_version": item.version}


def expected(session_id: str, args: Values) -> Values:
    count = int(args["quantity"])
    remaining = int(args["available"]) - count
    if remaining < 0:
        raise Problem("runtime.stock_insufficient", "Insufficient available stock")
    return {
        "reservation_id": session_id,
        "reserved": count,
        "remaining": remaining,
        "version": int(args["stock_version"]) + 1,
    }


def project(session_id: str, spec: Manifest, proposal: Pending) -> Values:
    args = proposal.arguments
    if spec.driver == "native" and spec.name == "inventory.reserve":
        return expected(session_id, args)
    if spec.driver != "https-action" or spec.effect != "write" or spec.name != proposal.tool:
        raise Problem("runtime.tool_denied", "No verified write contract", 403)
    resource = args["resource_id"]
    version = args["expected_version"]
    if (
        not isinstance(resource, str)
        or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}", resource)
        or type(version) is not int
        or not 0 <= version < MAX_NUMBER
    ):
        raise Problem("runtime.record_invalid", "Invalid record ID or version")
    result: Values = {key: value for key, value in args.items() if key != "expected_version"}
    result["version"] = version + 1
    validate_values(spec.outputs, result)
    return result


def reserve(session: Session, row: AgentSession, proposal: Pending) -> None:
    if row.source or row.replay is not None or proposal.tool != "inventory.reserve":
        raise Problem("runtime.tool_denied", "Live inventory write not permitted", 403)
    args = proposal.arguments
    item = session.scalar(
        select(Inventory)
        .where(Inventory.tenant == row.tenant, Inventory.sku == args["sku"])
        .with_for_update()
    )
    if (
        item is None
        or item.version != args["stock_version"]
        or item.available != args["available"]
        or item.warehouse != args["warehouse"]
    ):
        raise Problem("runtime.stock_changed", "Stock changed after observation")
    result = expected(row.id, args)
    item.available = int(result["remaining"])
    item.version = int(result["version"])
    session.add(
        Reservation(
            session_id=row.id,
            tenant=row.tenant,
            sku=item.sku,
            version=item.version,
            quantity=int(result["reserved"]),
            remaining=item.available,
            created_at=now_ms(),
        )
    )
    session.flush()


def receipt(session: Session, row: AgentSession, proposal: Pending) -> Values:
    item = session.get(Reservation, row.id)
    if not item or item.tenant != row.tenant or item.sku != proposal.arguments["sku"]:
        raise Problem("runtime.receipt_mismatch", "Reservation receipt is missing")
    data: Values = {
        "reservation_id": item.session_id,
        "reserved": item.quantity,
        "remaining": item.remaining,
        "version": item.version,
    }
    if data != expected(row.id, proposal.arguments):
        raise Problem("runtime.receipt_mismatch", "Receipt differs from the authorized action")
    return data
