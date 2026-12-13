"""One immutable dispatch fence per observed record version and session."""

import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "runtime_dispatches",
        sa.Column("session_id", sa.String(), primary_key=True),
        sa.Column("tenant", sa.String(length=64), nullable=False),
        sa.Column("record_hash", sa.String(length=64), nullable=False),
        sa.Column("expected_version", sa.BigInteger(), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("route_hash", sa.String(length=64), nullable=False),
        sa.Column("event_sequence", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant", "session_id"], ["agent_sessions.tenant", "agent_sessions.id"]
        ),
        sa.ForeignKeyConstraint(["tenant", "event_sequence"], ["events.tenant", "events.sequence"]),
        sa.UniqueConstraint("tenant", "record_hash", "expected_version"),
        sa.CheckConstraint("expected_version >= 0"),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM runtime_dispatches LIMIT 1")):
        raise RuntimeError("Cannot erase external dispatch fences")
    op.drop_table("runtime_dispatches")
