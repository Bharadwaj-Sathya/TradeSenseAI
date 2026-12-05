"""Create storage for current-day live theta chart points."""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b2c3d4e5f6a7"
down_revision: Union[str, Sequence[str], None] = "a1b2c3d4e5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "live_theta_points",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("symbol", sa.String(length=20), nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ce_theta", sa.Numeric(precision=14, scale=6), nullable=False),
        sa.Column("pe_theta", sa.Numeric(precision=14, scale=6), nullable=False),
        sa.Column("underlying_price", sa.Numeric(precision=20, scale=6), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_live_theta_symbol_timestamp",
        "live_theta_points",
        ["symbol", "timestamp"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_live_theta_symbol_timestamp", table_name="live_theta_points")
    op.drop_table("live_theta_points")
