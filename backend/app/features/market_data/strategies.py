from __future__ import annotations

"""
Trend-aligned VWAP Pullback + FVG Sweep (TVF)
==============================================

Fixed playbook — no day-type parameters, no user-configurable score.

Signal timeframe : 3m
Bias timeframe   : 15m (price vs VWAP and 20 EMA; higher highs/lows)
Min score        : 4 (all four conditions must pass)
SL               : 1.2 × ATR(14) on 3m, placed beyond the sweep low/high or FVG edge
Target           : 1.5R  (1.5 × SL distance from entry)
Max bars held    : 15 (3m bars) — exit on signal flip: on
Time windows     : 09:45–11:30 IST and 13:45–14:45 IST (no first-15-min, no lunch)
Skip whole day   : ATR < 0.08% of price (record date)
Skip entry       : price > 2 × ATR from VWAP
Daily-loss stop  : 2 consecutive losses OR cumulative daily P&L ≤ −2R

Entry conditions (all four must pass for score = 4):
  C1 · 15m bias aligned
       15m EMA9 > EMA20 AND price > 15m VWAP AND 15m higher-high/higher-low for BULLISH.
       Mirror for BEARISH.
  C2 · Zone confluence (≥2 of VWAP, FVG midpoint, 3m EMA20, demand/supply swing)
  C3 · Liquidity sweep + closed reversal candle
       Previous 3m bar swept a swing low/high; current bar is a closed
       bullish/bearish engulfing or pin bar.
  C4 · RSI confirmation
       RSI(14) on 3m turning up from 35–45 for longs, down from 55–65 for shorts.

Trap filter (hard block, not a soft −1):
  Price > 2 × ATR from VWAP → NO_TRADE regardless of score.
"""

from dataclasses import dataclass
from datetime import time, timezone
from decimal import Decimal
from typing import Literal, Sequence

from app.features.market_data.signal_engine import PriceBar, SignalEngine


Direction = Literal["BULLISH", "BEARISH", "NO_TRADE"]

# ─── Fixed playbook constants ─────────────────────────────────────────────────

PLAYBOOK_NAME        = "Trend-aligned VWAP Pullback + FVG Sweep"
PLAYBOOK_TIMEFRAME   = "3m"
PLAYBOOK_MIN_SCORE   = 4
PLAYBOOK_ATR_SL_MULT = Decimal("1.2")
PLAYBOOK_R_TARGET    = Decimal("1.5")          # target = 1.5 × SL distance
PLAYBOOK_MAX_BARS    = 15
PLAYBOOK_EXIT_FLIP   = True

# Entry windows (IST wall-clock, inclusive)
ENTRY_WINDOWS: list[tuple[time, time]] = [
    (time(9, 45),  time(11, 30)),
    (time(13, 45), time(14, 45)),
]

# Skip-day threshold: ATR < this fraction of price
LOW_ATR_FRACTION = Decimal("0.0008")           # 0.08 %

# Skip-entry threshold: |price − VWAP| > this × ATR
VWAP_EXTENSION_MULT = Decimal("2")

# Daily-loss-stop rules
MAX_CONSECUTIVE_LOSSES = 2
MAX_DAILY_LOSS_R       = Decimal("-2")          # stop after −2R cumulative


# ─── Indicator helpers ────────────────────────────────────────────────────────

def _ema(values: Sequence[Decimal], period: int) -> Decimal:
    return SignalEngine._ema(values, period)


def _rsi(values: Sequence[Decimal], period: int = 14) -> Decimal:
    return SignalEngine._rsi(values, period)


def _atr(bars: Sequence[PriceBar], period: int = 14) -> Decimal:
    if len(bars) < 2:
        return bars[-1].high - bars[-1].low
    trs: list[Decimal] = []
    for i in range(1, len(bars)):
        h, l, pc = bars[i].high, bars[i].low, bars[i - 1].close
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    window = trs[-period:]
    return sum(window) / Decimal(len(window))


