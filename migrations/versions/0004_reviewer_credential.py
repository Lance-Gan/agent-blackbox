"""Bind approved operations to their reviewer's revocable credential."""

from alembic import op
import sqlalchemy as sa


revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing self-hosted approvals without a bound credential fail closed.
    op.add_column("approvals", sa.Column("reviewer_credential", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("approvals", "reviewer_credential")
