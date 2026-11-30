from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


# ============================================================
# Option Scan Request
# ============================================================


class OptionScanRequest(BaseModel):
    """
    Parameters for a live option scan.

    The scan reads the latest signal for the given underlying
    and timeframe, then finds the best-fit option strike.
    """

    underlying: str = Field(
        ...,
        description="Index symbol: NIFTY, BANKNIFTY, or SENSEX",
    )

    timeframe: str = Field(
        default="5m",
        description="Signal timeframe: 1m, 3m, 5m, or 15m",
    )

    expiry_offset_weeks: int = Field(
        default=0,
        ge=0,
        le=4,
        description=(
            "0 = current week expiry, 1 = next week, etc. "
            "Only weekly expiries are supported."
        ),
    )

    strike_offset: int = Field(
        default=0,
        ge=-3,
        le=3,
        description=(
            "Offset from ATM. 0 = ATM, +1 = one strike OTM for the direction, "
            "-1 = one strike ITM."
        ),
    )

    lot_size: int = Field(
        default=1,
        ge=1,
        le=100,
        description="Number of lots for P&L calculation.",
    )

    run_backtest: bool = Field(
        default=True,
        description="If true, immediately run a backtest on the suggested strike.",
    )


# ============================================================
# Indicator Snapshot
# ============================================================


class IndicatorSnapshot(BaseModel):
    ema9: Decimal | None = None
    ema21: Decimal | None = None
    rsi14: Decimal | None = None
    momentum: Decimal | None = None


# ============================================================
# Option Quote
# ============================================================


class OptionQuote(BaseModel):
    ltp: Decimal | None = None
    bid: Decimal | None = None
    ask: Decimal | None = None
    open_interest: int | None = None
    volume: int | None = None
    implied_volatility: Decimal | None = None


# ============================================================
# Option Scan Response
# ============================================================


class OptionScanResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    underlying: str
    exchange: str
    timeframe: str

    signal_direction: str
    signal_score: int
    underlying_price: Decimal

    option_type: str
    expiry_date: datetime
    strike_price: Decimal
    strike_selection_reason: str

    option_ltp: Decimal | None
    option_bid: Decimal | None
    option_ask: Decimal | None
    option_oi: int | None
    option_volume: int | None
    implied_volatility: Decimal | None

    indicators: IndicatorSnapshot

    scanned_at: datetime
    is_backtested: bool
    notes: str | None


# ============================================================
# Backtest Parameters
# ============================================================


class BacktestRequest(BaseModel):
    """
    Request to run a backtest for a specific scan result.
    Uses historical underlying candles to simulate the trade.
    """

    scan_result_id: int = Field(
        ...,
        description="ID of the OptionScanResult to backtest.",
    )

    lookback_bars: int = Field(
        default=100,
        ge=10,
        le=500,
        description="Number of historical bars to use in the backtest window.",
    )

    target_points: Decimal | None = Field(
        default=None,
        description=(
            "Exit when underlying moves this many points in your favour. "
            "None = no target."
        ),
    )

    stoploss_points: Decimal | None = Field(
        default=None,
        description=(
            "Exit when underlying moves this many points against you. "
            "None = no stoploss."
        ),
    )

    max_holding_bars: int = Field(
        default=30,
        ge=1,
        le=300,
        description="Force-exit after this many bars regardless of P&L.",
    )

    exit_on_signal_flip: bool = Field(
        default=True,
        description="Exit immediately when the signal direction reverses.",
    )


# ============================================================
# Backtest Result Response
# ============================================================


class BacktestResultResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    scan_result_id: int

    underlying: str
    timeframe: str

    backtest_start: datetime
    backtest_end: datetime

    entry_signal: str
    entry_price: Decimal
    entry_time: datetime

    exit_reason: str
    exit_price: Decimal
    exit_time: datetime

    pnl_points: Decimal
    pnl_percent: Decimal
    is_profit: bool

    target_points: Decimal | None
    stoploss_points: Decimal | None
    max_holding_bars: int | None

    total_bars_held: int
    signal_flipped_at: datetime | None

    underlying_high: Decimal | None
    underlying_low: Decimal | None
    max_adverse_excursion: Decimal | None
    max_favorable_excursion: Decimal | None

    created_at: datetime


# ============================================================
# Combined response for a full scan + backtest
# ============================================================


class FullScanResponse(BaseModel):
    """
    Returned when run_backtest=True on a scan request.
    Contains both the scan details and the backtest result.
    """

    scan: OptionScanResponse
    backtest: BacktestResultResponse | None = None
    backtest_error: str | None = None


# ============================================================
# Backtest Summary (aggregate stats for a strategy page)
# ============================================================


class BacktestSummary(BaseModel):
    underlying: str
    timeframe: str
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate: Decimal
    avg_pnl_points: Decimal
    avg_pnl_percent: Decimal
    total_pnl_points: Decimal
    max_win: Decimal
    max_loss: Decimal
    avg_holding_bars: Decimal
