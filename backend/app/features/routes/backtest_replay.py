from __future__ import annotations

"""
Backtest Replay Routes
======================

POST /backtest/replay        - Run a full 1-day bar-by-bar replay
GET  /backtest/replay/dates  - Return available trading dates for a symbol
"""

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import get_db
from app.core.exceptions import NotFoundException, ValidationException
from app.core.logging import get_logger
from app.features.market_data.signal_engine import PriceBar, SignalEngine
from app.features.market_data.strategies import (
    BarDebugInfo,
    MAX_CONSECUTIVE_LOSSES,
    MAX_DAILY_LOSS_R,
    PLAYBOOK_MAX_BARS,
    PLAYBOOK_MIN_SCORE,
    PLAYBOOK_NAME,
    PLAYBOOK_TIMEFRAME,
    TrendAlignedVWAPSweep,
    _flag_outliers,
    passes_score_filter,
    tag_day_type,
)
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

    exit_reason: str         # TARGET | STOPLOSS | SIGNAL_REVERSAL | TIMEOUT | EOD | DAILY_STOP
    pnl_points: float
    pnl_percent: float
    is_profit: bool

    bars_held: int
    max_favorable: float
    max_adverse: float

    # Indicator state at entry
    ema9: float | None
    ema21: float | None
    rsi14: float | None
    momentum: float | None

    # Checklist conditions that passed at entry
    conditions_met: list[str]
    atr_at_entry: float
    vwap_at_entry: float


class BarDebugEntry(BaseModel):
    """Per-bar evaluation breakdown — only populated when debug=True."""
    bar_index: int
    ist_time: str
    in_window: bool
    c1_bull: bool
    c1_bear: bool
    c2_zones: list[str]
    c3_bull: bool
    c3_bear: bool
    c4_bull: bool
    c4_bear: bool
    bull_score: int
    bear_score: int
    direction: str
    skip_reason: str
    atr: float
    vwap: float
    is_outlier: bool


class ReplayRequest(BaseModel):
    underlying: str = Field(..., description="NIFTY | BANKNIFTY | SENSEX")
    replay_date: str = Field(
        ...,
        description="Date string YYYY-MM-DD. Use 'latest' for the most recent trading day.",
    )
    # Manual SL/TP overrides — leave null to use playbook ATR-based defaults
    target_points: float | None = Field(
        default=None,
        description="Manual take-profit in underlying pts (overrides ATR-based 1.5R target)",
    )
    stoploss_points: float | None = Field(
        default=None,
        description="Manual stop-loss in underlying pts (overrides ATR-based 1.2×ATR SL)",
    )
    # Diagnostics flags
    debug: bool = Field(
        default=False,
        description="When True, include per-bar C1–C4 evaluation in debug_log.",
    )
    ignore_time_windows: bool = Field(
        default=False,
        description="Diagnostics toggle: skip the 09:45–11:30 / 13:45–14:45 IST gate.",
    )
    strategy_rules: list[dict[str, object]] | None = Field(
        default=None,
        description="Optional saved strategy conditions applied as an entry filter.",
    )
    rule_logic: str = Field(default="AND", pattern="^(AND|OR)$")
    custom_strategy: bool = Field(
        default=False,
        description="Use the saved strategy's EMA trend/pullback signal model.",
    )


class ReplayResponse(BaseModel):
    underlying: str
    exchange: str
    replay_date: str

    # Fixed playbook metadata
    playbook: str
    strategy_mode: str
    timeframe: str
    day_tag: str         # auto-detected: trend | range | gap | expiry | low_atr | normal
    is_low_atr_day: bool

    # Fixed parameters used
    min_score: int
    max_bars: int
    atr_sl_mult: float
    r_target: float

    total_candles: int
    market_open: str
    market_close: str

    candles: list[ReplayCandle]
    signals: list[ReplaySignal]
    trades: list[ReplayTrade]

    # Summary stats
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate: float          # %
    profit_factor: float     # gross_win / gross_loss  (0.0 if no losses)
    avg_win: float           # average winning trade pts
    avg_loss: float          # average losing trade pts (negative)
    total_pnl: float
    max_win: float
    max_loss: float
    max_drawdown: float      # largest peak-to-trough in cumulative P&L

    # Diagnostics — empty unless debug=True
    debug_log: list[BarDebugEntry]
    outlier_bar_indices: list[int]   # 1m bar indices where range > 5×ATR


