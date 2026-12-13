"""Shared, type-preserving comparisons for independently verified evaluation evidence."""

from __future__ import annotations

import hashlib

from .audit import AuditIntegrityError, _canonical
from .client import Data


def _digest(value: object) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def _point(event: Data) -> Data:
    return {"sequence": event["sequence"], "hash": event["hash"]}


def _require(condition: object, code: str, event: Data | None = None) -> None:
    if not condition:
        raise AuditIntegrityError(code, event["sequence"] if event else None)


def _equal(left: object, right: object, code: str, event: Data | None = None) -> None:
    # Python considers 0 == False, which would weaken typed output assertions.
    _require(_canonical(left) == _canonical(right), code, event)
