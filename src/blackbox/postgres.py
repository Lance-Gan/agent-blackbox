"""Managed PostgreSQL identities for the dedicated application database."""

from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url

from .metrics_query import snapshot_query

# Explicit allowlist. Adding a tenant table requires an isolation policy and grants.
TENANT_TABLES = (
    "tenants",
    "audit_heads",
    "credentials",
    "orders",
    "runs",
    "approvals",
    "ledger_entries",
    "events",
    "deliveries",
    "evaluations",
    "suite_revisions",
    "agent_profiles",
    "agent_sessions",
    "inventory",
    "reservations",
    "runtime_dispatches",
    "simulation_branches",
    "runtime_experiments",
    "runtime_benchmarks",
)


def _role(conn: psycopg.Connection[Any], name: str, path: str) -> None:
    secret = Path(path).read_text().strip()
    if len(secret) < 32:
        raise ValueError("Invalid runtime password file")
    role = sql.Identifier(name)
    if not conn.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", (name,)).fetchone():
        conn.execute(sql.SQL("CREATE ROLE {}").format(role))
    conn.execute(
        sql.SQL(
            "ALTER ROLE {} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
            "NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD {}"
        ).format(role, sql.Literal(secret))
    )


def _policies(conn: psycopg.Connection[Any]) -> None:
    for name in TENANT_TABLES:
        table = sql.Identifier("public", name)
        column = sql.Identifier("id" if name == "tenants" else "tenant")
        predicate = sql.SQL(
            "{} = NULLIF(pg_catalog.current_setting('blackbox.tenant', true), '')"
        ).format(column)
        conn.execute(sql.SQL("ALTER TABLE {} ENABLE ROW LEVEL SECURITY").format(table))
        conn.execute(sql.SQL("DROP POLICY IF EXISTS api_workspace ON {}").format(table))
        conn.execute(sql.SQL("DROP POLICY IF EXISTS worker_queue ON {}").format(table))
        conn.execute(
            sql.SQL(
                "CREATE POLICY api_workspace ON {} TO blackbox_app USING ({}) WITH CHECK ({})"
            ).format(table, predicate, predicate)
        )
        # Workers poll queues across tenants and remain subject to table grants.
        conn.execute(
            sql.SQL(
                "CREATE POLICY worker_queue ON {} TO blackbox_worker USING (true) WITH CHECK (true)"
            ).format(table)
        )