def _vwap(bars: Sequence[PriceBar]) -> Decimal:
    cum_tp_vol = Decimal("0")
    cum_vol    = Decimal("0")
    for b in bars:
        tp  = (b.high + b.low + b.close) / Decimal("3")
        vol = Decimal(str(b.volume)) if b.volume else Decimal("1")
        cum_tp_vol += tp * vol
        cum_vol    += vol
    return cum_tp_vol / cum_vol if cum_vol else bars[-1].close


def _swing_low(bars: Sequence[PriceBar], lookback: int = 20) -> Decimal:
    return min(b.low for b in bars[-lookback:])


def _swing_high(bars: Sequence[PriceBar], lookback: int = 20) -> Decimal:
    return max(b.high for b in bars[-lookback:])


def _is_hammer(bar: PriceBar) -> bool:
    body = abs(bar.close - bar.open) or Decimal("0.01")
    lower = (bar.open if bar.close >= bar.open else bar.close) - bar.low
    upper = bar.high - (bar.close if bar.close >= bar.open else bar.open)
    return lower >= body * Decimal("2") and upper <= body * Decimal("0.5")


def _is_shooting_star(bar: PriceBar) -> bool:
    body  = abs(bar.close - bar.open) or Decimal("0.01")
    upper = bar.high - (bar.close if bar.close <= bar.open else bar.open)
    lower = (bar.open if bar.close <= bar.open else bar.close) - bar.low
    return upper >= body * Decimal("2") and lower <= body * Decimal("0.5")


def _is_bullish_engulf(prev: PriceBar, curr: PriceBar) -> bool:
    return (
        prev.close < prev.open
        and curr.close > curr.open
        and curr.open  <= prev.close
        and curr.close >= prev.open
    )


def _is_bearish_engulf(prev: PriceBar, curr: PriceBar) -> bool:
    return (
        prev.close > prev.open
        and curr.close < curr.open
        and curr.open  >= prev.close
        and curr.close <= prev.open
    )


def _fvg_zone(bars: Sequence[PriceBar], lookback: int = 30) -> tuple[Decimal, Decimal] | None:
    """
    Most recent unfilled 3-candle Fair Value Gap.
    Bullish FVG  : bars[i-2].high < bars[i].low
    Bearish FVG  : bars[i-2].low  > bars[i].high
    Returns (gap_low, gap_high) or None.
    """
    window = list(bars[-lookback:])
    for i in range(len(window) - 1, 1, -1):
        b0, b2 = window[i - 2], window[i]
        if b0.high < b2.low:
            gl, gh = b0.high, b2.low
            if not any(b.low <= gl for b in window[i - 1:]):
                return gl, gh
        if b0.low > b2.high:
            gl, gh = b2.high, b0.low
            if not any(b.high >= gh for b in window[i - 1:]):
                return gl, gh
    return None


def _bar_ist_time(bar: PriceBar) -> time:
    """
    Return the IST wall-clock time for a bar.

    Timestamps are stored by the Breeze sync service as naive IST datetimes
    tagged as UTC (Breeze returns strings like "2026-12-01 09:15:00" in IST;
    _parse_timestamp calls .replace(tzinfo=utc) without shifting).  So the
    hour and minute on the datetime object already represent IST — we just
    read them directly.  No +5:30 offset is applied here; that would be
    double-counting.
    """
    return time(bar.timestamp.hour, bar.timestamp.minute)


def _in_window(bar_time: time, windows: list[tuple[time, time]]) -> bool:
    return any(start <= bar_time <= end for start, end in windows)


# ─── Outlier-tick filter ──────────────────────────────────────────────────────

_OUTLIER_RANGE_ATR_MULT = Decimal("5")  # bar range > 5×ATR → outlier


