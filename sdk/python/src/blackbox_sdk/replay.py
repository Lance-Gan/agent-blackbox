"""Match a Time Machine event index to a full, independently anchored workspace archive."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from ._proof import _equal, _point, _require
from .attestation import verify_signed_export
from .audit import MAX_RECORD, _parse, verify_export
from .client import Data

FORMAT = "blackbox.replay-range.v1"
_FIELDS = {"sequence", "hash", "kind", "at"}
_MAX_SAFE = 2**53 - 1  # Exact integers shared by the browser and offline readers.


def _load(path: Path | str) -> Data:
    with Path(path).open("rb") as stream:
        raw = stream.read(2 * MAX_RECORD + 1)
    _require(len(raw) <= 2 * MAX_RECORD, "oversize_replay_index")
    data = _parse(raw)
    source, rows, elapsed = data.get("source"), data.get("events"), data.get("elapsed_ms")
    _require(
        set(data) == {"format", "source", "events", "elapsed_ms"}
        and data["format"] == FORMAT
        and isinstance(source, dict)
        and set(source) == {"kind", "id"}
        and source["kind"] in ("session", "order")
        and isinstance(source["id"], str)
        and re.fullmatch(
            ("ses_" if source["kind"] == "session" else "run_") + "[0-9a-f]{32}", source["id"]
        )
        and isinstance(rows, list)
        and 2 <= len(rows) <= 4096
        and (elapsed is None or (type(elapsed) is int and 0 <= elapsed <= _MAX_SAFE)),
        "invalid_replay_index",
    )
    previous = 0
    for row in data["events"]:
        _require(
            isinstance(row, dict)
            and set(row) == _FIELDS
            and type(row["sequence"]) is int
            and previous < row["sequence"] <= _MAX_SAFE
            and type(row["at"]) is int
            and 0 <= row["at"] <= _MAX_SAFE
            and isinstance(row["hash"], str)
            and re.fullmatch("[0-9a-f]{64}", row["hash"])
            and isinstance(row["kind"], str),
            "invalid_replay_event",
        )
        previous = row["sequence"]
    return data


class _Range:
    def __init__(
        self,
        index: Path | str,
        source_id: str | None,
        start_hash: str | None,
        end_hash: str | None,
    ):
        self.index = _load(index)
        self.source = self.index["source"]
        self.events: list[Data] = self.index["events"]
        self.first, self.last = self.events[0], self.events[-1]
        if source_id is not None:
            _require(self.source["id"] == source_id, "replay_source_mismatch")
        if start_hash is not None or end_hash is not None:
            _require(
                self.first["hash"] == start_hash and self.last["hash"] == end_hash,
                "replay_endpoints_mismatch",
            )
        self.matched = 0
        self.seen = False
        self.prior = hashlib.sha256(b"[")
        self.awaiting_review = False
        self.clock_ordered = True
        self.review_ms = 0
        self.recoveries = 0
        self.reviews = 0
        self.max_gap = 0
        self.gap: Data | None = None

    def visit(self, event: Data) -> None:
        # The visitor is called only on events whose hashes have been recomputed. It never
        # publishes partial results or retains raw data outside this invocation.
        seq, data, name = event["sequence"], event["data"], event["kind"]
        if seq > self.last["sequence"]:
            return
        if self.source["kind"] == "session":
            if data.get("session_id") != self.source["id"] or not name.startswith("runtime."):
                return
            # Sessions commit to the canonical list of all prior sequence numbers.
            # Extend a streaming digest to avoid re-encoding a growing prefix on each event.
            prior = self.prior.copy()
            prior.update(b"]")
            _require(
                event["run_id"] is None
                and (name == "runtime.started") == (not self.seen)
                and data.get("prior") == prior.hexdigest(),
                "replay_session_history_mismatch",
                event,
            )
            self.prior.update((("," if self.seen else "") + str(seq)).encode("ascii"))
        elif event["run_id"] != self.source["id"]:
            return
        else:
            _require(
                (name == "run.queued") == (not self.seen), "replay_order_history_mismatch", event
            )
        self.seen = True
        # simulation.completed may already carry awaiting_approval before the request is issued.
        was_waiting = self.awaiting_review
        self.awaiting_review = data.get("status") == "awaiting_approval" and (
            was_waiting or name in ("approval.requested", "runtime.approval_requested")
        )
        if seq < self.first["sequence"]:
            return
        _require(self.matched < len(self.events), "replay_unlisted_event", event)
        _equal(
            {key: event[key] for key in _FIELDS},
            self.events[self.matched],
            "replay_event_mismatch",
            event,
        )
        if self.matched:
            previous = self.events[self.matched - 1]
            ms = event["at"] - previous["at"]
            if ms < 0:
                self.clock_ordered = False
            if was_waiting:
                self.review_ms += ms
            if ms > self.max_gap:
                self.max_gap = ms
                self.gap = {"from": previous["sequence"], "through": seq, "ms": ms}
        if name in ("runtime.recovered", "lease.recovered"):
            self.recoveries += 1
        if name.startswith("approval.") or name in (
            "runtime.approval_requested",
            "runtime.approved",
            "runtime.rejected",
        ):
            self.reviews += 1
        self.matched += 1

    def finish(self, result: Data) -> Data:
        _require(
            result["independently_pinned_through"] == result["checked"], "replay_unpinned_head"
        )
        _require(self.matched == len(self.events), "incomplete_replay_range")
        elapsed = self.last["at"] - self.first["at"] if self.clock_ordered else None
        _equal(elapsed, self.index["elapsed_ms"], "replay_timing_mismatch")
        return {
            **result,
            "source": self.source,
            "start": _point(self.first),
            "end": _point(self.last),
            "events_in_range": self.matched,
            "elapsed_ms": elapsed,
            "longest_gap": self.gap if self.clock_ordered else None,
            "review_wait_ms": self.review_ms if self.clock_ordered else None,
            "review_events": self.reviews,
            "recoveries": self.recoveries,
        }


def verify_replay(
    index: Path | str,
    archive: Path | str,
    *,
    checkpoint: Path | str,
    source_id: str | None = None,
    start_hash: str | None = None,
    end_hash: str | None = None,
) -> Data:
    """Check a complete task interval against a trusted head, optionally pinning both endpoints."""
    evidence = _Range(index, source_id, start_hash, end_hash)
    result = verify_export(archive, checkpoint=checkpoint, _visit=evidence.visit)
    return evidence.finish(result)


def verify_signed_replay(
    index: Path | str,
    archive: Path | str,
    *,
    tenant: str,
    signer: str,
    allowed_signers: Path | str,
    signature: Path | str,
    min_sequence: int = 0,
    revocations: Path | str | None = None,
    source_id: str | None = None,
    start_hash: str | None = None,
    end_hash: str | None = None,
) -> Data:
    """Verify the interval and the detached OpenSSH signature on the exact archive head."""
    evidence = _Range(index, source_id, start_hash, end_hash)
    result = verify_signed_export(
        archive,
        tenant=tenant,
        signer=signer,
        allowed_signers=allowed_signers,
        signature=signature,
        min_sequence=min_sequence,
        revocations=revocations,
        _visit=evidence.visit,
    )
    return evidence.finish(result)