# ─── Helpers ──────────────────────────────────────────────────────────────────

EXCHANGE_MAP = {"NIFTY": "NSE", "BANKNIFTY": "NSE", "SENSEX": "BSE"}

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


def _aggregate_to_timeframe(bars_1m: list[PriceBar], minutes: int) -> list[PriceBar]:
    if minutes == 1:
        return list(bars_1m)
    return SignalEngine._aggregate(candles=bars_1m, minutes=minutes)


def _indicator_snapshot(closes: list[Decimal]) -> dict[str, float | None]:
    if len(closes) < 10:
        return {"ema9": None, "ema21": None, "rsi14": None, "momentum": None}
    return {
        "ema9":     float(SignalEngine._ema(closes, 9)),
        "ema21":    float(SignalEngine._ema(closes, 21)) if len(closes) >= 21 else None,
        "rsi14":    float(SignalEngine._rsi(closes, 14)) if len(closes) >= 15 else None,
        "momentum": float(closes[-1] - closes[-5])       if len(closes) >= 5  else None,
    }


def _calc_max_drawdown(pnl_series: list[float]) -> float:
    """Largest peak-to-trough drawdown in the cumulative P&L curve."""
    if not pnl_series:
        return 0.0
    peak = -float("inf")
    max_dd = 0.0
    running = 0.0
    for pnl in pnl_series:
        running += pnl
        if running > peak:
            peak = running
        dd = peak - running
        if dd > max_dd:
            max_dd = dd
    return round(max_dd, 2)


# ─── Replay engine ────────────────────────────────────────────────────────────

