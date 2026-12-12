"""Bind queued remote planning to the originally selected model and endpoint."""

from alembic import op
import sqlalchemy as sa


revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # No inferred binding for legacy requests. Unplanned remote runs must be resubmitted.
    op.add_column("runs", sa.Column("planner_target", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("runs", "planner_target")
