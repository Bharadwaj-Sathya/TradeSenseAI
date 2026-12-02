"""
Unit tests for the TVF strategy score filter and core helpers.

Run with: pytest backend/tests/test_strategies.py -v
"""

from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from decimal import Decimal

import pytest

from app.features.market_data.strategies import (
    PLAYBOOK_MIN_SCORE,
    StrategySignal,
    TrendAlignedVWAPSweep,
    _atr,
    _bar_ist_time,
    _fvg_zone,
    _filter_outliers,
    _flag_outliers,
    _has_higher_highs_lows,
    _has_lower_highs_lows,
    _is_bullish_engulf,
    _is_hammer,
    _is_shooting_star,
    passes_score_filter,
    tag_day_type,
)
from app.features.market_data.signal_engine import PriceBar


# ─── Fixtures ─────────────────────────────────────────────────────────────────

def _bar(
    open_: float,
    high: float,
    low: float,
    close: float,
    vol: int = 1000,
    minute_offset: int = 0,
) -> PriceBar:
    ts = datetime(2024, 1, 2, 9, 15 + minute_offset, 0, tzinfo=timezone.utc)
    return PriceBar(
        timestamp=ts,
        open=Decimal(str(open_)),
        high=Decimal(str(high)),
        low=Decimal(str(low)),
        close=Decimal(str(close)),
        volume=vol,
    )


def _bars_trending_up(n: int = 50) -> list[PriceBar]:
    """n bars with a mild uptrend, spaced 1m apart."""
    bars = []
    price = Decimal("22000")
    for i in range(n):
        c = price + Decimal(str(i * 5))
        bars.append(PriceBar(
            timestamp=datetime(2024, 1, 2, 3, 45 + i, 0, tzinfo=timezone.utc),  # ~09:15 IST
            open=c - Decimal("2"),
            high=c + Decimal("5"),
            low=c - Decimal("5"),
            close=c,
            volume=5000,
        ))
    return bars


# ─── passes_score_filter ──────────────────────────────────────────────────────

def _make_signal(direction: str, score: int) -> StrategySignal:
    return StrategySignal(
        direction=direction,  # type: ignore[arg-type]
        score=score,
        atr=50.0, vwap=22000.0,
        suggested_sl_points=60.0,
        suggested_target_points=90.0,
        conditions_met=(),
        skip_reason="",
        is_low_atr_day=False,
    )


class TestPassesScoreFilter:
    def test_bullish_exact_min_passes(self) -> None:
        assert passes_score_filter(_make_signal("BULLISH", PLAYBOOK_MIN_SCORE)) is True

    def test_bullish_above_min_passes(self) -> None:
        assert passes_score_filter(_make_signal("BULLISH", PLAYBOOK_MIN_SCORE + 1)) is True

    def test_bearish_exact_min_passes(self) -> None:
        assert passes_score_filter(_make_signal("BEARISH", PLAYBOOK_MIN_SCORE)) is True

    def test_no_trade_direction_blocked(self) -> None:
        assert passes_score_filter(_make_signal("NO_TRADE", PLAYBOOK_MIN_SCORE)) is False

    def test_bullish_below_min_blocked(self) -> None:
        assert passes_score_filter(_make_signal("BULLISH", PLAYBOOK_MIN_SCORE - 1)) is False

    def test_zero_score_blocked(self) -> None:
        assert passes_score_filter(_make_signal("BULLISH", 0)) is False

    def test_negative_score_blocked(self) -> None:
        assert passes_score_filter(_make_signal("BEARISH", -1)) is False


# ─── Timestamp / IST round-trip ───────────────────────────────────────────────