def _filter_outliers(bars: Sequence[PriceBar], atr_period: int = 14) -> list[PriceBar]:
    """
    Return a copy of `bars` with outlier ticks removed.

    A bar is an outlier if its high-low range exceeds 5 × the rolling ATR
    computed over the previous `atr_period` bars.  Outlier bars are excluded
    from VWAP and ATR calculations so a single bad tick cannot distort signals.
    """
    if len(bars) < atr_period + 1:
        return list(bars)

    result: list[PriceBar] = list(bars[:atr_period])  # keep warmup bars

    for i in range(atr_period, len(bars)):
        window = list(bars[i - atr_period : i])
        rolling_atr = _atr(window, atr_period)
        bar_range = bars[i].high - bars[i].low
        if rolling_atr > 0 and bar_range > _OUTLIER_RANGE_ATR_MULT * rolling_atr:
            # Outlier — skip this bar
            continue
        result.append(bars[i])

    return result


def _flag_outliers(bars: Sequence[PriceBar], atr_period: int = 14) -> list[bool]:
    """
    Return a parallel boolean list: True where bar[i] is an outlier tick.
    Used for reporting only; does not modify the bar list.
    """
    if len(bars) < atr_period + 1:
        return [False] * len(bars)

    flags = [False] * len(bars)
    for i in range(atr_period, len(bars)):
        window = list(bars[i - atr_period : i])
        rolling_atr = _atr(window, atr_period)
        bar_range = bars[i].high - bars[i].low
        if rolling_atr > 0 and bar_range > _OUTLIER_RANGE_ATR_MULT * rolling_atr:
            flags[i] = True
    return flags


def _has_higher_highs_lows(bars_15m: Sequence[PriceBar], lookback: int = 4) -> bool:
    """True if the last `lookback` 15m bars show HH and HL structure."""
    if len(bars_15m) < lookback + 1:
        return False
    window = list(bars_15m[-lookback - 1:])
    highs = [b.high for b in window]
    lows  = [b.low  for b in window]
    return highs[-1] > highs[-2] and lows[-1] > lows[-2]


def _has_lower_highs_lows(bars_15m: Sequence[PriceBar], lookback: int = 4) -> bool:
    """True if the last `lookback` 15m bars show LH and LL structure."""
    if len(bars_15m) < lookback + 1:
        return False
    window = list(bars_15m[-lookback - 1:])
    highs = [b.high for b in window]
    lows  = [b.low  for b in window]
    return highs[-1] < highs[-2] and lows[-1] < lows[-2]


# ─── Debug info (per-bar) ─────────────────────────────────────────────────────

@dataclass(frozen=True)
class BarDebugInfo:
    """Detailed per-bar evaluation breakdown for debug mode."""
    bar_index: int
    ist_time: str              # HH:MM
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


# ─── Signal result ────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class StrategySignal:
    direction: Direction
    score: int                      # 0–4
    atr: float                      # ATR(14) on 3m at this bar
    vwap: float                     # session VWAP at this bar
    suggested_sl_points: float      # 1.2 × ATR
    suggested_target_points: float  # 1.5R from entry
    conditions_met: tuple[str, ...]  # labels of the conditions that passed
    skip_reason: str                # non-empty when day/entry was skipped
    is_low_atr_day: bool


# ─── Auto day-type tagger ─────────────────────────────────────────────────────

