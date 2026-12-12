"""Track confirmed and still uncertain refunds across orders."""

from alembic import op
import sqlalchemy as sa


revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("runs", sa.Column("exposure_until", sa.BigInteger(), nullable=True))
    # The ledger row / remote dispatch marker, not an approval or a predicted
    # refund, establishes exposure. Uncertain operations stay reserved indefinitely.
    op.execute("""
        UPDATE runs SET exposure_until = CASE
          WHEN status = 'succeeded' AND finished_at IS NOT NULL THEN finished_at + 86400000
          WHEN status = 'failed' AND error = 'refund.declined' THEN NULL
          ELSE 9223372036854775807 END
        WHERE NOT sandbox AND (
            dispatched_at IS NOT NULL OR EXISTS (
                SELECT 1 FROM ledger_entries l WHERE l.tenant = runs.tenant AND l.run_id = runs.id
            )
        )
    """)
    op.create_index("ix_runs_exposure", "runs", ["tenant", "exposure_until"])


def downgrade() -> None:
    op.drop_index("ix_runs_exposure", table_name="runs")
    op.drop_column("runs", "exposure_until")
