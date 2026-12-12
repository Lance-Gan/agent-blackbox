"""Unique tenant event cursors and indexed dead-letter history."""

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_delivery_event", "deliveries", ["tenant", "sequence"], unique=True)
    op.create_index("ix_delivery_history", "deliveries", ["tenant", "state", "sequence"])


def downgrade() -> None:
    op.drop_index("ix_delivery_history", table_name="deliveries")
    op.drop_index("ix_delivery_event", table_name="deliveries")