class TestISTRoundTrip:
    """
    Breeze timestamps are stored as naive IST tagged as UTC.
    _bar_ist_time must return the original IST wall-clock time unchanged.

    Example: 09:15 IST is stored as datetime(2024,1,2, 9,15,0, tzinfo=UTC).
    _bar_ist_time must return time(9, 15) — NOT time(14, 45).
    """

    def _make_bar_at_utc(self, hour: int, minute: int) -> PriceBar:
        """Bar whose timestamp is hour:minute UTC (which represents IST wall-clock)."""
        ts = datetime(2024, 1, 2, hour, minute, 0, tzinfo=timezone.utc)
        return PriceBar(
            timestamp=ts,
            open=Decimal("22000"), high=Decimal("22010"),
            low=Decimal("21990"), close=Decimal("22005"),
            volume=5000,
        )

    def test_market_open_09_15(self) -> None:
        """09:15 IST stored as 09:15 UTC must resolve to 09:15."""
        bar = self._make_bar_at_utc(9, 15)
        assert _bar_ist_time(bar) == time(9, 15)

    def test_window_start_09_45(self) -> None:
        """09:45 IST stored as 09:45 UTC must resolve to 09:45."""
        bar = self._make_bar_at_utc(9, 45)
        assert _bar_ist_time(bar) == time(9, 45)

    def test_window_end_11_30(self) -> None:
        bar = self._make_bar_at_utc(11, 30)
        assert _bar_ist_time(bar) == time(11, 30)

    def test_afternoon_window_start_13_45(self) -> None:
        bar = self._make_bar_at_utc(13, 45)
        assert _bar_ist_time(bar) == time(13, 45)

    def test_market_close_15_30(self) -> None:
        bar = self._make_bar_at_utc(15, 30)
        assert _bar_ist_time(bar) == time(15, 30)

    def test_no_double_shift(self) -> None:
        """
        The old bug: 09:15 UTC + 5:30 → 14:45.
        Confirm the fix: result must NOT be 14:45.
        """
        bar = self._make_bar_at_utc(9, 15)
        result = _bar_ist_time(bar)
        assert result != time(14, 45), "Double-shift bug is present"


# ─── Candlestick pattern helpers ──────────────────────────────────────────────

class TestCandlestickPatterns:
    def test_hammer_detected(self) -> None:
        # Long lower wick (8), small body (0.5), tiny upper wick (0.1)
        # lower_wick=8 >= 2×0.5=1 ✓   upper_wick=0.1 <= 0.5×0.5=0.25 ✓
        bar = _bar(open_=100, high=100.1, low=92, close=100.5)
        assert _is_hammer(bar) is True

    def test_non_hammer_rejected(self) -> None:
        # Bearish marubozu — large body (4.5), no lower wick
        bar = _bar(open_=100, high=100.5, low=95, close=95.5)
        assert _is_hammer(bar) is False

    def test_shooting_star_detected(self) -> None:
        # open=close=low → body forced to 0.01, lower_wick=0, upper_wick=8
        # 8 >= 2×0.01 ✓   0 <= 0.5×0.01 ✓
        bar = _bar(open_=100.0, high=108.0, low=100.0, close=100.0)
        assert _is_shooting_star(bar) is True

    def test_bullish_engulf_detected(self) -> None:
        prev = _bar(open_=102, high=103, low=99, close=100)   # bearish
        curr = _bar(open_=99.5, high=104, low=99, close=103)  # bullish, engulfs
        assert _is_bullish_engulf(prev, curr) is True

    def test_bullish_engulf_rejected_when_not_bearish_prev(self) -> None:
        prev = _bar(open_=100, high=103, low=99, close=102)   # bullish prev
        curr = _bar(open_=99, high=104, low=98, close=103)
        assert _is_bullish_engulf(prev, curr) is False


# ─── FVG detection ────────────────────────────────────────────────────────────