def _grants(conn: psycopg.Connection[Any]) -> None:
    conn.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
    conn.execute("GRANT CONNECT ON DATABASE blackbox TO blackbox_app, blackbox_worker")
    conn.execute("GRANT USAGE ON SCHEMA public TO blackbox_app, blackbox_worker")
    # Remove the original shared runtime grants when upgrading an existing install.
    conn.execute("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM blackbox_app, blackbox_worker")
    conn.execute(
        "GRANT SELECT ON deployment, alembic_version, worker_heartbeats TO blackbox_app, blackbox_worker"
    )
    conn.execute("GRANT SELECT, INSERT ON events TO blackbox_app, blackbox_worker")
    conn.execute("GRANT SELECT, INSERT, UPDATE ON deliveries TO blackbox_app, blackbox_worker")
    conn.execute("GRANT SELECT, INSERT, UPDATE ON audit_heads, tenants TO blackbox_app")
    conn.execute("GRANT SELECT, INSERT, UPDATE (revoked_at) ON credentials TO blackbox_app")
    conn.execute("GRANT SELECT, INSERT ON orders TO blackbox_app")
    conn.execute("GRANT SELECT ON ledger_entries TO blackbox_app")
    conn.execute(
        "GRANT SELECT, INSERT, UPDATE (status, step, due_at, attempt, error, updated_at, "
        "finished_at, lease, lease_until, approval_id) ON runs TO blackbox_app"
    )
    conn.execute(
        "GRANT SELECT, UPDATE (state, reviewer, reviewer_credential, comment, decided_at) "
        "ON approvals TO blackbox_app"
    )
    conn.execute(
        "GRANT SELECT, INSERT, UPDATE (status, lease, lease_until, finished_at) "
        "ON evaluations TO blackbox_app"
    )
    conn.execute(
        "GRANT SELECT, INSERT ON suite_revisions, simulation_branches, runtime_experiments TO blackbox_app"
    )
    conn.execute(
        'GRANT SELECT, INSERT, UPDATE (revision, "grant") ON agent_profiles TO blackbox_app'
    )
    # Bootstrap may seed example orders and SKUs, but only a worker can change
    # an existing balance or record the corresponding reservation.
    conn.execute("GRANT SELECT, INSERT ON inventory TO blackbox_app")
    conn.execute(
        "GRANT SELECT, INSERT, UPDATE (status, lease, lease_until, event_sequence, finished_at) "
        "ON runtime_benchmarks TO blackbox_app"
    )
    conn.execute("GRANT SELECT ON reservations, runtime_dispatches TO blackbox_app")
    conn.execute(
        "GRANT SELECT, INSERT, UPDATE (status, step, attempt, due_at, updated_at, finished_at, "
        "error, lease, lease_until, event_ids, pending, review, reviewer_credential) "
        "ON agent_sessions TO blackbox_app"
    )
    conn.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON login_attempts TO blackbox_app")

    # PostgreSQL requires some UPDATE privilege to acquire row locks for revalidation.
    conn.execute("GRANT SELECT, UPDATE (created_at) ON tenants TO blackbox_worker")
    conn.execute(
        "GRANT SELECT (id, tenant, subject, role, agent, expires_at, revoked_at), "
        "UPDATE (created_at) ON credentials TO blackbox_worker"
    )
    conn.execute("GRANT SELECT, UPDATE ON evaluations, audit_heads TO blackbox_worker")
    conn.execute(
        "GRANT SELECT, UPDATE (status, lease, lease_until, recoveries, error, results, event_sequence, finished_at) "
        "ON runtime_benchmarks TO blackbox_worker"
    )
    # Worker checkpoints never change a request's identity, routing or reservation.
    conn.execute(
        "GRANT SELECT, UPDATE (status, step, attempt, retries, error, snapshot, proposal, "
        "decision, simulation, approval_id, dispatched_at, exposure_until, receipt, output, "
        "usage, lease, lease_until, due_at, updated_at, finished_at) ON runs TO blackbox_worker"
    )
    conn.execute("GRANT SELECT, INSERT, UPDATE (state) ON approvals TO blackbox_worker")
    conn.execute("GRANT SELECT, UPDATE (version, refunded_cents) ON orders TO blackbox_worker")
    conn.execute("GRANT SELECT, INSERT ON ledger_entries TO blackbox_worker")
    conn.execute("GRANT SELECT ON agent_profiles, simulation_branches TO blackbox_worker")
    conn.execute("GRANT SELECT, UPDATE (available, version) ON inventory TO blackbox_worker")
    conn.execute("GRANT SELECT, INSERT ON reservations, runtime_dispatches TO blackbox_worker")
    conn.execute(
        "GRANT SELECT, UPDATE (status, step, attempt, retries, recoveries, model_calls, spent, "
        "error, history, event_ids, pending, review, result, lease, lease_until, due_at, "
        "updated_at, finished_at) ON agent_sessions TO blackbox_worker"
    )
    conn.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON worker_heartbeats TO blackbox_worker")


def _helpers(conn: psycopg.Connection[Any]) -> None:
    # The API starts with an opaque token, before a workspace is known. Return
    # only the tenant for an exact digest match, then do full checks under RLS.
    conn.execute("""
        CREATE OR REPLACE FUNCTION public.blackbox_workspace(p_digest text, p_kind text)
        RETURNS text LANGUAGE sql STABLE STRICT SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp AS $$
            SELECT tenant::text FROM public.credentials
            WHERE digest = p_digest AND kind = p_kind AND revoked_at IS NULL
        $$
    """)
    # Prometheus only needs deployment-wide totals, never business rows.
    conn.execute(f"""
        CREATE OR REPLACE FUNCTION public.blackbox_metrics(at_ms bigint)
        RETURNS TABLE(category text, label text, amount bigint)
        LANGUAGE sql STABLE STRICT SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp AS $$
            {snapshot_query(managed=True)}
        $$
    """)
    conn.execute(
        "REVOKE ALL ON FUNCTION public.blackbox_workspace(text,text), "
        "public.blackbox_metrics(bigint) FROM PUBLIC"
    )
    conn.execute(
        "GRANT EXECUTE ON FUNCTION public.blackbox_workspace(text,text), "
        "public.blackbox_metrics(bigint) TO blackbox_app"
    )


def grant_runtime(
    url: str, password_file: str, worker_password_file: str | None, *, roles_only: bool = False
) -> None:
    """Run only as the bundled migration identity against its dedicated database."""
    parsed = make_url(url)
    if (
        parsed.drivername != "postgresql+psycopg"
        or parsed.database != "blackbox"
        or parsed.username != "blackbox_owner"
        or not worker_password_file
    ):
        raise ValueError("Managed roles require the dedicated application database and secrets")
    dsn = parsed.set(drivername="postgresql").render_as_string(hide_password=False)
    with psycopg.connect(dsn) as conn:
        _role(conn, "blackbox_app", password_file)
        _role(conn, "blackbox_worker", worker_password_file)
        if not roles_only:
            _grants(conn)
            _policies(conn)
            _helpers(conn)
