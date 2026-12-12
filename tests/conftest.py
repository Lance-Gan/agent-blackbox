import os
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from blackbox.commands import Commands
from blackbox.config import Settings
from blackbox.db import Database, provision, run_for
from blackbox.domain import Actor, DecisionInput, Intent, Role
from blackbox.identity import issue
from blackbox.schema import Run
from blackbox.worker import Worker


@pytest.fixture()
def database(tmp_path: Path):
    url = os.environ.get("BB_TEST_DATABASE_URL")
    if url:
        # Unique test schema, no drop_all or modification of public tables.
        admin = create_engine(url)
        schema = "bb_test_" + uuid.uuid4().hex
        with admin.begin() as connection:
            connection.execute(text(f"CREATE SCHEMA {schema}"))
        test_url = make_url(url).update_query_dict({"options": "-csearch_path=" + schema})
        db = Database(test_url.render_as_string(hide_password=False))
    else:
        db = Database("sqlite:///" + str(tmp_path / "test.db"))
    try:
        db.create_schema()
        with db.transaction(write=True) as session:
            provision(session, "alpha", "Alpha", demo_orders=True)
            provision(session, "beta", "Beta", demo_orders=True)
        yield db
    finally:
        db.dispose()
        if url:
            with admin.begin() as connection:
                connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
            admin.dispose()


@dataclass
class Platform:
    db: Database
    settings: Settings
    cmd: Commands
    worker: Worker
    operator: ClassVar[Actor] = Actor(tenant="alpha", subject="cs-agent", role=Role.OPERATOR)
    reviewer: ClassVar[Actor] = Actor(tenant="alpha", subject="reviewer", role=Role.REVIEWER)
    admin: ClassVar[Actor] = Actor(tenant="alpha", subject="owner", role=Role.ADMIN)

    def bind_credentials(self) -> None:
        with self.db.transaction(write=True) as session:
            for field in ("operator", "reviewer", "admin"):
                actor = getattr(self, field)
                key, _ = issue(session, actor, issuer="fixture", ttl_seconds=600)
                setattr(self, field, actor.model_copy(update={"credential": key.id}))

    def submit(self, amount=500_000, key="one", **kwargs) -> Run:
        return self.cmd.submit(
            self.operator, Intent(order_id="ORD-7829", amount_cents=amount), key, **kwargs
        )[0]

    def get(self, run: Run) -> Run:
        with self.db.transaction() as session:
            return run_for(session, run.tenant, run.id)

    def drain(self, run: Run, count=32) -> Run:
        for _ in range(count):
            if not self.worker.tick():
                return self.get(run)
        pytest.fail("Workflow did not settle")

    def choice(self, run: Run, decision="approve") -> DecisionInput:
        return DecisionInput(
            decision=decision, fingerprint=run.decision["fingerprint"], comment="approved test"
        )

    def approve(self, run: Run) -> Run:
        return self.cmd.review(self.reviewer, run.approval_id, self.choice(run))


@pytest.fixture()
def platform(database) -> Platform:
    config = Settings(_env_file=None, step_delay_ms=0, backoff_ms=0, lease_ms=30000)
    return Platform(database, config, Commands(database, config), Worker(database, config))