def _run_replay(
    bars_1m: list[PriceBar],
    params: ReplayRequest,
) -> tuple[list[ReplaySignal], list[ReplayTrade], bool, list[BarDebugEntry]]:
    """
    Walk forward through 1m bars bar-by-bar using the fixed TVF playbook.

    Daily-loss-stop rules applied internally:
      • 2 consecutive losses → halt all new entries for the rest of the day
      • cumulative P&L ≤ −2R (approximated as −2 × first-trade SL) → halt

    Returns (signals_per_1m_bar, trades, is_low_atr_day, debug_log).
    debug_log is non-empty only when params.debug is True.
    """
    strategy = TrendAlignedVWAPSweep()
    timeframe_minutes = 3  # fixed by playbook

    signals_per_bar: list[ReplaySignal] = []
    trades: list[ReplayTrade] = []
    debug_log: list[BarDebugEntry] = []
    trade_id = 0

    is_low_atr_day = False

    # Per-trade exit levels (locked in at entry)
    trade_target: Decimal | None = None
    trade_sl:     Decimal | None = None

    in_trade           = False
    trade_direction    = ""
    entry_bar_index    = 0
    entry_price        = Decimal("0")
    entry_indicators: dict[str, float | None] = {}
    entry_conditions: list[str] = []
    entry_atr          = 0.0
    entry_vwap         = 0.0
    bars_since_entry   = 0
    mfe = Decimal("0")
    mae = Decimal("0")

    # Daily-loss-stop state
    daily_halt        = False
    consecutive_losses = 0
    daily_pnl_pts     = Decimal("0")
    first_sl_pts      = Decimal("0")   # used as "1R" reference for −2R check

    for i, bar in enumerate(bars_1m):
        # Rolling window: up to 400 1m bars (covers 15m EMA20 warmup)
        window_start = max(0, i - 399)
        window = bars_1m[window_start : i + 1]
        agg_snap = _aggregate_to_timeframe(list(window), timeframe_minutes)
        closes_now = [b.close for b in agg_snap]

        # ── Signal ───────────────────────────────────────────────────────
        if params.debug:
            strat_sig, dbg_info = strategy.evaluate_debug(
                list(window), i,
                ignore_time_windows=params.ignore_time_windows,
            )
            if dbg_info is not None:
                debug_log.append(BarDebugEntry(
                    bar_index=dbg_info.bar_index,
                    ist_time=dbg_info.ist_time,
                    in_window=dbg_info.in_window,
                    c1_bull=dbg_info.c1_bull,
                    c1_bear=dbg_info.c1_bear,
                    c2_zones=list(dbg_info.c2_zones),
                    c3_bull=dbg_info.c3_bull,
                    c3_bear=dbg_info.c3_bear,
                    c4_bull=dbg_info.c4_bull,
                    c4_bear=dbg_info.c4_bear,
                    bull_score=dbg_info.bull_score,
                    bear_score=dbg_info.bear_score,
                    direction=dbg_info.direction,
                    skip_reason=dbg_info.skip_reason,
                    atr=dbg_info.atr,
                    vwap=dbg_info.vwap,
                    is_outlier=dbg_info.is_outlier,
                ))
        else:
            strat_sig = strategy.evaluate(
                list(window),
                ignore_time_windows=params.ignore_time_windows,
            )

        # Detect low-ATR day flag from first meaningful signal
        if strat_sig.is_low_atr_day and not is_low_atr_day:
            is_low_atr_day = True

        direction: str = strat_sig.direction
        score: int     = strat_sig.score

        custom_conditions: list[str] = []
        custom_atr = strat_sig.atr
        custom_vwap = strat_sig.vwap
        custom_sl = strat_sig.suggested_sl_points
        custom_target = strat_sig.suggested_target_points
        if params.custom_strategy and len(closes_now) >= 22:
            ema9_now = SignalEngine._ema(closes_now, 9)
            ema21_now = SignalEngine._ema(closes_now, 21)
            prior_closes = closes_now[:-1]
            ema9_prior = SignalEngine._ema(prior_closes, 9)
            previous = agg_snap[-2]
            current = agg_snap[-1]
            # Trend aligned pullback reclaim: price crosses its fast EMA while
            # the fast/slow EMA structure agrees. Signals use only bars seen so far.
            bullish = (
                ema9_now > ema21_now
                and previous.close <= ema9_prior
                and current.close > ema9_now
                and current.close > previous.close
            )
            bearish = (
                ema9_now < ema21_now
                and previous.close >= ema9_prior
                and current.close < ema9_now
                and current.close < previous.close
            )
            if bullish != bearish:
                direction = "BULLISH" if bullish else "BEARISH"
                score = 1
                custom_conditions = [
                    "EMA9 above EMA21" if bullish else "EMA9 below EMA21",
                    "Price reclaimed EMA9" if bullish else "Price lost EMA9",
                ]
                if len(agg_snap) >= 2:
                    # Use the playbook's ATR when available; warmup still has a
                    # non-zero ATR estimate for early custom-strategy signals.
                    if strat_sig.atr > 0:
                        custom_atr = strat_sig.atr
                    custom_sl = max(custom_atr, 0.01)
                    custom_target = round(custom_sl * 1.5, 2)
                    custom_vwap = strat_sig.vwap
            else:
                direction = "NO_TRADE"
                score = 0
        elif params.custom_strategy:
            direction = "NO_TRADE"
            score = 0

        signals_per_bar.append(
            ReplaySignal(timeframe=PLAYBOOK_TIMEFRAME, direction=direction, score=score)
        )

        # Saved indicator conditions filter the selected strategy's signal.
        # Every condition uses data available at this bar, so replay has no look-ahead.
        rules_match = True
        if params.strategy_rules:
            rule_results: list[bool] = []
            snapshot = _indicator_snapshot(closes_now)
            values: dict[str, float | None] = {
                "RSI (14)": snapshot["rsi14"], "EMA 9": snapshot["ema9"],
                "EMA 21": snapshot["ema21"], "Close": float(closes_now[-1]) if closes_now else None,
                "Momentum (5)": snapshot["momentum"],
            }
            for rule in params.strategy_rules:
                actual = values.get(str(rule.get("indicator", "")))
                try:
                    expected = float(rule.get("value", "nan"))
                except (TypeError, ValueError):
                    rule_results.append(False)
                    continue
                operator = rule.get("operator")
                rule_results.append(actual is not None and (
                    (operator == "<" and actual < expected)
                    or (operator == "<=" and actual <= expected)
                    or (operator == ">" and actual > expected)
                    or (operator == ">=" and actual >= expected)
                    or (operator == "==" and actual == expected)
                ))
            rules_match = (all(rule_results) if params.rule_logic == "AND" else any(rule_results))

        # ── Trade management ──────────────────────────────────────────────
        if in_trade:
            bars_since_entry += 1

            if trade_direction == "BULLISH":
                unrealised = bar.close - entry_price
            else:
                unrealised = entry_price - bar.close

            if unrealised > mfe:
                mfe = unrealised
            if unrealised < -mae:
                mae = -unrealised

            exit_reason: str | None = None

            eff_target = (
                Decimal(str(params.target_points)) if params.target_points is not None
                else trade_target
            )
            eff_sl = (
                Decimal(str(params.stoploss_points)) if params.stoploss_points is not None
                else trade_sl
            )

            if eff_target is not None and unrealised >= eff_target:
                exit_reason = "TARGET"
            elif eff_sl is not None and unrealised <= -eff_sl:
                exit_reason = "STOPLOSS"
            elif PLAYBOOK_EXIT_FLIP and (
                (trade_direction == "BULLISH" and direction == "BEARISH")
                or (trade_direction == "BEARISH" and direction == "BULLISH")
            ):
                exit_reason = "SIGNAL_REVERSAL"
            elif bars_since_entry >= PLAYBOOK_MAX_BARS:
                exit_reason = "TIMEOUT"
            elif i == len(bars_1m) - 1:
                exit_reason = "EOD"

            if exit_reason:
                exit_price = bar.close
                pnl_pts = float(
                    exit_price - entry_price if trade_direction == "BULLISH"
                    else entry_price - exit_price
                )
                pnl_pct = (pnl_pts / float(entry_price) * 100) if float(entry_price) else 0.0
                is_win  = pnl_pts > 0

                trades.append(ReplayTrade(
                    trade_id=trade_id,
                    signal_direction=trade_direction,
                    timeframe=PLAYBOOK_TIMEFRAME,
                    entry_bar_index=entry_bar_index,
                    entry_time=bars_1m[entry_bar_index].timestamp.isoformat(),
                    entry_price=float(entry_price),
                    exit_bar_index=i,
                    exit_time=bar.timestamp.isoformat(),
                    exit_price=float(exit_price),
                    exit_reason=exit_reason,
                    pnl_points=round(pnl_pts, 2),
                    pnl_percent=round(pnl_pct, 4),
                    is_profit=is_win,
                    bars_held=bars_since_entry,
                    max_favorable=float(mfe),
                    max_adverse=float(mae),
                    ema9=entry_indicators.get("ema9"),
                    ema21=entry_indicators.get("ema21"),
                    rsi14=entry_indicators.get("rsi14"),
                    momentum=entry_indicators.get("momentum"),
                    conditions_met=entry_conditions,
                    atr_at_entry=entry_atr,
                    vwap_at_entry=entry_vwap,
                ))

                in_trade = False
                trade_target = trade_sl = None
                trade_id += 1

                # Daily-loss-stop accounting
                daily_pnl_pts += Decimal(str(round(pnl_pts, 2)))
                if is_win:
                    consecutive_losses = 0
                else:
                    consecutive_losses += 1

                r_ref = first_sl_pts if first_sl_pts > 0 else Decimal("1")
                if (
                    consecutive_losses >= MAX_CONSECUTIVE_LOSSES
                    or daily_pnl_pts / r_ref <= MAX_DAILY_LOSS_R
                ):
                    daily_halt = True

        # ── Entry ─────────────────────────────────────────────────────────
        if (
            not in_trade
            and not daily_halt
            and (
                direction in {"BULLISH", "BEARISH"}
                if params.custom_strategy
                else passes_score_filter(strat_sig)
            )
            and rules_match
        ):
            in_trade           = True
            trade_direction    = direction
            entry_bar_index    = i
            entry_price        = bar.close
            bars_since_entry   = 0
            mfe = mae          = Decimal("0")
            entry_conditions   = custom_conditions if params.custom_strategy else list(strat_sig.conditions_met)
            if params.custom_strategy and params.strategy_rules:
                entry_conditions.extend(
                    f"Rule: {rule.get('indicator')} {rule.get('operator')} {rule.get('value')}"
                    for rule in params.strategy_rules
                )
            entry_atr          = custom_atr if params.custom_strategy else strat_sig.atr
            entry_vwap         = custom_vwap if params.custom_strategy else strat_sig.vwap

            # ATR-based exits locked at entry
            target_value = custom_target if params.custom_strategy else strat_sig.suggested_target_points
            stop_value = custom_sl if params.custom_strategy else strat_sig.suggested_sl_points
            trade_target = Decimal(str(target_value)) if target_value > 0 else None
            trade_sl = Decimal(str(stop_value)) if stop_value > 0 else None

            # Store first SL as the "1R" reference for daily-loss-stop
            if first_sl_pts == 0 and trade_sl is not None:
                first_sl_pts = trade_sl

            closes = [b.close for b in agg_snap]
            entry_indicators = _indicator_snapshot(closes)

    return signals_per_bar, trades, is_low_atr_day, debug_log


