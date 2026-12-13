"""Stream an entire workspace event prefix and verify it without a server or token."""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import Callable
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import IO, Any, BinaryIO, cast

from .client import Blackbox, Data

FORMAT = "agent-blackbox-audit-v1"
GENESIS = "0" * 64
MAX_RECORD = 1_048_576
FIELDS = {"tenant", "sequence", "run_id", "at", "kind", "actor", "data", "previous_hash", "hash"}


class AuditIntegrityError(ValueError):
    def __init__(self, code: str, sequence: int | None = None):
        self.code, self.sequence = code, sequence
        super().__init__(code)


def _canonical(value: object) -> bytes:
    try:
        return json.dumps(
            value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
    except (ValueError, TypeError, RecursionError) as exc:
        raise AuditIntegrityError("noncanonical_record") from exc


def _unique(pairs: list[tuple[str, Any]]) -> Data:
    result: Data = {}
    for key, value in pairs:
        if key in result:
            raise AuditIntegrityError("duplicate_field")
        result[key] = value
    return result


def _parse(raw: bytes, sequence: int | None = None) -> Data:
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
    except (ValueError, RecursionError) as exc:
        raise AuditIntegrityError("invalid_json", sequence) from exc
    if not isinstance(value, dict):
        raise AuditIntegrityError("invalid_record", sequence)
    return cast(Data, value)


def _anchor(data: Data) -> Data:
    if (
        set(data) != {"format", "tenant", "sequence", "hash"}
        or data["format"] != FORMAT
        or not isinstance(data["tenant"], str)
        or not re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", data["tenant"])
        or type(data["sequence"]) is not int
        or not 0 <= data["sequence"] < 2**63
        or not isinstance(data["hash"], str)
        or not re.fullmatch("[a-f0-9]{64}", data["hash"])
        or (data["sequence"] == 0 and data["hash"] != GENESIS)
    ):
        raise AuditIntegrityError("invalid_checkpoint")
    return data


def _check_event(event: Data, tenant: str, expected: int, previous: str) -> str:
    if (
        not isinstance(event, dict)
        or set(event) != FIELDS
        or type(event["sequence"]) is not int
        or event["sequence"] != expected
        or event["tenant"] != tenant
        or event["previous_hash"] != previous
        or type(event["at"]) is not int
        or not isinstance(event["data"], dict)
        or not all(isinstance(event[f], str) for f in ("kind", "actor"))
        or not (event["run_id"] is None or isinstance(event["run_id"], str))
    ):
        raise AuditIntegrityError("event_chain_mismatch", expected)
    encoded = _canonical({key: value for key, value in event.items() if key != "hash"})
    calculated = hashlib.sha256(encoded).hexdigest()
    if calculated != event["hash"]:
        raise AuditIntegrityError("event_hash_mismatch", expected)
    return calculated


def _read_record(stream: BinaryIO, sequence: int) -> Data:
    raw = stream.readline(MAX_RECORD + 1)
    if not raw:
        raise AuditIntegrityError("truncated_export", sequence)
    if len(raw) > MAX_RECORD:
        raise AuditIntegrityError("oversize_record", sequence)
    event = _parse(raw, sequence)
    if raw != _canonical(event) + b"\n":
        raise AuditIntegrityError("noncanonical_record", sequence)
    return event


def verify_export(
    path: Path | str,
    *,
    checkpoint: Path | str | None = None,
    _visit: Callable[[Data], None] | None = None,
) -> Data:
    """Check one complete NDJSON prefix, optionally pinning a separately held earlier head."""
    trusted = None
    if checkpoint is not None:
        with Path(checkpoint).open("rb") as saved:
            raw = saved.read(4097)
        if len(raw) > 4096:
            raise AuditIntegrityError("invalid_checkpoint")
        trusted = _anchor(_parse(raw))
    with Path(path).open("rb") as stream:
        header = _anchor(_read_record(stream, 0))
        return _verify_events(stream, header, trusted, _visit)


def _verify_events(
    stream: BinaryIO,
    header: Data,
    trusted: Data | None,
    visit: Callable[[Data], None] | None = None,
) -> Data:
    """Continue from a parsed header on the same open file, without re-reading its path."""
    tenant, count = header["tenant"], header["sequence"]
    if trusted and (trusted["tenant"] != tenant or trusted["sequence"] > count):
        raise AuditIntegrityError("checkpoint_outside_export")
    previous = GENESIS
    for seq in range(1, count + 1):
        event = _read_record(stream, seq)
        previous = _check_event(event, tenant, seq, previous)
        if trusted and seq == trusted["sequence"] and trusted["hash"] != previous:
            raise AuditIntegrityError("checkpoint_mismatch", seq)
        # Internal evidence collectors must not publish anything until the entire
        # stream and its trusted head have been checked.
        if visit is not None:
            visit(event)
    if previous != header["hash"] or stream.read(1):
        raise AuditIntegrityError("head_mismatch", count)
    return {
        "valid": True,
        "tenant": tenant,
        "checked": count,
        "hash": previous,
        "independently_pinned_through": trusted["sequence"] if trusted else None,
    }


def _publish(handle: IO[bytes], name: str, path: Path) -> None:
    handle.flush()
    os.fsync(handle.fileno())
    # Hard-link a completed private file, never replace an existing audit record.
    os.link(name, path)


def export_audit(
    client: Blackbox,
    path: Path | str,
    *,
    checkpoint: Path | str | None = None,
    page_size: int = 200,
) -> Data:
    """Capture a verified finite prefix, excluding concurrent appends after capture."""
    if not 1 <= page_size <= 200:
        raise ValueError("page_size must be within 1 to 200")
    output = Path(path)
    target = Path(checkpoint) if checkpoint is not None else None
    if target and (target.resolve() == output.resolve() or target.exists()):
        raise FileExistsError("Choose a new, separate checkpoint file")
    tenant = client.me()["tenant"]
    head = client.verify_audit()
    if head.get("valid") is not True:
        raise AuditIntegrityError("server_chain_invalid", head.get("first_invalid"))
    header = _anchor(
        {"format": FORMAT, "tenant": tenant, "sequence": head["checked"], "hash": head["hash"]}
    )
    encoded = _canonical(header) + b"\n"
    seen, previous = 0, GENESIS
    with NamedTemporaryFile(dir=output.parent, prefix=".bb-export-") as raw:
        raw.write(encoded)
        while seen < header["sequence"]:
            limit = min(page_size, header["sequence"] - seen)
            page = client.events(after=seen, limit=limit)
            if not page or len(page) > limit:
                raise AuditIntegrityError("invalid_event_page", seen + 1)
            for event in page:
                previous = _check_event(event, tenant, seen + 1, previous)
                line = _canonical(event) + b"\n"
                if len(line) > MAX_RECORD:
                    raise AuditIntegrityError("oversize_record", seen + 1)
                raw.write(line)
                seen += 1
        if previous != header["hash"]:
            raise AuditIntegrityError("head_mismatch", seen)
        _publish(raw.file, raw.name, output)
    if target:
        with NamedTemporaryFile(dir=target.parent, prefix=".bb-checkpoint-") as anchor:
            anchor.write(encoded)
            _publish(anchor.file, anchor.name, target)
    return {"valid": True, "tenant": tenant, "checked": seen, "hash": previous}
