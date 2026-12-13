"""Feed via stdin to the API and worker containers in isolated test projects."""

import os
import sys
from pathlib import Path

from sqlalchemy import insert, select, text
from sqlalchemy.exc import ProgrammingError

from blackbox.config import Settings
from blackbox.db import Database
from blackbox.postgres import TENANT_TABLES
from blackbox.schema import Base, Order, Tenant


def verify() -> None:
    component, tenant = sys.argv[1:]
    assert component in ("api", "worker")
    is_api = component == "api"
    role = "blackbox_app" if is_api else "blackbox_worker"
    settings = Settings()
    assert os.getuid() == 10001
    assert settings.managed_api == is_api
    assert not Path("/run/blackbox/owner/password").exists()
    other = "worker" if is_api else "runtime"
    assert not Path(f"/run/blackbox/{other}/password").exists()
    if is_api:
        assert not (
            settings.connector_token
            or settings.webhook_secret
            or settings.model_key
            or settings.runtime_tools_key
            or settings.runtime_mcp_key
            or settings.runtime_actions_key
        )
    else:
        assert not (settings.metrics_token or settings.oidc_client_secret)
    db = Database(settings.database_url, managed_api=settings.managed_api)
    try:
        with db.transaction() as session:
            assert session.scalar(text("SELECT current_user")) == role
            for column in (
                "tenant",
                "intent",
                "refund_reference_hash",
                "submitter",
                "request_hash",
                "target",
            ):
                assert not session.scalar(
                    text("SELECT has_column_privilege('runs',:name,'UPDATE')"), {"name": column}
                )
            assert not session.scalar(
                text(
                    "SELECT has_table_privilege('deployment','UPDATE') OR has_table_privilege('deployment','INSERT')"
                )
            )
            assert not session.scalar(
                text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")
            )
            assert (
                session.scalar(text("SELECT has_table_privilege('suite_revisions','SELECT')"))
                is is_api
            )
            assert (
                session.scalar(text("SELECT has_table_privilege('suite_revisions','INSERT')"))
                is is_api
            )
            assert (
                session.scalar(text("SELECT has_table_privilege('simulation_branches','INSERT')"))
                is is_api
            )
            for op in ("UPDATE", "DELETE"):
                assert not session.scalar(
                    text("SELECT has_table_privilege('simulation_branches',:op)"), {"op": op}
                )
            for op in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                assert session.scalar(
                    text("SELECT has_table_privilege('runtime_experiments',:op)"), {"op": op}
                ) is (is_api and op in {"SELECT", "INSERT"})
            assert set(TENANT_TABLES) == {
                t.name
                for t in Base.metadata.tables.values()
                if "tenant" in t.c or t.name == "tenants"
            }
            protected = session.scalars(
                text(
                    "SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace "
                    "AND relrowsecurity"
                )
            )
            assert set(TENANT_TABLES) <= set(protected)
            for name in (
                "binding",
                "request",
                "fingerprint",
                "source",
                "replay",
                "tenant",
                "deadline",
            ):
                assert not session.scalar(
                    text("SELECT has_column_privilege('agent_sessions',:name,'UPDATE')"),
                    {"name": name},
                )
            for name in (
                "tenant",
                "submitter",
                "credential",
                "request_hash",
                "manifest",
                "results",
                "error",
            ):
                assert session.scalar(
                    text("SELECT has_column_privilege('runtime_benchmarks',:name,'UPDATE')"),
                    {"name": name},
                ) is (not is_api and name in ("results", "error"))
            assert (
                session.scalar(text("SELECT has_table_privilege('runtime_benchmarks','INSERT')"))
                is is_api
            )
            assert session.scalar(text("SELECT has_table_privilege('runtime_dispatches','SELECT')"))
            assert session.scalar(
                text("SELECT has_table_privilege('runtime_dispatches','INSERT')")
            ) is (not is_api)
            assert session.scalar(text("SELECT has_table_privilege('reservations','INSERT')")) is (
                not is_api
            )
            assert (
                session.scalar(text("SELECT has_table_privilege('inventory','INSERT')")) is is_api
            )
            assert not session.scalar(text("SELECT has_table_privilege('inventory','DELETE')"))
            assert session.scalar(
                text("SELECT has_column_privilege('inventory','available','UPDATE')")
            ) is (not is_api)
            assert session.scalar(
                text("SELECT has_column_privilege('agent_sessions','history','UPDATE')")
            ) is (not is_api)
            assert (
                session.scalar(
                    text(
                        "SELECT has_column_privilege('agent_sessions','reviewer_credential','UPDATE')"
                    )
                )
                is is_api
            )
            assert (
                session.scalar(text("SELECT has_table_privilege('agent_profiles','INSERT')"))
                is is_api
            )
            if is_api:
                assert not session.scalar(select(Tenant.id))
                assert not session.scalar(
                    text("SELECT has_table_privilege('ledger_entries', 'INSERT')")
                )
                assert not session.scalar(
                    text("SELECT has_column_privilege('orders','refunded_cents','UPDATE')")
                )
                assert not session.scalar(
                    text("SELECT has_column_privilege('runs','receipt','UPDATE')")
                )
                assert not session.scalar(
                    text("SELECT has_column_privilege('approvals','evidence','UPDATE')")
                )
                metrics = list(session.execute(text("SELECT * FROM public.blackbox_metrics(0)")))
                assert sum(row.amount for row in metrics if row.category == "runs") > 0
                assert {
                    "lag_ms",
                    "due_runs",
                    "retries",
                    "review_ms",
                    "overdue",
                    "outbox_ms",
                    "evaluation_ms",
                } <= {row.category for row in metrics if row.label == ""}
            else:
                assert session.get(Tenant, tenant)
                assert not session.scalar(
                    text("SELECT has_column_privilege('credentials','digest','SELECT')")
                )
                assert not session.scalar(
                    text("SELECT has_column_privilege('credentials','revoked_at','UPDATE')")
                )
                assert not session.scalar(
                    text("SELECT has_column_privilege('tenants','policy','UPDATE')")
                )
                assert not session.scalar(
                    text("SELECT has_table_privilege('credentials', 'INSERT')")
                )
                assert not session.scalar(
                    text(
                        "SELECT has_function_privilege('public.blackbox_workspace(text,text)','EXECUTE')"
                    )
                )
        for stmt in (
            "UPDATE reservations SET quantity=quantity WHERE false",
            "DELETE FROM reservations WHERE false",
            "UPDATE runtime_dispatches SET record_hash=record_hash WHERE false",
            "DELETE FROM runtime_dispatches WHERE false",
            "UPDATE runtime_benchmarks SET manifest=manifest WHERE false",
            "DELETE FROM runtime_benchmarks WHERE false",
            "UPDATE suite_revisions SET name=name WHERE false",
            "DELETE FROM suite_revisions WHERE false",
            "UPDATE events SET actor=actor WHERE false",
            "DELETE FROM events WHERE false",
            "UPDATE ledger_entries SET version=version WHERE false",
            "DELETE FROM ledger_entries WHERE false",
        ):
            try:
                with db.transaction(write=True, tenant=tenant) as session:
                    session.execute(text(stmt))
            except ProgrammingError as exc:
                assert exc.orig.sqlstate == "42501"
            else:
                raise AssertionError("Unexpected table privilege: " + stmt)
        if is_api:
            with db.transaction(tenant=tenant) as session:
                # Deliberately omit the tenant predicate on each protected table.
                assert list(session.scalars(select(Tenant.id))) == [tenant]
                for name in TENANT_TABLES:
                    if name != "tenants":
                        col = Base.metadata.tables[name].c.tenant
                        assert set(session.scalars(select(col).distinct())) <= {tenant}
                pid = session.scalar(text("SELECT pg_backend_pid()"))
            with db.transaction() as session:
                assert session.scalar(text("SELECT pg_backend_pid()")) == pid
                assert not session.scalar(select(Tenant.id))
            try:
                with db.transaction(tenant="other-workspace", write=True) as session:
                    session.execute(
                        insert(Order).values(tenant=tenant, id="MUST-ROLL-BACK", paid_cents=1)
                    )
                    raise AssertionError("A foreign workspace insert passed RLS")
            except ProgrammingError as exc:
                assert exc.orig.sqlstate == "42501"
            with db.transaction() as session:
                assert not session.scalar(select(Tenant.id))
        print(f"PASS · {role} database grants, row policies, process and secret boundaries")
    finally:
        db.dispose()


if __name__ == "__main__":
    verify()
