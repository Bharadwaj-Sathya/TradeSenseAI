from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Integer,
    Numeric,
    String,
    Text,
    Index,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.Base import Base


class OptionScanResult(Base):
    """
    Stores the output of one option scan run.

    One row = one suggested trade for one symbol+timeframe.

    The strategy page reads these rows to show the user
    which strikes were identified and what the signal was
    at the time of the scan.
    """

    __tablename__ = "option_scan_results"

    __table_args__ = (
        Index(
            "ix_option_scan_symbol_tf_ts",
            "underlying",
            "timeframe",
            "scanned_at",
        ),
    )

    id: Mapped[int] = mapped_column(
        BigInteger,
        primary_key=True,
        autoincrement=True,
    )

    # ---- Index / underlying ----
    underlying: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        index=True,
    )

    exchange: Mapped[str] = mapped_column(
        String(10),
        nullable=False,
        default="NSE",
    )

    # ---- Signal at scan time ----
    timeframe: Mapped[str] = mapped_column(
        String(10),
        nullable=False,
    )

    signal_direction: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
    )  # BULLISH / BEARISH / NO_TRADE

    signal_score: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
    )

    underlying_price: Mapped[Decimal] = mapped_column(
        Numeric(20, 2),
        nullable=False,
    )

    # ---- Suggested option contract ----
    option_type: Mapped[str] = mapped_column(
        String(5),
        nullable=False,
    )  # CE / PE

    expiry_date: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    strike_price: Mapped[Decimal] = mapped_column(
        Numeric(20, 2),
        nullable=False,
    )

    strike_selection_reason: Mapped[str] = mapped_column(
        String(50),
        nullable=False,
    )  # ATM / ATM+1 / ATM-1 / OTM_1 / etc.

    # ---- Live option quote at scan time ----
    option_ltp: Mapped[Decimal | None] = mapped_column(
        Numeric(20, 2),
        nullable=True,
    )

    option_bid: Mapped[Decimal | None] = mapped_column(
        Numeric(20, 2),
        nullable=True,
    )

    option_ask: Mapped[Decimal | None] = mapped_column(
        Numeric(20, 2),
        nullable=True,
    )

    option_oi: Mapped[int | None] = mapped_column(
        BigInteger,
        nullable=True,
    )

    option_volume: Mapped[int | None] = mapped_column(
        BigInteger,
        nullable=True,
    )

    implied_volatility: Mapped[Decimal | None] = mapped_column(
        Numeric(10, 4),
        nullable=True,
    )

    # ---- Indicators at scan time ----
    ema9: Mapped[Decimal | None] = mapped_column(Numeric(20, 4), nullable=True)
    ema21: Mapped[Decimal | None] = mapped_column(Numeric(20, 4), nullable=True)
    rsi14: Mapped[Decimal | None] = mapped_column(Numeric(10, 4), nullable=True)
    momentum: Mapped[Decimal | None] = mapped_column(Numeric(20, 4), nullable=True)

    # ---- Scan metadata ----
    scanned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=datetime.utcnow,
    )

    is_backtested: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)


class BacktestResult(Base):
    """
    Stores the result of backtesting a suggested trade.

    One row = one backtest run for one option_scan_result.
    Multiple runs (different parameters) are allowed per scan.
    """

    __tablename__ = "backtest_results"

    __table_args__ = (
        Index(
            "ix_backtest_scan_id",
            "scan_result_id",
        ),
    )

    id: Mapped[int] = mapped_column(
        BigInteger,
        primary_key=True,
        autoincrement=True,
    )

    # Reference to the scan that generated this trade idea
    scan_result_id: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        index=True,
    )

    # ---- Underlying used for backtest ----
    underlying: Mapped[str] = mapped_column(String(20), nullable=False)
    timeframe: Mapped[str] = mapped_column(String(10), nullable=False)

    # ---- Backtest window ----
    backtest_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    backtest_end: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    # ---- Entry ----
    entry_signal: Mapped[str] = mapped_column(String(20), nullable=False)
    entry_price: Mapped[Decimal] = mapped_column(Numeric(20, 2), nullable=False)
    entry_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    # ---- Exit ----
    exit_reason: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
    )  # TARGET / STOPLOSS / SIGNAL_REVERSAL / EOD / TIMEOUT

    exit_price: Mapped[Decimal] = mapped_column(Numeric(20, 2), nullable=False)
    exit_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    # ---- P&L ----
    pnl_points: Mapped[Decimal] = mapped_column(Numeric(20, 2), nullable=False)
    pnl_percent: Mapped[Decimal] = mapped_column(Numeric(10, 4), nullable=False)
    is_profit: Mapped[bool] = mapped_column(Boolean, nullable=False)

    # ---- Risk params used ----
    target_points: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)
    stoploss_points: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)
    max_holding_bars: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # ---- Signal quality during trade ----
    total_bars_held: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    signal_flipped_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    # ---- Underlying price range during trade ----
    underlying_high: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)
    underlying_low: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)

    # ---- Max adverse excursion ----
    max_adverse_excursion: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)
    max_favorable_excursion: Mapped[Decimal | None] = mapped_column(Numeric(20, 2), nullable=True)

    # ---- Raw candle data snapshot (JSON) ----
    candle_data_json: Mapped[str | None] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=datetime.utcnow,
    )
