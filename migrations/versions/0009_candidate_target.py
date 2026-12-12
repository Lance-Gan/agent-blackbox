"""Bind new comparisons to a concrete remote planning contract."""

from alembic import op
import sqlalchemy as sa


revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Historical reports are readable. Their execution configuration cannot be inferred safely.
    op.add_column("evaluations", sa.Column("candidate_target", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("evaluations", "candidate_target")