# ─── Routes ───────────────────────────────────────────────────────────────────


@router.post(
    "/replay",
    response_model=ReplayResponse,
    summary=f"Run a 1-day bar-by-bar replay ({PLAYBOOK_NAME})",
    description=(
        "Loads 1-minute candles for the requested date, auto-detects the day type, "
        "and replays bar-by-bar through the fixed TVF playbook. "
        "Returns trades with full checklist conditions, profit factor, "
        "avg win/loss, max drawdown, and candle series."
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

    # ── Fetch 1m candles ──────────────────────────────────────────────────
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

    if len(db_candles) < 20:
        raise NotFoundException(
            message=(
                f"Not enough candle data for {underlying} on {trading_date}. "
                f"Found {len(db_candles)} bars (need ≥ 20). "
                "Run historical sync first."
            )
        )

    bars_1m = [_to_price_bar(c) for c in db_candles]

    # ── Auto-tag day type ─────────────────────────────────────────────────
    day_tag = tag_day_type(bars_1m)

    # ── Detect outlier bars ───────────────────────────────────────────────
    outlier_flags = _flag_outliers(bars_1m, 14)
    outlier_bar_indices = [i for i, f in enumerate(outlier_flags) if f]

    # ── Run replay ────────────────────────────────────────────────────────
    signals, trades, is_low_atr, debug_log = _run_replay(bars_1m, req)

    # ── Summary stats ─────────────────────────────────────────────────────
    wins  = [t for t in trades if t.is_profit]
    loses = [t for t in trades if not t.is_profit]

    gross_win  = sum(t.pnl_points for t in wins)
    gross_loss = abs(sum(t.pnl_points for t in loses))

    total_pnl    = sum(t.pnl_points for t in trades)
    win_rate     = (len(wins) / len(trades) * 100) if trades else 0.0
    profit_factor = round(gross_win / gross_loss, 3) if gross_loss > 0 else (
        round(gross_win, 3) if gross_win > 0 else 0.0
    )
    avg_win  = round(gross_win  / len(wins),   2) if wins  else 0.0
    avg_loss = round(-gross_loss / len(loses), 2) if loses else 0.0  # negative
    max_win  = max((t.pnl_points for t in trades), default=0.0)
    max_loss = min((t.pnl_points for t in trades), default=0.0)
    max_dd   = _calc_max_drawdown([t.pnl_points for t in trades])

    replay_candles = [
        ReplayCandle(
            timestamp=b.timestamp.isoformat(),
            open=float(b.open), high=float(b.high),
            low=float(b.low),  close=float(b.close),
            volume=b.volume,
        )
        for b in bars_1m
    ]

    return ReplayResponse(
        underlying=underlying,
        exchange=exchange,
        replay_date=trading_date.isoformat(),
        playbook="EMA 9/21 Trend Pullback" if req.custom_strategy else PLAYBOOK_NAME,
        strategy_mode="ema_trend_pullback" if req.custom_strategy else "built_in_playbook",
        timeframe=PLAYBOOK_TIMEFRAME,
        day_tag=day_tag,
        is_low_atr_day=is_low_atr,
        min_score=PLAYBOOK_MIN_SCORE,
        max_bars=PLAYBOOK_MAX_BARS,
        atr_sl_mult=1.2,
        r_target=1.5,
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
        profit_factor=profit_factor,
        avg_win=avg_win,
        avg_loss=avg_loss,
        total_pnl=round(total_pnl, 2),
        max_win=round(max_win, 2),
        max_loss=round(max_loss, 2),
        max_drawdown=max_dd,
        # C1–C4 diagnostics describe only the built-in playbook, not custom EMA entries.
        debug_log=[] if req.custom_strategy else debug_log,
        outlier_bar_indices=outlier_bar_indices,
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
        .limit(limit * 500)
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
