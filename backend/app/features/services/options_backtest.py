from __future__ import annotations

"""
Options Backtesting Engine
==========================

Replays historical underlying candles through the SignalEngine
and simulates a trade based on the scan result.

The backtest uses only the INDEX (NIFTY / BANKNIFTY / SENSEX)
price candles stored in the DB, NOT the actual option candle
prices.  This is correct for backtesting the signal quality —
we answer the question:

    "If this signal fired N bars ago, would the underlying
     have moved enough to make this option trade profitable?"

Entry
-----
  The entry bar is the first bar AFTER the signal was produced
  with the required direction.

Exit conditions (checked in order per bar)
-------------------------------------------
  1. TARGET:          underlying moved >= target_points in favour
  2. STOPLOSS:        underlying moved >= stoploss_points against
  3. SIGNAL_REVERSAL: signal flipped to opposite direction
  4. TIMEOUT:         held for max_holding_bars
  5. EOD:             end of backtest window

P&L
---
  pnl_points = exit_price - entry_price  (long side, i.e. CE or PE)
               or the reverse for a put (since we track underlying)

  Actually both CE and PE are directional bets on the UNDERLYING:
    CE → long → pnl = exit_underlying - entry_underlying
    PE → short → pnl = entry_underlying - exit_underlying

  pnl_percent = pnl_points / entry_price * 100
"""

import json
from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Sequence

from app.core.logging import get_logger
from app.features.market_data.signal_engine import PriceBar, SignalEngine
from app.features.models.options_analysis import BacktestResult, OptionScanResult
from app.features.repositories.candle import CandleRepository
from app.features.repositories.options_analysis import BacktestRepository, OptionScanRepository


logger = get_logger(__name__)


# ============================================================
# Input dataclass
# ============================================================


@dataclass
class BacktestParams:
    scan_result_id: int
    lookback_bars: int = 100
    target_points: Decimal | None = None
    stoploss_points: Decimal | None = None
    max_holding_bars: int = 30
    exit_on_signal_flip: bool = True


# ============================================================
# Engine
# ============================================================


