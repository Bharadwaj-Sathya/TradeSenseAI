"""Add explicit strategy grouping to paper trades."""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f6a7b8c9d0e1"
down_revision: Union[str, Sequence[str], None] = "e5f6a7b8c9d0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "paper_trades",
        sa.Column("strategy", sa.String(length=100), nullable=False, server_default="Manual"),
    )
    op.create_index("ix_paper_trades_strategy", "paper_trades", ["strategy"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_paper_trades_strategy", table_name="paper_trades")
    op.drop_column("paper_trades", "strategy")