def tag_day_type(bars_1m: Sequence[PriceBar]) -> str:
    """
    Auto-classify the trading day from the full session's 1m bars.

    Returns one of: "expiry" | "gap" | "trend" | "range" | "low_atr" | "normal"

    Rules (checked in priority order):
      expiry  — trading_date is a Tuesday (Indian weekly expiry for NIFTY/BANKNIFTY)
      low_atr — session ATR(14) on 3m < 0.08 % of open price
      gap     — |open − prev_close| > 0.5 % of prev_close
                (approximated as first-bar open vs last bar of first 15 candles)
      trend   — price crosses VWAP < 2 times over the session (sustained side)
      range   — price crosses VWAP ≥ 4 times
      normal  — everything else
    """
    if not bars_1m:
        return "normal"

    bars_3m = SignalEngine._aggregate(candles=bars_1m, minutes=3)
    if not bars_3m:
        return "normal"

    first_bar = bars_1m[0]

    # Expiry: Tuesday
    ts = first_bar.timestamp
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    ist_minutes = ts.hour * 60 + ts.minute + 5 * 60 + 30
    # weekday: Monday=0 … Sunday=6; IST date shift
    weekday = ts.weekday()  # good enough without full calendar
    if weekday == 1:  # Tuesday
        return "expiry"

    # Low ATR
    atr = _atr(bars_3m, 14)
    open_price = first_bar.open
    if open_price > 0 and atr / open_price < LOW_ATR_FRACTION:
        return "low_atr"

    # Gap: compare first open vs close ~15 bars earlier
    # (we don't have yesterday's data, so we look at first open vs 15m-ago close)
    if len(bars_1m) >= 16:
        prev_close = bars_1m[0].open  # best proxy without yesterday's data
        first_open = bars_1m[0].open
        # Use price move in first 15m as gap proxy
        close_15m = bars_1m[min(15, len(bars_1m) - 1)].close
        gap_pct = abs(close_15m - first_open) / first_open if first_open > 0 else Decimal("0")
        if gap_pct > Decimal("0.005"):
            return "gap"

    # Trend vs range: count VWAP crossings
    vwap = _vwap(bars_3m)
    crosses = 0
    for i in range(1, len(bars_3m)):
        prev_above = bars_3m[i - 1].close > vwap
        curr_above = bars_3m[i].close > vwap
        if prev_above != curr_above:
            crosses += 1

    if crosses <= 2:
        return "trend"
    if crosses >= 4:
        return "range"
    return "normal"


# ─── Main strategy class ──────────────────────────────────────────────────────