class OptionsBacktestEngine:
    """
    Runs a vectorised backtest on a single option scan result.
    """

    def __init__(
        self,
        *,
        candle_repo: CandleRepository,
        scan_repo: OptionScanRepository,
        backtest_repo: BacktestRepository,
        signal_engine: SignalEngine,
    ) -> None:
        self.candle_repo = candle_repo
        self.scan_repo = scan_repo
        self.backtest_repo = backtest_repo
        self.signal_engine = signal_engine

    async def run(self, params: BacktestParams) -> BacktestResult:
        """
        Execute the backtest and persist the result.
        Returns the saved BacktestResult row.
        """

        # ---------------------------------------------------------
        # Load scan result
        # ---------------------------------------------------------
        scan = await self.scan_repo.get_by_id(params.scan_result_id)

        if scan is None:
            raise ValueError(
                f"OptionScanResult {params.scan_result_id} not found"
            )

        if scan.signal_direction == "NO_TRADE":
            raise ValueError(
                "Cannot backtest a NO_TRADE signal"
            )

        # ---------------------------------------------------------
        # Load historical candles
        # ---------------------------------------------------------
        # We load lookback_bars BEFORE the scan time + some forward
        # bars for the trade simulation.
        scan_ts = scan.scanned_at
        if scan_ts.tzinfo is None:
            scan_ts = scan_ts.replace(tzinfo=timezone.utc)

        all_candles = await self.candle_repo.get_range(
            exchange=scan.exchange,
            symbol=scan.underlying,
            timeframe="1m",
            start=scan_ts,
            end=datetime.now(timezone.utc),
        )

        # get_range returns start <= t < end, so we also need bars
        # before scan time for indicator warm-up
        warmup_candles = await self._load_warmup(scan, params.lookback_bars)

        full_candles = warmup_candles + list(all_candles)

        if len(full_candles) < 30:
            raise ValueError(
                f"Insufficient candle history for backtest: "
                f"{len(full_candles)} bars (need ≥ 30)"
            )

        # ---------------------------------------------------------
        # Convert to PriceBar
        # ---------------------------------------------------------
        bars = self._to_price_bars(full_candles)

        # ---------------------------------------------------------
        # Find entry bar: first bar AT or AFTER scanned_at
        # ---------------------------------------------------------
        scan_ts = scan.scanned_at
        if scan_ts.tzinfo is None:
            scan_ts = scan_ts.replace(tzinfo=timezone.utc)

        entry_idx = None
        for i, bar in enumerate(bars):
            bar_ts = bar.timestamp
            if bar_ts.tzinfo is None:
                bar_ts = bar_ts.replace(tzinfo=timezone.utc)
            if bar_ts >= scan_ts:
                entry_idx = i
                break

        if entry_idx is None:
            raise ValueError(
                "No candles found at or after the scan time for entry"
            )

        # Need at least warmup before entry
        if entry_idx < 25:
            entry_idx = 25  # minimum bars for signal calc

        # ---------------------------------------------------------
        # Simulate the trade bar by bar
        # ---------------------------------------------------------
        result = self._simulate(
            scan=scan,
            bars=bars,
            entry_idx=entry_idx,
            params=params,
        )

        # ---------------------------------------------------------
        # Persist and return
        # ---------------------------------------------------------
        saved = await self.backtest_repo.create(result)

        # Mark the scan as backtested
        await self.scan_repo.mark_backtested(params.scan_result_id)

        return saved

    # ----------------------------------------------------------
    # Load warmup candles (bars before scan time)
    # ----------------------------------------------------------

    async def _load_warmup(
        self,
        scan: OptionScanResult,
        lookback_bars: int,
    ) -> list:
        from datetime import timedelta

        scan_ts = scan.scanned_at
        if scan_ts.tzinfo is None:
            scan_ts = scan_ts.replace(tzinfo=timezone.utc)

        # Rough estimate: 1m bars → go back lookback_bars minutes
        warmup_start = scan_ts - timedelta(minutes=lookback_bars + 50)

        return await self.candle_repo.get_range(
            exchange=scan.exchange,
            symbol=scan.underlying,
            timeframe="1m",
            start=warmup_start,
            end=scan_ts,
        )

    # ----------------------------------------------------------
    # Simulate trade
    # ----------------------------------------------------------

    def _simulate(
        self,
        *,
        scan: OptionScanResult,
        bars: list[PriceBar],
        entry_idx: int,
        params: BacktestParams,
    ) -> BacktestResult:
        """
        Walk forward from entry_idx bar by bar.
        Returns an unsaved BacktestResult object.
        """

        entry_bar = bars[entry_idx]
        entry_price = entry_bar.close
        entry_time = entry_bar.timestamp
        is_long = scan.signal_direction == "BULLISH"

        # Underlying high/low during the trade
        trade_high = entry_price
        trade_low = entry_price

        # MFE / MAE
        max_favorable = Decimal("0")
        max_adverse = Decimal("0")

        exit_price = entry_price
        exit_time = entry_time
        exit_reason = "EOD"
        bars_held = 0
        signal_flipped_at: datetime | None = None

        # We'll track bar indices for the trade duration
        trade_bars: list[dict[str, Any]] = []

        for i in range(entry_idx + 1, len(bars)):
            bar = bars[i]
            bars_held += 1

            # Track range
            trade_high = max(trade_high, bar.high)
            trade_low = min(trade_low, bar.low)

            # P&L in underlying points (not option premium)
            if is_long:
                unrealised_pnl = bar.close - entry_price
            else:
                unrealised_pnl = entry_price - bar.close

            # MFE / MAE
            if unrealised_pnl > max_favorable:
                max_favorable = unrealised_pnl
            if unrealised_pnl < -max_adverse:
                max_adverse = -unrealised_pnl

            # Snapshot for JSON
            trade_bars.append(
                {
                    "ts": bar.timestamp.isoformat(),
                    "o": float(bar.open),
                    "h": float(bar.high),
                    "l": float(bar.low),
                    "c": float(bar.close),
                    "pnl": float(unrealised_pnl),
                }
            )

            # ----- Exit conditions -----

            # 1. Target
            if (
                params.target_points is not None
                and unrealised_pnl >= params.target_points
            ):
                exit_price = bar.close
                exit_time = bar.timestamp
                exit_reason = "TARGET"
                break

            # 2. Stoploss
            if (
                params.stoploss_points is not None
                and unrealised_pnl <= -params.stoploss_points
            ):
                exit_price = bar.close
                exit_time = bar.timestamp
                exit_reason = "STOPLOSS"
                break

            # 3. Signal reversal
            if params.exit_on_signal_flip:
                window = bars[max(0, i - 24) : i + 1]
                signals = self.signal_engine.calculate(
                    symbol=scan.underlying,
                    candles=window,
                    timestamp=bar.timestamp,
                )

                for sig in signals:
                    if sig.timeframe == scan.timeframe:
                        flipped = (
                            is_long and sig.direction == "BEARISH"
                        ) or (
                            not is_long and sig.direction == "BULLISH"
                        )
                        if flipped:
                            if signal_flipped_at is None:
                                signal_flipped_at = bar.timestamp
                            exit_price = bar.close
                            exit_time = bar.timestamp
                            exit_reason = "SIGNAL_REVERSAL"
                            break

                if exit_reason == "SIGNAL_REVERSAL":
                    break

            # 4. Timeout
            if bars_held >= params.max_holding_bars:
                exit_price = bar.close
                exit_time = bar.timestamp
                exit_reason = "TIMEOUT"
                break

        else:
            # Reached end of available bars without hitting exit
            last_bar = bars[-1]
            exit_price = last_bar.close
            exit_time = last_bar.timestamp
            exit_reason = "EOD"

        # ---------------------------------------------------------
        # Final P&L
        # ---------------------------------------------------------
        if is_long:
            pnl_points = exit_price - entry_price
        else:
            pnl_points = entry_price - exit_price

        pnl_percent = (
            (pnl_points / entry_price * Decimal("100"))
            if entry_price != 0
            else Decimal("0")
        )

        is_profit = pnl_points > 0

        # ---------------------------------------------------------
        # Build result object
        # ---------------------------------------------------------
        backtest_start = bars[entry_idx].timestamp
        backtest_end = exit_time

        return BacktestResult(
            scan_result_id=params.scan_result_id,
            underlying=scan.underlying,
            timeframe=scan.timeframe,
            backtest_start=backtest_start,
            backtest_end=backtest_end,
            entry_signal=scan.signal_direction,
            entry_price=entry_price,
            entry_time=entry_time,
            exit_reason=exit_reason,
            exit_price=exit_price,
            exit_time=exit_time,
            pnl_points=pnl_points,
            pnl_percent=pnl_percent,
            is_profit=is_profit,
            target_points=params.target_points,
            stoploss_points=params.stoploss_points,
            max_holding_bars=params.max_holding_bars,
            total_bars_held=bars_held,
            signal_flipped_at=signal_flipped_at,
            underlying_high=trade_high,
            underlying_low=trade_low,
            max_adverse_excursion=max_adverse,
            max_favorable_excursion=max_favorable,
            candle_data_json=json.dumps(trade_bars[-100:]),  # last 100 bars max
        )

    # ----------------------------------------------------------
    # Helpers
    # ----------------------------------------------------------

    @staticmethod
    def _to_price_bars(candles: list) -> list[PriceBar]:
        bars: list[PriceBar] = []

        for c in candles:
            ts = c.timestamp
            if hasattr(ts, "tzinfo") and ts.tzinfo is None:
                ts = ts.replace(tzinfo=timezone.utc)

            bars.append(
                PriceBar(
                    timestamp=ts,
                    open=Decimal(str(c.open)),
                    high=Decimal(str(c.high)),
                    low=Decimal(str(c.low)),
                    close=Decimal(str(c.close)),
                    volume=int(c.volume or 0),
                )
            )

        # Deduplicate by timestamp (keep last)
        seen: dict[datetime, PriceBar] = {}
        for bar in bars:
            seen[bar.timestamp] = bar

        return list(seen.values())
