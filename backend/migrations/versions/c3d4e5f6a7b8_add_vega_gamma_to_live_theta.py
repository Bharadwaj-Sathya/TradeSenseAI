"""Add Vega and Gamma fields to live theta snapshots."""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c3d4e5f6a7b8"
down_revision: Union[str, Sequence[str], None] = "b2c3d4e5f6a7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("live_theta_points", sa.Column("ce_vega", sa.Numeric(14, 6), nullable=True))
    op.add_column("live_theta_points", sa.Column("pe_vega", sa.Numeric(14, 6), nullable=True))
    op.add_column("live_theta_points", sa.Column("ce_gamma", sa.Numeric(18, 10), nullable=True))
    op.add_column("live_theta_points", sa.Column("pe_gamma", sa.Numeric(18, 10), nullable=True))


def downgrade() -> None:
    op.drop_column("live_theta_points", "pe_gamma")
    op.drop_column("live_theta_points", "ce_gamma")
    op.drop_column("live_theta_points", "pe_vega")
    op.drop_column("live_theta_points", "ce_vega")
