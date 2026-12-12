"""Transactional helpers for PostgreSQL multi-worker and SQLite single-host use."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import sqlalchemy as sa
from sqlalchemy.orm import Session

from .domain import Policy, Problem, now_ms
from .schema import AuditHead, Base, Order, Run, Tenant


class Database:
    def __init__(self, url: str, *, managed_api: bool = False):
        self.managed_api = managed_api
        self.sqlite = url.startswith("sqlite")
        options: dict[str, Any] = {"pool_pre_ping": True}
        if self.sqlite:
            options["connect_args"] = {"check_same_thread": False, "timeout": 20}
            if ":memory:" in url:
                options["poolclass"] = sa.pool.StaticPool
        self.engine = sa.create_engine(url, **options)
        if self.sqlite:
            sa.event.listen(self.engine, "connect", self._sqlite_setup)
            with self.engine.connect() as connection:
                connection.exec_driver_sql("PRAGMA journal_mode=WAL")

    @staticmethod
    def _sqlite_setup(connection: Any, _record: Any) -> None:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA busy_timeout=20000")

    def create_schema(self) -> None:
        """Only for tests and ephemeral environments. Deployments use Alembic."""
        Base.metadata.create_all(self.engine)

    @contextmanager
    def transaction(self, *, write: bool = False, tenant: str | None = None) -> Iterator[Session]:
        with Session(self.engine, expire_on_commit=False) as session, session.begin():
            if self.sqlite:
                session.connection().exec_driver_sql("BEGIN IMMEDIATE" if write else "BEGIN")
            elif tenant is not None:
                self.set_tenant(session, tenant)
            yield session

    @staticmethod
    def set_tenant(session: Session, tenant: str) -> None:
        # Transaction-local even when the connection is reused by another tenant.
        session.execute(
            sa.text("SELECT pg_catalog.set_config('blackbox.tenant', :tenant, true)"),
            {"tenant": tenant},
        )

    def dispose(self) -> None:
        self.engine.dispose()


def tenant_for(session: Session, tenant_id: str, *, lock: bool = False) -> Tenant:
    tenant = session.get(Tenant, tenant_id, with_for_update=lock)
    if not tenant:
        raise Problem("tenant_not_found", "Workspace not found", 404)
    return tenant


def run_for(session: Session, tenant_id: str, run_id: str, *, lock: bool = False) -> Run:
    stmt = sa.select(Run).where(Run.tenant == tenant_id, Run.id == run_id)
    run = session.scalar(stmt.with_for_update() if lock else stmt)
    if not run:
        raise Problem("run_not_found", "Run not found", 404)
    return run


def provision(session: Session, tenant: str, name: str, *, demo_orders: bool = False) -> Tenant:
    workspace = Tenant(id=tenant, name=name, policy=Policy().model_dump(), created_at=now_ms())
    session.add(workspace)
    session.flush()
    session.add(AuditHead(tenant=tenant))
    if demo_orders:
        for order_id, paid, state in [
            ("ORD-7829", 850_000, "paid"),
            ("ORD-9042", 2_000_000, "paid"),
            ("ORD-6158", 66_000, "paid"),
            ("ORD-4190", 350_000, "frozen"),
        ]:
            session.add(Order(tenant=tenant, id=order_id, paid_cents=paid, state=state))
    session.flush()
    return workspace
