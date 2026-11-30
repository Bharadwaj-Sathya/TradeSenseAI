from __future__ import annotations

"""
Backtest Replay Routes
======================

POST /backtest/replay          - Run a full 1-day replay and return all trades
GET  /backtest/replay/candles  - Return raw 1m candles for a date + symbol
GET  /backtest/replay/dates    - Return available trading dates for a symbol
"""

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import get_db
from app.core.exceptions import NotFoundException, ValidationException
from app.core.logging import get_logger
from app.features.market_data.signal_engine import PriceBar, SignalEngine
from app.features.models.candle import Candle
from app.features.repositories.candle import CandleRepository


logger = get_logger(__name__)

router = APIRouter(prefix="/backtest", tags=["Backtest Replay"])

# ─── Schemas ──────────────────────────────────────────────────────────────────


class ReplayCandle(BaseModel):
    timestamp: str
    open: float
    high: float
    low: float
    close: float
    volume: int


class ReplaySignal(BaseModel):
    timeframe: str
    direction: str   # BULLISH | BEARISH | NO_TRADE
    score: int


class ReplayTrade(BaseModel):
    trade_id: int
    signal_direction: str    # BULLISH | BEARISH
    timeframe: str

    entry_bar_index: int
    entry_time: str
    entry_price: float

    exit_bar_index: int
    exit_time: str
    exit_price: float

    exit_reason: str         # TARGET | STOPLOSS | SIGNAL_REVERSAL | TIMEOUT | EOD
    pnl_points: float
    pnl_percent: float
    is_profit: bool

    bars_held: int
    max_favorable: float
    max_adverse: float

    # Signal state at entry
    ema9: float | None
    ema21: float | None
    rsi14: float | None
    momentum: float | None


class ReplayRequest(BaseModel):
    underlying: str = Field(..., description="NIFTY | BANKNIFTY | SENSEX")
    replay_date: str = Field(
        ...,
        description="Date string YYYY-MM-DD. Use 'latest' for the most recent trading day.",
    )
    timeframe: str = Field(default="5m", description="Signal timeframe: 1m | 3m | 5m | 15m")

    target_points: float | None = Field(default=None, description="Take profit in underlying pts")
    stoploss_points: float | None = Field(default=None, description="Stop loss in underlying pts")
    max_holding_bars: int = Field(default=30, ge=1, le=300)
    exit_on_signal_flip: bool = Field(default=True)

    # Min score threshold before taking a trade
    min_signal_score: int = Field(default=3, ge=1, le=4)


class ReplayResponse(BaseModel):
    underlying: str
    exchange: str
    replay_date: str
    timeframe: str

    total_candles: int
    market_open: str
    market_close: str

    candles: list[ReplayCandle]
    # signals[i] = signal at candle index i (1m aggregated to timeframe)
    signals: list[ReplaySignal]

    trades: list[ReplayTrade]

    # Summary
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate: float
    total_pnl: float
    max_win: float
    max_loss: float


# ─── Helpers ──────────────────────────────────────────────────────────────────

EXCHANGE_MAP = {"NIFTY": "NSE", "BANKNIFTY": "NSE", "SENSEX": "BSE"}

TIMEFRAME_MINUTES = {"1m": 1, "3m": 3, "5m": 5, "15m": 15}

MARKET_OPEN  = time(9, 15)
MARKET_CLOSE = time(15, 30)


def _to_price_bar(c: Candle) -> PriceBar:
    ts = c.timestamp
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return PriceBar(
        timestamp=ts,
        open=Decimal(str(c.open)),
        high=Decimal(str(c.high)),
        low=Decimal(str(c.low)),
        close=Decimal(str(c.close)),
        volume=int(c.volume or 0),
    )


def _aggregate_to_timeframe(
    bars_1m: list[PriceBar],
    minutes: int,
) -> list[PriceBar]:
    """Group 1m bars into N-minute bars."""
    if minutes == 1:
        return list(bars_1m)
    return SignalEngine._aggregate(candles=bars_1m, minutes=minutes)


def _indicator_snapshot(closes: list[Decimal]) -> dict[str, float | None]:
    if len(closes) < 10:
        return {"ema9": None, "ema21": None, "rsi14": None, "momentum": None}
    return {
        "ema9": float(SignalEngine._ema(closes, 9)),
        "ema21": float(SignalEngine._ema(closes, 21)) if len(closes) >= 21 else None,
        "rsi14": float(SignalEngine._rsi(closes, 14)) if len(closes) >= 15 else None,
        "momentum": float(closes[-1] - closes[-5]) if len(closes) >= 5 else None,
    }


# ─── Replay engine ────────────────────────────────────────────────────────────

