import os

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from blackbox.__main__ import initialize, main
from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.db import Database, check_mode, provision
from blackbox.identity import resolve
from blackbox.schema import Credential, Deployment, Event, Tenant


@pytest.mark.parametrize("mode,other", [("demo", "self-hosted"), ("self-hosted", "demo")])
def test_initialized_database_refuses_mode_change(tmp_path, mode, other):
    url = "sqlite:///" + str(tmp_path / "dedicated.db")
    cfg = Settings(_env_file=None, database_url=url, mode=mode)
    initialize(cfg)
    initialize(cfg)
    changed = cfg.model_copy(update={"mode": other})
    with pytest.raises(RuntimeError, match="mode mismatch"):
        initialize(changed)
    with pytest.raises(RuntimeError, match="mode mismatch"), TestClient(create_app(changed)):
        pytest.fail("A server started under the wrong deployment mode")
    db = Database(url)
    try:
        with db.transaction() as session:
            assert session.get(Deployment, 1).mode == mode
            assert bool(session.get(Tenant, "demo")) == (mode == "demo")
    finally:
        db.dispose()


def test_legacy_non_demo_tenants_are_never_bound_as_demo(database):
    with pytest.raises(RuntimeError, match="not initialized"):
        check_mode(database, "demo")
    with pytest.raises(RuntimeError, match="mode mismatch"):
        check_mode(database, "demo", initialize=True)
    check_mode(database, "self-hosted", initialize=True)
    check_mode(database, "self-hosted")


def test_rotating_admin_credentials_use_local_cli_only(tmp_path, monkeypatch, capsys):
    url = "sqlite:///" + str(tmp_path / "admins.db")
    for name in tuple(os.environ):
        if name.startswith("BB_"):
            monkeypatch.delenv(name)
    cfg = Settings(_env_file=None, database_url=url, mode="self-hosted")
    initialize(cfg)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("BB_DATABASE_URL", url)
    monkeypatch.setenv("BB_MODE", "self-hosted")

    def cli(*args):
        monkeypatch.setattr("sys.argv", ["blackbox", *args])
        main()
        return capsys.readouterr().out.strip()

    with pytest.raises(SystemExit):
        cli("issue-admin", "missing", "--subject", "ops")
    owner = cli("bootstrap", "team", "--name", "Workspace")
    with pytest.raises(SystemExit):
        cli("issue-admin", "team", "--subject", "operator", "--ttl-days", "91")
    fresh = cli("issue-admin", "team", "--subject", "operator", "--ttl-days", "2")
    assert owner.startswith("bb_") and fresh.startswith("bb_") and fresh != owner
    db = Database(url)
    try:
        assert resolve(db, owner, "token").subject == "owner"
        actor = resolve(db, fresh, "token")
        assert actor.subject == "operator" and actor.role == "admin"
        with db.transaction() as session:
            key = session.get(Credential, actor.credential)
            assert key.expires_at - key.created_at == 2 * 86_400_000
            events = list(session.scalars(select(Event).order_by(Event.sequence)))
            assert [e.actor for e in events] == ["bootstrap", "issue-admin"]
            assert all(fresh not in str(e.data) and owner not in str(e.data) for e in events)
    finally:
        db.dispose()


def test_demo_cannot_be_configured_with_public_origin_or_external_host(monkeypatch, tmp_path):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mode="demo", public_url="https://console.example")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("BB_MODE", "demo")
    monkeypatch.setattr("sys.argv", ["blackbox", "api", "--host", "0.0.0.0"])
    with pytest.raises(SystemExit):
        main()


def test_demo_alias_requires_matching_loopback_host_and_port(database):
    with database.transaction(write=True) as session:
        provision(session, "demo", "Demo")
    settings = Settings(_env_file=None, mode="demo", public_url="http://127.0.0.1:8787")
    with TestClient(create_app(settings, database), base_url="http://localhost:8787") as api:
        api.headers.update({"X-Blackbox-Client": "console", "Idempotency-Key": "local"})
        assert (
            api.post("/v1/demo/start", headers={"Origin": "http://localhost:8787"}).status_code
            == 201
        )
        assert (
            api.post("/v1/demo/start", headers={"Origin": "http://localhost:8788"}).status_code
            == 403
        )
