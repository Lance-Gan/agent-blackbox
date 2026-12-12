"""Reserve an optional opaque business reference across all submitters in a workspace."""

from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("refund_reference_hash", sa.String(64), nullable=True))
    assigned = sa.text("refund_reference_hash IS NOT NULL")
    op.create_index(
        "uq_runs_refund_reference",
        "runs",
        ["tenant", "refund_reference_hash"],
        unique=True,
        postgresql_where=assigned,
        sqlite_where=assigned,
    )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT 1 FROM runs WHERE refund_reference_hash IS NOT NULL LIMIT 1")
    ):
        raise RuntimeError("Cannot discard reserved refund references")
    op.drop_index("uq_runs_refund_reference", table_name="runs")
    op.drop_column("runs", "refund_reference_hash")
