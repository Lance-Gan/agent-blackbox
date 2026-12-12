"""Persist the deployment mode independently of environment variables."""

from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "deployment",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("mode", sa.String(), nullable=False),
        sa.CheckConstraint("id = 1 AND mode IN ('demo', 'self-hosted')"),
    )


def downgrade() -> None:
    op.drop_table("deployment")
