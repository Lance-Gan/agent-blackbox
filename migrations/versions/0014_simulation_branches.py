"""Pin simulation inputs, event ancestry and policy snapshots to a sandbox execution."""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "simulation_branches",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("run_id", sa.String(), nullable=True),
        sa.Column("session_id", sa.String(), nullable=True),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("root", sa.String(), nullable=False),
        sa.Column("depth", sa.Integer(), nullable=False),
        sa.Column("event_sequence", sa.BigInteger(), nullable=False),
        sa.Column("event_hash", sa.String(length=64), nullable=False),
        sa.Column("configuration", sa.JSON(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.CheckConstraint(
            "(kind = 'order' AND run_id IS NOT NULL AND run_id = id AND session_id IS NULL) OR (kind = 'session' AND session_id IS NOT NULL AND session_id = id AND run_id IS NULL)"
        ),
        sa.CheckConstraint("depth BETWEEN 1 AND 32 AND id <> source"),
        sa.ForeignKeyConstraint(
            ["tenant", "event_sequence"],
            ["events.tenant", "events.sequence"],
        ),
        sa.ForeignKeyConstraint(
            ["tenant", "run_id"],
            ["runs.tenant", "runs.id"],
        ),
        sa.ForeignKeyConstraint(
            ["tenant", "session_id"],
            ["agent_sessions.tenant", "agent_sessions.id"],
        ),
        sa.ForeignKeyConstraint(
            ["tenant"],
            ["tenants.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_simulation_history", "simulation_branches", ["tenant", "created_at", "id"], unique=False
    )
    op.create_index(
        "ix_simulation_root",
        "simulation_branches",
        ["tenant", "root", "created_at", "id"],
        unique=False,
    )
    op.create_index(
        "ix_simulation_source",
        "simulation_branches",
        ["tenant", "source", "created_at", "id"],
        unique=False,
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM simulation_branches LIMIT 1")):
        raise RuntimeError("Cannot discard simulation evidence or detach pending branches")
    op.drop_index("ix_simulation_source", table_name="simulation_branches")
    op.drop_index("ix_simulation_root", table_name="simulation_branches")
    op.drop_index("ix_simulation_history", table_name="simulation_branches")
    op.drop_table("simulation_branches")