def _run_replay(
    bars_1m: list[PriceBar],
    timeframe: str,
    params: ReplayRequest,
) -> tuple[list[ReplaySignal], list[ReplayTrade]]:
    """
    Walk forward through 1m bars one-by-one.

    At each bar:
      1. Aggregate the available 1m history into the requested timeframe.
      2. Run the signal engine on the aggregated bars.
      3. If not in a trade and signal qualifies → open trade.
      4. If in a trade → check exit conditions.

    Returns (signals_per_1m_bar, trades).
    """
    engine = SignalEngine()
    minutes = TIMEFRAME_MINUTES.get(timeframe, 5)

    signals_per_bar: list[ReplaySignal] = []
    trades: list[ReplayTrade] = []
    trade_id = 0

    # State
    in_trade = False
    trade_direction: str = ""
    entry_bar_index: int = 0
    entry_price: Decimal = Decimal("0")
    entry_indicators: dict[str, float | None] = {}
    bars_since_entry: int = 0
    mfe = Decimal("0")
    mae = Decimal("0")

    for i, bar in enumerate(bars_1m):
        # Build lookback: use up to 300 1m bars ending here
        window_start = max(0, i - 299)
        window = bars_1m[window_start : i + 1]

        # Aggregate and calculate signal
        agg = _aggregate_to_timeframe(list(window), minutes)
        sig_results = engine.calculate(
            symbol=params.underlying,
            candles=agg,
            timestamp=bar.timestamp,
        )

        # Find the requested timeframe result
        sig = next((s for s in sig_results if s.timeframe == timeframe), None)
        direction = sig.direction if sig else "NO_TRADE"
        score = sig.score if sig else 0

        signals_per_bar.append(
            ReplaySignal(timeframe=timeframe, direction=direction, score=score)
        )

        # ── Trade management ──────────────────────────────────────────────

        if in_trade:
            bars_since_entry += 1
            current_price = bar.close

            # Unrealised P&L in underlying points
            if trade_direction == "BULLISH":
                unrealised = current_price - entry_price
            else:
                unrealised = entry_price - current_price

            # MFE / MAE
            if unrealised > mfe:
                mfe = unrealised
            if unrealised < -mae:
                mae = -unrealised

            exit_reason: str | None = None

            # 1. Target
            if (
                params.target_points is not None
                and unrealised >= Decimal(str(params.target_points))
            ):
                exit_reason = "TARGET"

            # 2. Stoploss
            elif (
                params.stoploss_points is not None
                and unrealised <= -Decimal(str(params.stoploss_points))
            ):
                exit_reason = "STOPLOSS"

            # 3. Signal reversal
            elif params.exit_on_signal_flip and (
                (trade_direction == "BULLISH" and direction == "BEARISH")
                or (trade_direction == "BEARISH" and direction == "BULLISH")
            ):
                exit_reason = "SIGNAL_REVERSAL"

            # 4. Timeout
            elif bars_since_entry >= params.max_holding_bars:
                exit_reason = "TIMEOUT"

            # 5. Last bar
            elif i == len(bars_1m) - 1:
                exit_reason = "EOD"

            if exit_reason:
                exit_price = bar.close
                if trade_direction == "BULLISH":
                    pnl_pts = float(exit_price - entry_price)
                else:
                    pnl_pts = float(entry_price - exit_price)

                pnl_pct = (pnl_pts / float(entry_price) * 100) if float(entry_price) else 0.0

                trades.append(
                    ReplayTrade(
                        trade_id=trade_id,
                        signal_direction=trade_direction,
                        timeframe=timeframe,
                        entry_bar_index=entry_bar_index,
                        entry_time=bars_1m[entry_bar_index].timestamp.isoformat(),
                        entry_price=float(entry_price),
                        exit_bar_index=i,
                        exit_time=bar.timestamp.isoformat(),
                        exit_price=float(exit_price),
                        exit_reason=exit_reason,
                        pnl_points=round(pnl_pts, 2),
                        pnl_percent=round(pnl_pct, 4),
                        is_profit=pnl_pts > 0,
                        bars_held=bars_since_entry,
                        max_favorable=float(mfe),
                        max_adverse=float(mae),
                        ema9=entry_indicators.get("ema9"),
                        ema21=entry_indicators.get("ema21"),
                        rsi14=entry_indicators.get("rsi14"),
                        momentum=entry_indicators.get("momentum"),
                    )
                )
                in_trade = False
                trade_id += 1

        # ── Entry logic (only when not in a trade) ────────────────────────

        if not in_trade and direction in ("BULLISH", "BEARISH"):
            if abs(score) >= params.min_signal_score:
                in_trade = True
                trade_direction = direction
                entry_bar_index = i
                entry_price = bar.close
                bars_since_entry = 0
                mfe = Decimal("0")
                mae = Decimal("0")

                # Indicators at entry
                closes = [b.close for b in agg]
                entry_indicators = _indicator_snapshot(closes)

    return signals_per_bar, trades


# ─── Routes ───────────────────────────────────────────────────────────────────


