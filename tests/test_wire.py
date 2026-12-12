"""Protocol tests exercise actual streamed chunks, including incomplete responses."""

import httpx
import pytest
from fastapi.testclient import TestClient

from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.connectors import HttpConnector
from blackbox.ports import Refused
from blackbox.wire import MAX_RESPONSE, DocumentError, bounded_object, decode_object


class Stream(httpx.SyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks

    def __iter__(self):
        yield from self.chunks


def events(chunks):
    return httpx.Response(
        200, headers={"content-type": "text/event-stream; charset=utf-8"}, stream=Stream(chunks)
    )


@pytest.mark.parametrize("separator", ["\r\n", "\n", "\r"])
def test_sse_split_unicode_and_frames(separator):
    payload = separator.join(
        [
            ": waiting",
            'data: {"id":"other"}',
            "",
            "event: message",
            'data: {"id":"event",',
            'data: "value":"退款"}',
            "",
            "",
        ]
    ).encode()
    response = events(payload[i : i + 1] for i in range(len(payload)))
    assert bounded_object(response, sse_id="event") == {"id": "event", "value": "退款"}


def test_sse_refuses_overlong_unterminated_line_before_eof():
    def chunks():
        yield b"data: "
        yield "验".encode() * (MAX_RESPONSE // 3)
        pytest.fail("consumer read past its byte limit")

    with pytest.raises(DocumentError, match=r"provider\.limit"):
        bounded_object(events(chunks()), sse_id="not-seen")


def test_sse_response_deadline_and_incomplete_frame(monkeypatch):
    import blackbox.wire as wire

    with pytest.raises(DocumentError, match="incomplete_stream"):
        bounded_object(events([b'data: {"id":"match"}\n']), sse_id="match")
    times = iter([0, 10, 21])
    monkeypatch.setattr(wire, "time", type("Timer", (), {"monotonic": lambda: next(times)}))
    with pytest.raises(DocumentError, match=r"provider\.limit"):
        bounded_object(events([b": tick\n", b": tick\n"]), sse_id="match")


def test_provider_unsupported_compression_is_rejected_without_decoding():
    def read():
        pytest.fail("must check encoding before decoding")
        yield b"invalid"

    def merchant(req):
        assert req.headers["accept-encoding"] == "identity"
        return httpx.Response(200, headers={"content-encoding": "gzip"}, stream=Stream(read()))

    with (
        httpx.Client(transport=httpx.MockTransport(merchant)) as client,
        pytest.raises(Refused, match=r"provider\.encoding"),
    ):
        HttpConnector("https://payments.example", "test", client).read("ORD-7829")


@pytest.mark.parametrize(
    "body",
    [
        b'{"intent":{"amount_cents":1,"amount_cents":2}}',
        b'{"intent":{"tool":"records.delete","\\u0074ool":"orders.lookup"}}',
        b'{"reason":"\\ud800"}',
        b'{"item":"\\u0000"}',
        b'{"item":1e309}',
        b'{"item":NaN}',
        b'{"item":-Infinity}',
        b'{"item":"\xff"}',
        b'{"item":' + b"[" * 70 + b"]" * 70 + b"}",
    ],
)
def test_unambiguous_wire_format(database, body):
    with pytest.raises(DocumentError):
        decode_object(body)
    cfg = Settings(_env_file=None)
    with TestClient(create_app(cfg, database), base_url=cfg.public_url) as client:
        response = client.post(
            "/v1/runs", content=body, headers={"content-type": "application/json"}
        )
        assert response.status_code == 422
        assert response.json()["code"] == "validation"
        assert response.json()["request_id"] == response.headers["X-Request-Id"]
        assert "amount_cents" not in response.text


def test_duplicate_request_identity_rejected(database):
    cfg = Settings(_env_file=None)
    with TestClient(create_app(cfg, database), base_url=cfg.public_url) as client:
        result = client.get("/v1/me", headers=[("Authorization", "a"), ("authorization", "b")])
        assert result.status_code == 400 and result.json()["code"] == "duplicate_header"
