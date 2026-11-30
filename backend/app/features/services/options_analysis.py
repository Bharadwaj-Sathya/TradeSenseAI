from __future__ import annotations

"""
Options Analysis Service
========================

Orchestrates the scan → store → backtest pipeline.

Called from the route layer with a FastAPI request context
so it has access to:
  - app.state.breeze         (BreezeClient)
  - app.state.signal_engine  (SignalEngine)
  - app.state.live_candle_engine._history (live candle deques)
"""

from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import MarketDataException, NotFoundException
from app.core.logging import get_logger
from app.features.market_data.breeze_client import BreezeClient
from app.features.market_data.live_candle_engine import LiveCandleEngine
from app.features.market_data.options_scanner import OptionsScanner
from app.features.market_data.signal_engine import SignalEngine
from app.features.models.options_analysis import OptionScanResult
from app.features.repositories.candle import CandleRepository
from app.features.repositories.options_analysis import (
    BacktestRepository,
    OptionScanRepository,
)
from app.features.schemas.options_analysis import (
    BacktestRequest,
    OptionScanRequest,
)
from app.features.services.options_backtest import (
    BacktestParams as EngineParams,
    OptionsBacktestEngine,
)


logger = get_logger(__name__)


class OptionsAnalysisService:
    """
    High-level service for options strategy analysis.

    Responsibilities:
    1. Scan for a suggested strike based on the live signal.
    2. Persist the scan result.
    3. Optionally trigger a backtest.
    4. Return both results to the route.
    """

    def __init__(
        self,
        *,
        session: AsyncSession,
        breeze: BreezeClient,
        signal_engine: SignalEngine,
        live_candle_engine: LiveCandleEngine,
    ) -> None:
        self.session = session
        self.breeze = breeze
        self.signal_engine = signal_engine
        self.live_candle_engine = live_candle_engine

        self.scan_repo = OptionScanRepository(session)
        self.backtest_repo = BacktestRepository(session)
        self.candle_repo = CandleRepository(session)
        self.scanner = OptionsScanner(breeze)

    # ----------------------------------------------------------
    # Full scan (and optional backtest)
    # ----------------------------------------------------------

    async def scan(self, req: OptionScanRequest):
        """
        Run a live option scan.

        1. Gets the latest signal from the live candle engine.
        2. Finds the best strike.
        3. Fetches the live option quote.
        4. Persists the scan result.
        5. If req.run_backtest=True, runs a backtest.

        Returns (scan_result, backtest_result_or_none, error_or_none).
        """

        underlying = req.underlying.strip().upper()

        # ---------------------------------------------------------
        # Get latest candles from the live engine's in-memory history
        # ---------------------------------------------------------
        candle_history = self.live_candle_engine._history.get(underlying)

        if not candle_history or len(candle_history) < 5:
            raise MarketDataException(
                message=(
                    f"No live candle history for {underlying}. "
                    "Ensure the market is open and the engine is running."
                )
            )

        candles = list(candle_history)

        # ---------------------------------------------------------
        # Calculate signal
        # ---------------------------------------------------------
        now = datetime.now(timezone.utc)

        signal_results = self.signal_engine.calculate(
            symbol=underlying,
            candles=candles,
            timestamp=now,
        )

        # Pick the result matching the requested timeframe
        signal_result = next(
            (s for s in signal_results if s.timeframe == req.timeframe),
            None,
        )

        if signal_result is None:
            raise MarketDataException(
                message=f"No signal computed for timeframe {req.timeframe}"
            )

        underlying_price = signal_result.price

        # ---------------------------------------------------------
        # Build indicator snapshot from the same candle series
        # ---------------------------------------------------------
        indicator_snapshot = self._build_indicator_snapshot(
            candles=candles,
            timeframe=req.timeframe,
        )

        # ---------------------------------------------------------
        # Option scan
        # ---------------------------------------------------------
        # NO_TRADE: still save the scan, just mark it as NO_TRADE
        if signal_result.direction == "NO_TRADE":
            # Still store the scan so the user can see the signal state
            scan_record = OptionScanResult(
                underlying=underlying,
                exchange="NSE" if underlying != "SENSEX" else "BSE",
                timeframe=req.timeframe,
                signal_direction="NO_TRADE",
                signal_score=signal_result.score,
                underlying_price=underlying_price,
                option_type="CE",  # placeholder
                expiry_date=datetime.now(timezone.utc),
                strike_price=Decimal("0"),
                strike_selection_reason="NO_TRADE",
                scanned_at=now,
                notes="Signal is NO_TRADE; no option suggested.",
            )

            scan_record = await self.scan_repo.create(scan_record)
            return scan_record, None, "Signal is NO_TRADE — no option suggested."

        scanned = self.scanner.scan(
            underlying=underlying,
            signal_direction=signal_result.direction,
            signal_score=signal_result.score,
            underlying_price=underlying_price,
            expiry_offset_weeks=req.expiry_offset_weeks,
            strike_offset=req.strike_offset,
            indicator_snapshot=indicator_snapshot,
        )

        # ---------------------------------------------------------
        # Persist scan result
        # ---------------------------------------------------------
        exchange = "NSE" if underlying != "SENSEX" else "BSE"

        expiry_dt = datetime.combine(
            scanned.expiry_date,
            datetime.min.time(),
        ).replace(tzinfo=timezone.utc)

        scan_record = OptionScanResult(
            underlying=underlying,
            exchange=exchange,
            timeframe=req.timeframe,
            signal_direction=signal_result.direction,
            signal_score=signal_result.score,
            underlying_price=underlying_price,
            option_type=scanned.option_type,
            expiry_date=expiry_dt,
            strike_price=scanned.strike_price,
            strike_selection_reason=scanned.strike_selection_reason,
            option_ltp=scanned.ltp,
            option_bid=scanned.bid,
            option_ask=scanned.ask,
            option_oi=scanned.open_interest,
            option_volume=scanned.volume,
            implied_volatility=scanned.implied_volatility,
            ema9=indicator_snapshot.get("ema9"),
            ema21=indicator_snapshot.get("ema21"),
            rsi14=indicator_snapshot.get("rsi14"),
            momentum=indicator_snapshot.get("momentum"),
            scanned_at=now,
        )

        scan_record = await self.scan_repo.create(scan_record)

        # ---------------------------------------------------------
        # Optional backtest
        # ---------------------------------------------------------
        backtest_result = None
        backtest_error = None

        if req.run_backtest:
            try:
                bt_engine = OptionsBacktestEngine(
                    candle_repo=self.candle_repo,
                    scan_repo=self.scan_repo,
                    backtest_repo=self.backtest_repo,
                    signal_engine=self.signal_engine,
                )

                bt_params = EngineParams(
                    scan_result_id=scan_record.id,
                    lookback_bars=100,
                    target_points=None,
                    stoploss_points=None,
                    max_holding_bars=30,
                    exit_on_signal_flip=True,
                )

                backtest_result = await bt_engine.run(bt_params)

            except Exception as exc:
                logger.warning(
                    "Backtest failed for scan %s: %s",
                    scan_record.id,
                    exc,
                )
                backtest_error = str(exc)

        return scan_record, backtest_result, backtest_error

    # ----------------------------------------------------------
    # Manual backtest trigger
    # ----------------------------------------------------------

    async def run_backtest(self, req: BacktestRequest):
        """
        Manually trigger a backtest on an existing scan result.
        """

        scan = await self.scan_repo.get_by_id(req.scan_result_id)

        if scan is None:
            raise NotFoundException(
                message=f"OptionScanResult {req.scan_result_id} not found"
            )

        bt_engine = OptionsBacktestEngine(
            candle_repo=self.candle_repo,
            scan_repo=self.scan_repo,
            backtest_repo=self.backtest_repo,
            signal_engine=self.signal_engine,
        )

        params = EngineParams(
            scan_result_id=req.scan_result_id,
            lookback_bars=req.lookback_bars,
            target_points=req.target_points,
            stoploss_points=req.stoploss_points,
            max_holding_bars=req.max_holding_bars,
            exit_on_signal_flip=req.exit_on_signal_flip,
        )

        return await bt_engine.run(params)

    # ----------------------------------------------------------
    # Helpers
    # ----------------------------------------------------------

    def _build_indicator_snapshot(
        self,
        *,
        candles: list,
        timeframe: str,
    ) -> dict[str, Decimal | None]:
        """
        Re-use signal engine internals to extract EMA9, EMA21,
        RSI14, and momentum from the current candle series.
        """

        from app.features.market_data.signal_engine import SignalEngine

        timeframe_map = {"1m": 1, "3m": 3, "5m": 5, "15m": 15}
        minutes = timeframe_map.get(timeframe, 1)

        aggregated = SignalEngine._aggregate(
            candles=candles,
            minutes=minutes,
        )

        if len(aggregated) < 10:
            return {
                "ema9": None,
                "ema21": None,
                "rsi14": None,
                "momentum": None,
            }

        closes = [bar.close for bar in aggregated]

        ema9 = SignalEngine._ema(closes, 9)
        ema21 = SignalEngine._ema(closes, 21) if len(closes) >= 21 else None
        rsi14 = SignalEngine._rsi(closes, 14) if len(closes) >= 15 else None
        momentum = closes[-1] - closes[-5] if len(closes) >= 5 else None

        return {
            "ema9": ema9,
            "ema21": ema21,
            "rsi14": rsi14,
            "momentum": momentum,
        }