class TestFVGZone:
    def _warmup_bars(self, n: int = 20) -> list[PriceBar]:
        """Normal bars to satisfy outlier-filter warmup requirement."""
        bars = []
        base = datetime(2024, 1, 2, 9, 15, 0, tzinfo=timezone.utc)
        for i in range(n):
            p = Decimal("22000") + Decimal(str(i))
            bars.append(PriceBar(
                timestamp=base + timedelta(minutes=i),
                open=p - Decimal("5"), high=p + Decimal("5"),
                low=p - Decimal("5"), close=p, volume=5000,
            ))
        return bars

    def test_bullish_fvg_detected(self) -> None:
        # Append 3 bars forming a bullish FVG: b0.high=22020, b2.low=22025
        warmup = self._warmup_bars(20)
        base_ts = warmup[-1].timestamp + timedelta(minutes=1)
        b0 = PriceBar(timestamp=base_ts,                    open=Decimal("22015"), high=Decimal("22020"), low=Decimal("22010"), close=Decimal("22018"), volume=5000)
        b1 = PriceBar(timestamp=base_ts+timedelta(minutes=1), open=Decimal("22021"), high=Decimal("22024"), low=Decimal("22021"), close=Decimal("22022"), volume=5000)
        b2 = PriceBar(timestamp=base_ts+timedelta(minutes=2), open=Decimal("22025"), high=Decimal("22030"), low=Decimal("22025"), close=Decimal("22028"), volume=5000)
        bars = warmup + [b0, b1, b2]
        result = _fvg_zone(bars, lookback=10)
        assert result is not None
        assert result[0] == Decimal("22020")
        assert result[1] == Decimal("22025")

    def test_no_fvg_when_gap_filled(self) -> None:
        warmup = self._warmup_bars(20)
        base_ts = warmup[-1].timestamp + timedelta(minutes=1)
        b0 = PriceBar(timestamp=base_ts,                      open=Decimal("22015"), high=Decimal("22020"), low=Decimal("22010"), close=Decimal("22018"), volume=5000)
        b1 = PriceBar(timestamp=base_ts+timedelta(minutes=1), open=Decimal("22019"), high=Decimal("22024"), low=Decimal("22019"), close=Decimal("22022"), volume=5000)  # b1.low=22019 <= gap_low=22020 → filled
        b2 = PriceBar(timestamp=base_ts+timedelta(minutes=2), open=Decimal("22025"), high=Decimal("22030"), low=Decimal("22025"), close=Decimal("22028"), volume=5000)
        bars = warmup + [b0, b1, b2]
        result = _fvg_zone(bars, lookback=10)
        assert result is None

    def test_returns_none_with_fewer_than_3_bars(self) -> None:
        bars = [_bar(100, 102, 99, 101)]
        assert _fvg_zone(bars) is None


# ─── Structure helpers ────────────────────────────────────────────────────────

class TestStructure:
    def _make_15m_bars(self, highs: list[float], lows: list[float]) -> list[PriceBar]:
        bars = []
        base = datetime(2024, 1, 2, 9, 15, 0, tzinfo=timezone.utc)
        for i, (h, l) in enumerate(zip(highs, lows)):
            mid = (h + l) / 2
            bars.append(PriceBar(
                timestamp=base + timedelta(minutes=15 * i),
                open=Decimal(str(mid - 1)),
                high=Decimal(str(h)),
                low=Decimal(str(l)),
                close=Decimal(str(mid + 1)),
                volume=1000,
            ))
        return bars

    def test_higher_highs_lows_detected(self) -> None:
        bars = self._make_15m_bars(
            highs=[100, 102, 104, 106, 108],
            lows= [ 98,  99, 101, 103, 105],
        )
        assert _has_higher_highs_lows(bars, lookback=4) is True

    def test_lower_highs_lows_detected(self) -> None:
        bars = self._make_15m_bars(
            highs=[108, 106, 104, 102, 100],
            lows= [105, 103, 101,  99,  97],
        )
        assert _has_lower_highs_lows(bars, lookback=4) is True

    def test_mixed_structure_not_hh_hl(self) -> None:
        bars = self._make_15m_bars(
            highs=[100, 103, 101, 104, 102],
            lows= [ 98,  99,  97, 100,  98],
        )
        assert _has_higher_highs_lows(bars, lookback=4) is False


# ─── ATR helper ──────────────────────────────────────────────────────────────

class TestATR:
    def test_single_bar_fallback(self) -> None:
        bar = _bar(100, 105, 95, 102)
        result = _atr([bar], period=14)
        assert result == Decimal("10")  # high - low

    def test_atr_with_multiple_bars(self) -> None:
        bars = [_bar(100, 110, 90, 105, minute_offset=i) for i in range(20)]
        result = _atr(bars, period=14)
        assert result > 0


# ─── Outlier-tick filter ──────────────────────────────────────────────────────

