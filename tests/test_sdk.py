from io import BytesIO
from urllib.error import HTTPError, URLError
from urllib.request import Request

import pytest
from blackbox_sdk import Blackbox, BlackboxError


@pytest.mark.parametrize(
    "base",
    [
        "http://bad.example",
        "https://token@example.org",
        "file:///tmp/example",
        "https://example.com/api",
    ],
)
def test_sdk_restricts_targets(base):
    with pytest.raises(ValueError):
        Blackbox(base, token="test")


@pytest.mark.parametrize("amount", [0, -1, True, 0.001, "100", 2_000_000_000])
def test_sdk_amount_and_key_validation(amount):
    client = Blackbox(demo=True)
    with pytest.raises(ValueError):
        client.refund("ORD", amount, key="unit")
    with pytest.raises(ValueError):
        client.refund("ORD", 120, key="line\nbreak")
    with pytest.raises(ValueError):
        client.get_run("../other")


def test_sdk_errors(monkeypatch):
    with pytest.raises(ValueError):
        Blackbox()
    with pytest.raises(ValueError):
        Blackbox(token="token", demo=True)
    client = Blackbox(token="secret")

    def fail(req: Request, timeout):
        assert req.get_header("Authorization") == "Bearer secret"
        raise HTTPError(
            req.full_url,
            409,
            "Conflict",
            {"X-Request-Id": "ident"},
            BytesIO(b'{"code":"key_conflict","message":"conflict"}'),
        )

    monkeypatch.setattr(client._client, "open", fail)
    with pytest.raises(BlackboxError) as err:
        client.lookup("a", key="k")
    assert (
        err.value.code == "key_conflict"
        and err.value.request_id == "ident"
        and err.value.status == 409
    )

    def disconnected(*args, **kwargs):
        raise URLError("offline")

    monkeypatch.setattr(client._client, "open", disconnected)
    with pytest.raises(BlackboxError, match="original key"):
        client.evidence("a")
