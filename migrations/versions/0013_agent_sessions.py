"""Runtime grants, durable tool sessions and stock reservation receipts."""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "agent_profiles",
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("agent", sa.String(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("grant", sa.JSON(), nullable=False),
        sa.CheckConstraint("revision > 0"),
        sa.ForeignKeyConstraint(
            ["tenant"],
            ["tenants.id"],
        ),
        sa.PrimaryKeyConstraint("tenant", "agent"),
    )
    op.create_table(
        "agent_sessions",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("agent", sa.String(), nullable=False),
        sa.Column("submitter", sa.String(), nullable=False),
        sa.Column("credential", sa.String(), nullable=True),
        sa.Column("request_key", sa.String(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("request", sa.JSON(), nullable=False),
        sa.Column("binding", sa.JSON(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("source", sa.String(), nullable=True),
        sa.Column("replay", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("step", sa.String(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("retries", sa.Integer(), nullable=False),
        sa.Column("recoveries", sa.Integer(), nullable=False),
        sa.Column("model_calls", sa.Integer(), nullable=False),
        sa.Column("spent", sa.Integer(), nullable=False),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("history", sa.JSON(), nullable=False),
        sa.Column("event_ids", sa.JSON(), nullable=False),
        sa.Column("pending", sa.JSON(), nullable=True),
        sa.Column("review", sa.JSON(), nullable=True),
        sa.Column("reviewer_credential", sa.String(), nullable=True),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("lease", sa.String(), nullable=True),
        sa.Column("lease_until", sa.BigInteger(), nullable=False),
        sa.Column("due_at", sa.BigInteger(), nullable=False),
        sa.Column("deadline", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.Column("finished_at", sa.BigInteger(), nullable=True),
        sa.CheckConstraint("spent >= 0 AND retries >= 0 AND recoveries >= 0 AND model_calls >= 0"),
        sa.ForeignKeyConstraint(
            ["tenant", "source"],
            ["agent_sessions.tenant", "agent_sessions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["tenant"],
            ["tenants.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("tenant", "id"),
        sa.UniqueConstraint("tenant", "submitter", "request_key"),
    )
    op.create_index(
        "ix_agent_sessions_claim",
        "agent_sessions",
        ["status", "due_at", "lease_until"],
        unique=False,
    )
    op.create_index(
        "ix_agent_sessions_history", "agent_sessions", ["tenant", "created_at", "id"], unique=False
    )
    op.create_index(
        "ix_agent_sessions_source", "agent_sessions", ["tenant", "source"], unique=False
    )
    op.create_table(
        "inventory",
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("sku", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("warehouse", sa.String(), nullable=False),
        sa.Column("weight_grams", sa.Integer(), nullable=False),
        sa.Column("available", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.CheckConstraint("version >= 1 AND available >= 0 AND weight_grams > 0"),
        sa.ForeignKeyConstraint(
            ["tenant"],
            ["tenants.id"],
        ),
        sa.PrimaryKeyConstraint("tenant", "sku"),
    )
    op.create_table(
        "reservations",
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("tenant", sa.String(), nullable=False),
        sa.Column("sku", sa.String(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("remaining", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("quantity > 0 AND remaining >= 0"),
        sa.ForeignKeyConstraint(
            ["tenant", "session_id"],
            ["agent_sessions.tenant", "agent_sessions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["tenant", "sku"],
            ["inventory.tenant", "inventory.sku"],
        ),
        sa.PrimaryKeyConstraint("session_id"),
        sa.UniqueConstraint("tenant", "sku", "version"),
    )


def downgrade() -> None:
    for name in ("agent_sessions", "agent_profiles", "inventory", "reservations"):
        if op.get_bind().scalar(sa.text(f"SELECT 1 FROM {name} LIMIT 1")):
            raise RuntimeError(
                "Cannot discard durable agent sessions, tool grants or business receipts"
            )
    op.drop_table("reservations")
    op.drop_table("inventory")
    op.drop_index("ix_agent_sessions_source", table_name="agent_sessions")
    op.drop_index("ix_agent_sessions_history", table_name="agent_sessions")
    op.drop_index("ix_agent_sessions_claim", table_name="agent_sessions")
    op.drop_table("agent_sessions")
    op.drop_table("agent_profiles")
