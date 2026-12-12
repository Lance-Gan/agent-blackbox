"""Locate the committed evaluation evidence without scanning tenant history."""

from alembic import op
import sqlalchemy as sa


revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Older reports remain readable, but have no complete version commitment for gating.
    op.add_column("evaluations", sa.Column("completion_sequence", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("evaluations", "completion_sequence")