@router.post(
    "/replay",
    response_model=ReplayResponse,
    summary="Run a 1-day bar-by-bar replay",
    description=(
        "Loads 1-minute candles for the requested date, replays them "
        "through the signal engine bar-by-bar, and returns all trades "
        "taken along with the full candle + signal series for the chart."
    ),
)
async def run_replay(
    req: ReplayRequest,
    session: AsyncSession = Depends(get_db),
) -> ReplayResponse:
    underlying = req.underlying.strip().upper()
    exchange = EXCHANGE_MAP.get(underlying)

    if exchange is None:
        raise ValidationException(
            message=f"Unknown underlying: {underlying}. Use NIFTY, BANKNIFTY, or SENSEX."
        )

    # ── Resolve replay date ───────────────────────────────────────────────
    if req.replay_date.lower() == "latest":
        # Find the most recent date with candles
        result = await session.execute(
            select(Candle.timestamp)
            .where(Candle.exchange == exchange, Candle.symbol == underlying, Candle.timeframe == "1m")
            .order_by(Candle.timestamp.desc())
            .limit(1)
        )
        row = result.scalar_one_or_none()
        if row is None:
            raise NotFoundException(message=f"No candles found for {underlying}")
        trading_date = row.date() if hasattr(row, "date") else row.replace(tzinfo=None).date()
    else:
        try:
            trading_date = date.fromisoformat(req.replay_date)
        except ValueError:
            raise ValidationException(message=f"Invalid date: {req.replay_date}. Use YYYY-MM-DD.")

    # ── Fetch 1m candles for that day ─────────────────────────────────────
    day_start = datetime.combine(trading_date, MARKET_OPEN, tzinfo=timezone.utc)
    day_end   = datetime.combine(trading_date, MARKET_CLOSE, tzinfo=timezone.utc)

    repo = CandleRepository(session)
    db_candles = await repo.get_range(
        exchange=exchange,
        symbol=underlying,
        timeframe="1m",
        start=day_start,
        end=day_end + timedelta(minutes=1),
    )

    if len(db_candles) < 10:
        raise NotFoundException(
            message=(
                f"Not enough candle data for {underlying} on {trading_date}. "
                f"Found {len(db_candles)} bars (need ≥ 10). "
                "Run historical sync first."
            )
        )

    bars_1m = [_to_price_bar(c) for c in db_candles]

    # ── Run replay ────────────────────────────────────────────────────────
    signals, trades = _run_replay(bars_1m, req.timeframe, req)

    # ── Summary ───────────────────────────────────────────────────────────
    wins  = [t for t in trades if t.is_profit]
    loses = [t for t in trades if not t.is_profit]
    total_pnl  = sum(t.pnl_points for t in trades)
    max_win    = max((t.pnl_points for t in trades), default=0.0)
    max_loss   = min((t.pnl_points for t in trades), default=0.0)
    win_rate   = (len(wins) / len(trades) * 100) if trades else 0.0

    replay_candles = [
        ReplayCandle(
            timestamp=b.timestamp.isoformat(),
            open=float(b.open),
            high=float(b.high),
            low=float(b.low),
            close=float(b.close),
            volume=b.volume,
        )
        for b in bars_1m
    ]

    return ReplayResponse(
        underlying=underlying,
        exchange=exchange,
        replay_date=trading_date.isoformat(),
        timeframe=req.timeframe,
        total_candles=len(bars_1m),
        market_open=day_start.isoformat(),
        market_close=day_end.isoformat(),
        candles=replay_candles,
        signals=signals,
        trades=trades,
        total_trades=len(trades),
        winning_trades=len(wins),
        losing_trades=len(loses),
        win_rate=round(win_rate, 2),
        total_pnl=round(total_pnl, 2),
        max_win=round(max_win, 2),
        max_loss=round(max_loss, 2),
    )


@router.get(
    "/replay/dates",
    response_model=list[str],
    summary="List available trading dates for a symbol",
)
async def list_available_dates(
    underlying: str = Query(...),
    limit: int = Query(default=30, ge=1, le=365),
    session: AsyncSession = Depends(get_db),
) -> list[str]:
    underlying = underlying.strip().upper()
    exchange = EXCHANGE_MAP.get(underlying)

    if exchange is None:
        raise ValidationException(message=f"Unknown underlying: {underlying}")

    result = await session.execute(
        select(Candle.timestamp)
        .where(Candle.exchange == exchange, Candle.symbol == underlying, Candle.timeframe == "1m")
        .order_by(Candle.timestamp.desc())
        .limit(limit * 500)   # fetch enough to deduplicate by date
    )
    rows = result.scalars().all()

    seen: set[str] = set()
    dates: list[str] = []
    for ts in rows:
        d = ts.date().isoformat() if hasattr(ts, "date") else str(ts)[:10]
        if d not in seen:
            seen.add(d)
            dates.append(d)
        if len(dates) >= limit:
            break

    return dates
