"""Create append-only decision desk snapshots."""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d4e5f6a7b8c9"
down_revision: Union[str, Sequence[str], None] = "c3d4e5f6a7b8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "decision_desk_snapshots",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("symbol", sa.String(length=20), nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_decision_desk_symbol_timestamp",
        "decision_desk_snapshots",
        ["symbol", "timestamp"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_decision_desk_symbol_timestamp", table_name="decision_desk_snapshots")
    op.drop_table("decision_desk_snapshots")
