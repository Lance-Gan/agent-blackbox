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


def test_history_freezes_a_sparse_run_and_rejects_truncated_pages(monkeypatch):
    client = Blackbox(demo=True)
    items = [{"run_id": "run_a", "sequence": i * 3} for i in range(1, 406)]

    def batch(run_id, after, limit, through=None, descending=False):
        assert run_id == "run_a"
        if descending:
            assert limit == 1
            latest = items[-1]
            items.append({"run_id": "run_a", "sequence": latest["sequence"] + 3})
            return [latest]
        return [item for item in items if after < item["sequence"] <= through][:limit]

    monkeypatch.setattr(client, "events", batch)
    assert list(client.history("run_a", after=0)) == items[:-1]
    monkeypatch.setattr(
        client, "events", lambda *args, **kwargs: [items[-1]] if kwargs.get("descending") else []
    )
    with pytest.raises(BlackboxError) as error:
        list(client.history("run_a"))
    assert error.value.code == "truncated_events"
