"""Strict JSON decoding at the HTTP, SSE, tool and identity boundaries."""

import json
import math
import time
from collections.abc import Iterator
from typing import Any

import httpx

from .domain import Data

MAX_RESPONSE = 262_144


class DocumentError(ValueError):
    """A remote document failed transport, size or shape checks."""


def _unique(pairs: list[tuple[str, Any]]) -> Data:
    obj: Data = {}
    for key, value in pairs:
        if key in obj:
            raise DocumentError("provider.duplicate_key")
        obj[key] = value
    return obj


def _finite(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise DocumentError("provider.invalid_number")
    return number


def decode_document(body: str | bytes | bytearray) -> Any:
    """Require UTF-8 JSON without duplicate fields, NaN or database-invalid strings."""
    try:
        data = json.loads(
            body if isinstance(body, str) else body.decode("utf-8"),
            object_pairs_hook=_unique,
            parse_constant=_finite,
            parse_float=_finite,
        )
        # Both isolated surrogates and NUL can otherwise fail later at the SQL/audit boundary.
        _validate_strings(data)
        return data
    except DocumentError:
        raise
    except (ValueError, TypeError, RecursionError, AttributeError) as exc:
        raise DocumentError("provider.invalid_response") from exc


def decode_object(body: str | bytes | bytearray) -> Data:
    data = decode_document(body)
    if not isinstance(data, dict):
        raise DocumentError("provider.invalid_response")
    return data


def _validate_strings(item: Any, depth: int = 0) -> None:
    if depth > 64:
        raise DocumentError("provider.limit")
    if isinstance(item, dict):
        for key, value in item.items():
            _validate_strings(key, depth + 1)
            _validate_strings(value, depth + 1)
    elif isinstance(item, list):
        for value in item:
            _validate_strings(value, depth + 1)
    elif isinstance(item, str):
        item.encode("utf-8")
        if "\x00" in item:
            raise DocumentError("provider.invalid_response")


def _chunks(response: httpx.Response) -> Iterator[bytes]:
    # Check BEFORE decoding so compressed data cannot expand beyond our byte budget.
    if response.headers.get("content-encoding", "identity").strip().lower() != "identity":
        raise DocumentError("provider.encoding")
    started, total = time.monotonic(), 0
    for chunk in response.iter_bytes():
        total += len(chunk)
        if total > MAX_RESPONSE or time.monotonic() - started > 20:
            raise DocumentError("provider.limit")
        yield chunk


def _lines(chunks: Iterator[bytes]) -> Iterator[bytes]:
    # Buffer at most the bounded body. CRLF, CR or LF may straddle network chunks.
    line = bytearray()
    cr = False
    for chunk in chunks:
        for byte in chunk:
            if byte == 10 and cr:
                cr = False
                continue
            cr = byte == 13
            if cr or byte == 10:
                yield bytes(line)
                line.clear()
            else:
                line.append(byte)


def bounded_object(response: httpx.Response, *, sse_id: str | None = None) -> Data:
    """Read one object or the matching response on an MCP event stream."""
    chunks = _chunks(response)
    mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if not sse_id or mime != "text/event-stream":
        return decode_object(b"".join(chunks))
    lines: list[bytes] = []
    for line in _lines(chunks):
        if line.startswith(b"data:"):
            lines.append(line[5:].removeprefix(b" "))
        if not line and lines:
            payload = decode_object(b"\n".join(lines))
            if payload.get("id") == sse_id:
                return payload
            lines.clear()
    raise DocumentError("provider.incomplete_stream")
