"""Least-privilege Postgres role for the bundled Compose deployment."""

from pathlib import Path

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url


def grant_runtime(url: str, password_file: str) -> None:
    """Run only as the bundled migration identity against its dedicated database."""
    parsed = make_url(url)
    if parsed.drivername != "postgresql+psycopg" or parsed.database != "blackbox":
        raise ValueError("The managed role is only for the bundled PostgreSQL database")
    secret = Path(password_file).read_text().strip()
    if len(secret) < 32:
        raise ValueError("Invalid runtime password file")
    dsn = parsed.set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(dsn) as conn:
        if not conn.execute("SELECT rolname FROM pg_roles WHERE rolname='blackbox_app'").fetchone():
            conn.execute("CREATE ROLE blackbox_app")
        conn.execute(
            sql.SQL(
                "ALTER ROLE blackbox_app WITH LOGIN NOSUPERUSER NOCREATEDB "
                "NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD {}"
            ).format(sql.Literal(secret))
        )
        conn.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
        conn.execute("GRANT CONNECT ON DATABASE blackbox TO blackbox_app")
        conn.execute("GRANT USAGE ON SCHEMA public TO blackbox_app")
        conn.execute("GRANT SELECT ON alembic_version TO blackbox_app")
        conn.execute("GRANT SELECT, INSERT ON events, ledger_entries TO blackbox_app")
        conn.execute(
            "GRANT SELECT, INSERT, UPDATE ON tenants, audit_heads, orders, runs, approvals, "
            "credentials, evaluations, deliveries TO blackbox_app"
        )
        conn.execute(
            "GRANT SELECT, INSERT, UPDATE, DELETE ON worker_heartbeats, login_attempts TO blackbox_app"
        )
