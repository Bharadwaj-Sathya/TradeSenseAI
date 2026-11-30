"""create options analysis tables

Revision ID: a1b2c3d4e5f6
Revises: cd7ed6183519
Create Date: 2026-11-29 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a1b2c3d4e5f6'
down_revision: Union[str, Sequence[str], None] = 'cd7ed6183519'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create option_scan_results and backtest_results tables."""

    op.create_table(
        'option_scan_results',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('underlying', sa.String(length=20), nullable=False),
        sa.Column('exchange', sa.String(length=10), nullable=False),
        sa.Column('timeframe', sa.String(length=10), nullable=False),
        sa.Column('signal_direction', sa.String(length=20), nullable=False),
        sa.Column('signal_score', sa.Integer(), nullable=False),
        sa.Column('underlying_price', sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column('option_type', sa.String(length=5), nullable=False),
        sa.Column('expiry_date', sa.DateTime(timezone=True), nullable=False),
        sa.Column('strike_price', sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column('strike_selection_reason', sa.String(length=50), nullable=False),
        sa.Column('option_ltp', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('option_bid', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('option_ask', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('option_oi', sa.BigInteger(), nullable=True),
        sa.Column('option_volume', sa.BigInteger(), nullable=True),
        sa.Column('implied_volatility', sa.Numeric(precision=10, scale=4), nullable=True),
        sa.Column('ema9', sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column('ema21', sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column('rsi14', sa.Numeric(precision=10, scale=4), nullable=True),
        sa.Column('momentum', sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column('scanned_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('is_backtested', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
    )

    op.create_index('ix_option_scan_underlying', 'option_scan_results', ['underlying'], unique=False)
    op.create_index(
        'ix_option_scan_symbol_tf_ts',
        'option_scan_results',
        ['underlying', 'timeframe', 'scanned_at'],
        unique=False,
    )

    op.create_table(
        'backtest_results',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('scan_result_id', sa.BigInteger(), nullable=False),
        sa.Column('underlying', sa.String(length=20), nullable=False),
        sa.Column('timeframe', sa.String(length=10), nullable=False),
        sa.Column('backtest_start', sa.DateTime(timezone=True), nullable=False),
        sa.Column('backtest_end', sa.DateTime(timezone=True), nullable=False),
        sa.Column('entry_signal', sa.String(length=20), nullable=False),
        sa.Column('entry_price', sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column('entry_time', sa.DateTime(timezone=True), nullable=False),
        sa.Column('exit_reason', sa.String(length=30), nullable=False),
        sa.Column('exit_price', sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column('exit_time', sa.DateTime(timezone=True), nullable=False),
        sa.Column('pnl_points', sa.Numeric(precision=20, scale=2), nullable=False),
        sa.Column('pnl_percent', sa.Numeric(precision=10, scale=4), nullable=False),
        sa.Column('is_profit', sa.Boolean(), nullable=False),
        sa.Column('target_points', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('stoploss_points', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('max_holding_bars', sa.Integer(), nullable=True),
        sa.Column('total_bars_held', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('signal_flipped_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('underlying_high', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('underlying_low', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('max_adverse_excursion', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('max_favorable_excursion', sa.Numeric(precision=20, scale=2), nullable=True),
        sa.Column('candle_data_json', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )

    op.create_index('ix_backtest_scan_id', 'backtest_results', ['scan_result_id'], unique=False)
    op.create_index('ix_backtest_underlying', 'backtest_results', ['underlying'], unique=False)


def downgrade() -> None:
    """Drop options analysis tables."""

    op.drop_index('ix_backtest_underlying', table_name='backtest_results')
    op.drop_index('ix_backtest_scan_id', table_name='backtest_results')
    op.drop_table('backtest_results')

    op.drop_index('ix_option_scan_symbol_tf_ts', table_name='option_scan_results')
    op.drop_index('ix_option_scan_underlying', table_name='option_scan_results')
    op.drop_table('option_scan_results')
