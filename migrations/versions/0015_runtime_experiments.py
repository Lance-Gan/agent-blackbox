"""Store immutable manifests pairing historical tool sessions with sandbox runs."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_experiments",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("submitter", sa.String(), nullable=False),
        sa.Column("request_key", sa.String(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("manifest", sa.JSON(), nullable=False),
        sa.Column("fingerprint", sa.String(length=64), nullable=False),
        sa.Column("event_sequence", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["tenant"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        sa.UniqueConstraint("tenant", "submitter", "request_key"),
    )
    op.create_index(
        "ix_runtime_experiments_history", "runtime_experiments", ["tenant", "created_at", "id"]
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM runtime_experiments LIMIT 1")):
        raise RuntimeError("Cannot discard recorded session experiments")
    op.drop_index("ix_runtime_experiments_history", table_name="runtime_experiments")
    op.drop_table("runtime_experiments")