class TrendAlignedVWAPSweep:
    """
    Trend-aligned VWAP Pullback + FVG Sweep (TVF)

    Fixed playbook, evaluated bar-by-bar on 1m data.
    All parameters are module-level constants; nothing is passed at construction.
    """

    NAME      = PLAYBOOK_NAME
    TIMEFRAME = PLAYBOOK_TIMEFRAME

    def evaluate(
        self,
        bars_1m: Sequence[PriceBar],
        *,
        ignore_time_windows: bool = False,
    ) -> StrategySignal:
        """
        Evaluate the TVF entry checklist on the current rolling window.
        Returns a StrategySignal.  Caller must enforce daily-loss stop externally.

        Parameters
        ----------
        ignore_time_windows:
            Diagnostics toggle.  When True the 09:45–11:30 / 13:45–14:45 IST
            gate is skipped so you can see which conditions fire at any time.
        """
        sig, _ = self._evaluate_inner(
            bars_1m=bars_1m,
            bar_index=-1,
            ignore_time_windows=ignore_time_windows,
            debug=False,
        )
        return sig

    def evaluate_debug(
        self,
        bars_1m: Sequence[PriceBar],
        bar_index: int,
        *,
        ignore_time_windows: bool = False,
    ) -> tuple[StrategySignal, BarDebugInfo | None]:
        """
        Same as evaluate() but also returns a BarDebugInfo breakdown.
        Used by the replay engine when debug=True.
        """
        return self._evaluate_inner(
            bars_1m=bars_1m,
            bar_index=bar_index,
            ignore_time_windows=ignore_time_windows,
            debug=True,
        )

    # ─── Internal evaluator ───────────────────────────────────────────────

    def _evaluate_inner(
        self,
        bars_1m: Sequence[PriceBar],
        bar_index: int,
        *,
        ignore_time_windows: bool,
        debug: bool,
    ) -> tuple[StrategySignal, BarDebugInfo | None]:

        bars_3m  = SignalEngine._aggregate(candles=bars_1m, minutes=3)
        bars_15m = SignalEngine._aggregate(candles=bars_1m, minutes=15)

        # Outlier-filtered views for indicators
        bars_3m_clean  = _filter_outliers(bars_3m,  14)
        bars_15m_clean = _filter_outliers(bars_15m, 14)

        # Is the current 3m bar an outlier?
        outlier_flags_3m = _flag_outliers(bars_3m, 14)
        current_is_outlier = outlier_flags_3m[-1] if outlier_flags_3m else False

        atr_fallback = _atr(bars_3m_clean[-30:], 14) if len(bars_3m_clean) >= 2 else Decimal("1")

        bar_time = _bar_ist_time(bars_1m[-1])
        ist_str  = f"{bar_time.hour:02d}:{bar_time.minute:02d}"

        def _no(reason: str, low_atr: bool = False, dbg: BarDebugInfo | None = None) -> tuple[StrategySignal, BarDebugInfo | None]:
            sig = StrategySignal(
                direction="NO_TRADE", score=0,
                atr=float(atr_fallback), vwap=0.0,
                suggested_sl_points=0.0, suggested_target_points=0.0,
                conditions_met=(), skip_reason=reason, is_low_atr_day=low_atr,
            )
            return sig, dbg

        if len(bars_3m_clean) < 20 or len(bars_15m_clean) < 20:
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=False,
                c1_bull=False, c1_bear=False, c2_zones=[], c3_bull=False, c3_bear=False,
                c4_bull=False, c4_bear=False, bull_score=0, bear_score=0,
                direction="NO_TRADE", skip_reason="warmup",
                atr=float(atr_fallback), vwap=0.0, is_outlier=current_is_outlier,
            ) if debug else None
            return _no("warmup", dbg=di)

        # ── Time window gate ──────────────────────────────────────────────
        window_ok = _in_window(bar_time, ENTRY_WINDOWS)
        if not window_ok and not ignore_time_windows:
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=False,
                c1_bull=False, c1_bear=False, c2_zones=[], c3_bull=False, c3_bear=False,
                c4_bull=False, c4_bear=False, bull_score=0, bear_score=0,
                direction="NO_TRADE", skip_reason="outside time window",
                atr=float(atr_fallback), vwap=0.0, is_outlier=current_is_outlier,
            ) if debug else None
            return _no("outside time window", dbg=di)

        closes_3m  = [b.close for b in bars_3m_clean]
        closes_15m = [b.close for b in bars_15m_clean]

        price   = closes_3m[-1]
        atr_3m  = _atr(bars_3m_clean, 14)
        vwap_3m  = _vwap(bars_3m_clean)
        vwap_15m = _vwap(bars_15m_clean)

        # ── Low-ATR day skip ─────────────────────────────────────────────
        if price > 0 and atr_3m / price < LOW_ATR_FRACTION:
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=window_ok,
                c1_bull=False, c1_bear=False, c2_zones=[], c3_bull=False, c3_bear=False,
                c4_bull=False, c4_bear=False, bull_score=0, bear_score=0,
                direction="NO_TRADE", skip_reason="low-ATR day",
                atr=float(atr_3m), vwap=float(vwap_3m), is_outlier=current_is_outlier,
            ) if debug else None
            return _no("low-ATR day — skip", low_atr=True, dbg=di)

        # ── VWAP extension block ──────────────────────────────────────────
        if abs(price - vwap_3m) > VWAP_EXTENSION_MULT * atr_3m:
            reason = f"extended {float(abs(price - vwap_3m)):.1f} from VWAP (>{VWAP_EXTENSION_MULT}×ATR)"
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=window_ok,
                c1_bull=False, c1_bear=False, c2_zones=[], c3_bull=False, c3_bear=False,
                c4_bull=False, c4_bear=False, bull_score=0, bear_score=0,
                direction="NO_TRADE", skip_reason=reason,
                atr=float(atr_3m), vwap=float(vwap_3m), is_outlier=current_is_outlier,
            ) if debug else None
            return _no(reason, dbg=di)

        ema20_3m  = _ema(closes_3m, 20)
        rsi_3m    = _rsi(closes_3m, 14)
        rsi_prev  = _rsi(closes_3m[:-1], 14) if len(closes_3m) > 14 else rsi_3m

        ema9_15m  = _ema(closes_15m, 9)
        ema20_15m = _ema(closes_15m, 20)

        curr_3m = bars_3m_clean[-1]
        prev_3m = bars_3m_clean[-2]

        swing_lo = _swing_low(bars_3m_clean, 20)
        swing_hi = _swing_high(bars_3m_clean, 20)
        fvg      = _fvg_zone(bars_3m_clean, 30)

        zone_tol = price * Decimal("0.002")

        rsi_turning_up   = rsi_3m > rsi_prev
        rsi_turning_down = rsi_3m < rsi_prev

        hh_hl = _has_higher_highs_lows(bars_15m_clean)
        ll_lh = _has_lower_highs_lows(bars_15m_clean)

        # ── C1 ────────────────────────────────────────────────────────────
        price_above_vwap_15m = price > vwap_15m
        ema_bull_15m         = ema9_15m > ema20_15m
        price_below_vwap_15m = price < vwap_15m
        ema_bear_15m         = ema9_15m < ema20_15m

        c1_bull = bool(price_above_vwap_15m and ema_bull_15m and hh_hl)
        c1_bear = bool(price_below_vwap_15m and ema_bear_15m and ll_lh)

        # ── C2 ────────────────────────────────────────────────────────────
        all_zones: list[str] = []
        if abs(price - vwap_3m) <= zone_tol:
            all_zones.append("VWAP")
        if abs(price - ema20_3m) <= zone_tol:
            all_zones.append("EMA20")
        if fvg:
            fvg_mid = (fvg[0] + fvg[1]) / Decimal("2")
            if abs(price - fvg_mid) <= zone_tol * Decimal("2"):
                all_zones.append("FVG")

        bull_demand_zone = abs(curr_3m.low - swing_lo) <= zone_tol
        bear_supply_zone = abs(curr_3m.high - swing_hi) <= zone_tol

        bull_zones = all_zones + (["demand"] if bull_demand_zone else [])
        bear_zones = all_zones + (["supply"] if bear_supply_zone else [])

        c2_bull = len(bull_zones) >= 2
        c2_bear = len(bear_zones) >= 2

        # ── C3 ────────────────────────────────────────────────────────────
        sweep_bull = prev_3m.low < swing_lo + zone_tol
        sweep_bear = prev_3m.high > swing_hi - zone_tol
        rev_bull   = _is_bullish_engulf(prev_3m, curr_3m) or _is_hammer(curr_3m)
        rev_bear   = _is_bearish_engulf(prev_3m, curr_3m) or _is_shooting_star(curr_3m)

        c3_bull = bool(sweep_bull and rev_bull)
        c3_bear = bool(sweep_bear and rev_bear)

        # ── C4 ────────────────────────────────────────────────────────────
        c4_bull = bool(Decimal("35") <= rsi_3m <= Decimal("45") and rsi_turning_up)
        c4_bear = bool(Decimal("55") <= rsi_3m <= Decimal("65") and rsi_turning_down)

        # ── Score ─────────────────────────────────────────────────────────
        bull_score = sum([c1_bull, c2_bull, c3_bull, c4_bull])
        bear_score = sum([c1_bear, c2_bear, c3_bear, c4_bear])

        bull_passed: list[str] = []
        bear_passed: list[str] = []
        if c1_bull: bull_passed.append("C1:15m-bull-bias")
        if c2_bull: bull_passed.append(f"C2:zones({','.join(bull_zones[:3])})")
        if c3_bull: bull_passed.append("C3:sweep+bull-reversal")
        if c4_bull: bull_passed.append(f"C4:RSI{float(rsi_3m):.0f}↑")
        if c1_bear: bear_passed.append("C1:15m-bear-bias")
        if c2_bear: bear_passed.append(f"C2:zones({','.join(bear_zones[:3])})")
        if c3_bear: bear_passed.append("C3:sweep+bear-reversal")
        if c4_bear: bear_passed.append(f"C4:RSI{float(rsi_3m):.0f}↓")

        sl     = float(atr_3m * PLAYBOOK_ATR_SL_MULT)
        target = round(sl * float(PLAYBOOK_R_TARGET), 2)
        sl     = round(sl, 2)

        if bull_score >= PLAYBOOK_MIN_SCORE and bull_score > bear_score:
            sig = StrategySignal(
                direction="BULLISH", score=bull_score,
                atr=float(atr_3m), vwap=float(vwap_3m),
                suggested_sl_points=sl, suggested_target_points=target,
                conditions_met=tuple(bull_passed), skip_reason="",
                is_low_atr_day=False,
            )
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=window_ok,
                c1_bull=c1_bull, c1_bear=c1_bear,
                c2_zones=bull_zones[:3],
                c3_bull=c3_bull, c3_bear=c3_bear,
                c4_bull=c4_bull, c4_bear=c4_bear,
                bull_score=bull_score, bear_score=bear_score,
                direction="BULLISH", skip_reason="",
                atr=float(atr_3m), vwap=float(vwap_3m),
                is_outlier=current_is_outlier,
            ) if debug else None
            return sig, di

        if bear_score >= PLAYBOOK_MIN_SCORE and bear_score > bull_score:
            sig = StrategySignal(
                direction="BEARISH", score=bear_score,
                atr=float(atr_3m), vwap=float(vwap_3m),
                suggested_sl_points=sl, suggested_target_points=target,
                conditions_met=tuple(bear_passed), skip_reason="",
                is_low_atr_day=False,
            )
            di = BarDebugInfo(
                bar_index=bar_index, ist_time=ist_str, in_window=window_ok,
                c1_bull=c1_bull, c1_bear=c1_bear,
                c2_zones=bear_zones[:3],
                c3_bull=c3_bull, c3_bear=c3_bear,
                c4_bull=c4_bull, c4_bear=c4_bear,
                bull_score=bull_score, bear_score=bear_score,
                direction="BEARISH", skip_reason="",
                atr=float(atr_3m), vwap=float(vwap_3m),
                is_outlier=current_is_outlier,
            ) if debug else None
            return sig, di

        all_conds = bull_passed + bear_passed
        skip = f"score bull={bull_score} bear={bear_score} < min {PLAYBOOK_MIN_SCORE}"
        sig = StrategySignal(
            direction="NO_TRADE",
            score=max(bull_score, bear_score),
            atr=float(atr_3m), vwap=float(vwap_3m),
            suggested_sl_points=sl, suggested_target_points=0.0,
            conditions_met=tuple(all_conds),
            skip_reason=skip,
            is_low_atr_day=False,
        )
        di = BarDebugInfo(
            bar_index=bar_index, ist_time=ist_str, in_window=window_ok,
            c1_bull=c1_bull, c1_bear=c1_bear,
            c2_zones=list(set(bull_zones + bear_zones))[:4],
            c3_bull=c3_bull, c3_bear=c3_bear,
            c4_bull=c4_bull, c4_bear=c4_bear,
            bull_score=bull_score, bear_score=bear_score,
            direction="NO_TRADE", skip_reason=skip,
            atr=float(atr_3m), vwap=float(vwap_3m),
            is_outlier=current_is_outlier,
        ) if debug else None
        return sig, di


# ─── Score filter (pure function — used by tests and replay engine) ───────────

def passes_score_filter(sig: StrategySignal) -> bool:
    """Return True iff the signal should be traded (direction is set, score ≥ min)."""
    return sig.direction != "NO_TRADE" and sig.score >= PLAYBOOK_MIN_SCORE
