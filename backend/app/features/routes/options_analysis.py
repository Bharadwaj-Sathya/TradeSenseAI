from __future__ import annotations

"""
Options Analysis Routes
=======================

GET  /options/scan/latest         - Get recent scan results
POST /options/scan                - Run a live scan + optional backtest
POST /options/backtest            - Run backtest on an existing scan
GET  /options/backtest/{scan_id}  - Get all backtests for a scan
GET  /options/summary             - Aggregate backtest stats
GET  /options/scan/{scan_id}      - Get a specific scan result
"""

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import get_db
from app.core.exceptions import NotFoundException
from app.core.logging import get_logger
from app.features.repositories.options_analysis import (
    BacktestRepository,
    OptionScanRepository,
)
from app.features.schemas.options_analysis import (
    BacktestRequest,
    BacktestResultResponse,
    BacktestSummary,
    FullScanResponse,
    IndicatorSnapshot,
    OptionScanRequest,
    OptionScanResponse,
)
from app.features.services.options_analysis import OptionsAnalysisService


logger = get_logger(__name__)

router = APIRouter(
    prefix="/options",
    tags=["Options Analysis"],
)


# ============================================================
# Dependency: build service with app state
# ============================================================


def get_analysis_service(
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> OptionsAnalysisService:
    return OptionsAnalysisService(
        session=session,
        breeze=request.app.state.breeze,
        signal_engine=request.app.state.signal_engine,
        live_candle_engine=request.app.state.live_candle_engine,
    )


def get_scan_repo(
    session: AsyncSession = Depends(get_db),
) -> OptionScanRepository:
    return OptionScanRepository(session)


def get_backtest_repo(
    session: AsyncSession = Depends(get_db),
) -> BacktestRepository:
    return BacktestRepository(session)


# ============================================================
# Serializers
# ============================================================


def _scan_to_response(scan) -> OptionScanResponse:
    return OptionScanResponse(
        id=scan.id,
        underlying=scan.underlying,
        exchange=scan.exchange,
        timeframe=scan.timeframe,
        signal_direction=scan.signal_direction,
        signal_score=scan.signal_score,
        underlying_price=scan.underlying_price,
        option_type=scan.option_type,
        expiry_date=scan.expiry_date,
        strike_price=scan.strike_price,
        strike_selection_reason=scan.strike_selection_reason,
        option_ltp=scan.option_ltp,
        option_bid=scan.option_bid,
        option_ask=scan.option_ask,
        option_oi=scan.option_oi,
        option_volume=scan.option_volume,
        implied_volatility=scan.implied_volatility,
        indicators=IndicatorSnapshot(
            ema9=scan.ema9,
            ema21=scan.ema21,
            rsi14=scan.rsi14,
            momentum=scan.momentum,
        ),
        scanned_at=scan.scanned_at,
        is_backtested=scan.is_backtested,
        notes=scan.notes,
    )


def _backtest_to_response(bt) -> BacktestResultResponse:
    return BacktestResultResponse(
        id=bt.id,
        scan_result_id=bt.scan_result_id,
        underlying=bt.underlying,
        timeframe=bt.timeframe,
        backtest_start=bt.backtest_start,
        backtest_end=bt.backtest_end,
        entry_signal=bt.entry_signal,
        entry_price=bt.entry_price,
        entry_time=bt.entry_time,
        exit_reason=bt.exit_reason,
        exit_price=bt.exit_price,
        exit_time=bt.exit_time,
        pnl_points=bt.pnl_points,
        pnl_percent=bt.pnl_percent,
        is_profit=bt.is_profit,
        target_points=bt.target_points,
        stoploss_points=bt.stoploss_points,
        max_holding_bars=bt.max_holding_bars,
        total_bars_held=bt.total_bars_held,
        signal_flipped_at=bt.signal_flipped_at,
        underlying_high=bt.underlying_high,
        underlying_low=bt.underlying_low,
        max_adverse_excursion=bt.max_adverse_excursion,
        max_favorable_excursion=bt.max_favorable_excursion,
        created_at=bt.created_at,
    )


# ============================================================
# Routes
# ============================================================


@router.post(
    "/scan",
    response_model=FullScanResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Run a live option scan",
    description=(
        "Reads the live signal for the given underlying and timeframe, "
        "finds the best option strike, fetches a live quote, and optionally "
        "backtests the signal on historical candles."
    ),
)
async def run_scan(
    req: OptionScanRequest,
    service: OptionsAnalysisService = Depends(get_analysis_service),
):
    scan_record, backtest_result, backtest_error = await service.scan(req)

    scan_response = _scan_to_response(scan_record)

    bt_response = None
    if backtest_result is not None:
        bt_response = _backtest_to_response(backtest_result)

    return FullScanResponse(
        scan=scan_response,
        backtest=bt_response,
        backtest_error=backtest_error,
    )


@router.get(
    "/scan/latest",
    response_model=list[OptionScanResponse],
    summary="List recent option scan results",
)
async def list_scan_results(
    underlying: str | None = Query(default=None),
    timeframe: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    repo: OptionScanRepository = Depends(get_scan_repo),
):
    records = await repo.list_recent(
        underlying=underlying,
        timeframe=timeframe,
        limit=limit,
    )

    return [_scan_to_response(r) for r in records]


@router.get(
    "/scan/{scan_id}",
    response_model=OptionScanResponse,
    summary="Get a specific scan result",
)
async def get_scan_result(
    scan_id: int,
    repo: OptionScanRepository = Depends(get_scan_repo),
):
    record = await repo.get_by_id(scan_id)

    if record is None:
        raise NotFoundException(
            message=f"Scan result {scan_id} not found"
        )

    return _scan_to_response(record)


@router.post(
    "/backtest",
    response_model=BacktestResultResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Run a backtest on an existing scan result",
    description=(
        "Replays historical underlying candles through the signal engine "
        "and simulates entry/exit based on the scan's signal direction."
    ),
)
async def run_backtest(
    req: BacktestRequest,
    service: OptionsAnalysisService = Depends(get_analysis_service),
):
    result = await service.run_backtest(req)
    return _backtest_to_response(result)


@router.get(
    "/backtest/{scan_id}",
    response_model=list[BacktestResultResponse],
    summary="Get all backtest results for a scan",
)
async def get_backtests_for_scan(
    scan_id: int,
    repo: BacktestRepository = Depends(get_backtest_repo),
):
    results = await repo.get_by_scan_id(scan_id)
    return [_backtest_to_response(r) for r in results]


@router.get(
    "/summary",
    response_model=BacktestSummary,
    summary="Get aggregate backtest statistics",
    description=(
        "Returns win rate, average P&L, and other statistics "
        "for all backtests for a given underlying and timeframe."
    ),
)
async def get_backtest_summary(
    underlying: str = Query(..., description="e.g. NIFTY"),
    timeframe: str = Query(default="5m", description="e.g. 5m"),
    repo: BacktestRepository = Depends(get_backtest_repo),
):
    stats = await repo.get_summary(
        underlying=underlying.upper(),
        timeframe=timeframe,
    )

    return BacktestSummary(
        underlying=underlying.upper(),
        timeframe=timeframe,
        total_trades=stats["total_trades"],
        winning_trades=stats["winning_trades"],
        losing_trades=stats["losing_trades"],
        win_rate=stats["win_rate"],
        avg_pnl_points=stats["avg_pnl_points"],
        avg_pnl_percent=stats["avg_pnl_percent"],
        total_pnl_points=stats["total_pnl_points"],
        max_win=stats["max_win"],
        max_loss=stats["max_loss"],
        avg_holding_bars=stats["avg_holding_bars"],
    )