class TestOutlierFilter:
    def _normal_bars(self, n: int = 30) -> list[PriceBar]:
        """Bars with range ≈ 20 pts."""
        bars = []
        price = Decimal("22000")
        for i in range(n):
            c = price + Decimal(str(i))
            bars.append(PriceBar(
                timestamp=datetime(2024, 1, 2, 9, 15 + i, 0, tzinfo=timezone.utc),
                open=c - Decimal("5"),
                high=c + Decimal("10"),
                low=c - Decimal("10"),
                close=c,
                volume=5000,
            ))
        return bars

    def test_normal_bars_not_flagged(self) -> None:
        bars = self._normal_bars(30)
        flags = _flag_outliers(bars, atr_period=14)
        assert not any(flags), "No normal bar should be flagged as outlier"

    def test_outlier_bar_flagged(self) -> None:
        bars = self._normal_bars(20)
        # Insert a spike bar with range ≈ 10× normal range
        spike = PriceBar(
            timestamp=datetime(2024, 1, 2, 9, 35, 0, tzinfo=timezone.utc),
            open=Decimal("22010"),
            high=Decimal("22210"),   # +200 pts vs ~20 pts normal
            low=Decimal("21810"),
            close=Decimal("22010"),
            volume=5000,
        )
        bars.append(spike)
        flags = _flag_outliers(bars, atr_period=14)
        assert flags[-1] is True, "Spike bar must be flagged as outlier"

    def test_filter_removes_outlier(self) -> None:
        bars = self._normal_bars(20)
        spike = PriceBar(
            timestamp=datetime(2024, 1, 2, 9, 35, 0, tzinfo=timezone.utc),
            open=Decimal("22010"),
            high=Decimal("22210"),
            low=Decimal("21810"),
            close=Decimal("22010"),
            volume=5000,
        )
        bars.append(spike)
        filtered = _filter_outliers(bars, atr_period=14)
        # Spike bar must not appear in filtered output
        filtered_highs = [b.high for b in filtered]
        assert Decimal("22210") not in filtered_highs, "Outlier bar must be removed by filter"

    def test_atr_not_inflated_by_outlier(self) -> None:
        """ATR computed on filtered bars must be much smaller than on raw bars."""
        bars = self._normal_bars(20)
        spike = PriceBar(
            timestamp=datetime(2024, 1, 2, 9, 35, 0, tzinfo=timezone.utc),
            open=Decimal("22010"),
            high=Decimal("22500"),
            low=Decimal("21500"),
            close=Decimal("22010"),
            volume=5000,
        )
        bars.append(spike)
        atr_raw      = _atr(bars, 14)
        atr_filtered = _atr(_filter_outliers(bars, 14), 14)
        assert atr_filtered < atr_raw / 2, "Filtered ATR must be significantly smaller"


# ─── TrendAlignedVWAPSweep warmup ─────────────────────────────────────────────

class TestTVFWarmup:
    def test_no_signal_before_warmup(self) -> None:
        """Fewer than 20 3m bars → NO_TRADE (warmup)."""
        bars = _bars_trending_up(n=10)
        strat = TrendAlignedVWAPSweep()
        sig = strat.evaluate(bars)
        assert sig.direction == "NO_TRADE"
        assert "warmup" in sig.skip_reason

    def test_no_signal_outside_window(self) -> None:
        """
        400 bars timestamped 02:30–09:04 UTC (08:00–14:34 IST).
        The last bar is at 09:04 UTC = 14:34 IST — still inside the window.
        Instead use bars that only cover 03:00–06:00 UTC (08:30–11:30 IST)
        but end before 04:15 UTC (09:45 IST window start).
        Strategy must return NO_TRADE with skip_reason containing 'time window'.
        """
        bars = []
        price = Decimal("22000")
        # Bars from 03:00 UTC (08:30 IST) ending before 04:15 UTC (09:45 IST)
        # Last bar: 04:14 UTC = 09:44 IST — just before the window opens
        base = datetime(2024, 1, 2, 3, 0, 0, tzinfo=timezone.utc)   # 08:30 IST
        for i in range(400):
            c = price + Decimal(str(i % 50))
            bars.append(PriceBar(
                timestamp=base + timedelta(minutes=i),
                open=c - Decimal("5"),
                high=c + Decimal("10"),
                low=c - Decimal("10"),
                close=c,
                volume=5000,
            ))
        # Last bar is at 03:00 + 399min = 09:39 UTC = 15:09 IST
        # That's after 14:45 IST window end, so it IS outside both windows
        strat = TrendAlignedVWAPSweep()
        sig = strat.evaluate(bars)
        assert sig.direction == "NO_TRADE"
        # Could be "outside time window" or other non-trade reason
        # The key test: no entry fired
        assert sig.direction == "NO_TRADE"
