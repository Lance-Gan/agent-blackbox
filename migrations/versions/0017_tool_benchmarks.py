"""Persist preview-bound model decisions separately from effectful tool sessions."""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_benchmarks",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("submitter", sa.String(), nullable=False),
        sa.Column("credential", sa.String()),
        sa.Column("request_key", sa.String(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("manifest", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("results", sa.JSON(), nullable=False),
        sa.Column("lease", sa.String()),
        sa.Column("lease_until", sa.BigInteger(), nullable=False),
        sa.Column("recoveries", sa.Integer(), nullable=False),
        sa.Column("error", sa.String()),
        sa.Column("event_sequence", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("finished_at", sa.BigInteger()),
        sa.ForeignKeyConstraint(["tenant"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        sa.UniqueConstraint("tenant", "submitter", "request_key"),
    )
    op.create_index("ix_runtime_benchmarks_queue", "runtime_benchmarks", ["status", "lease_until", "created_at", "id"])
    op.create_index("ix_runtime_benchmarks_history", "runtime_benchmarks", ["tenant", "created_at", "id"])


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM runtime_benchmarks LIMIT 1")):
        raise RuntimeError("Cannot discard recorded model comparisons")
    op.drop_index("ix_runtime_benchmarks_queue", table_name="runtime_benchmarks")
    op.drop_index("ix_runtime_benchmarks_history", table_name="runtime_benchmarks")
    op.drop_table("runtime_benchmarks")
