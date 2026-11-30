from __future__ import annotations

from datetime import datetime

from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.models.options_analysis import BacktestResult, OptionScanResult


class OptionScanRepository:
    """CRUD for option scan results."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def create(self, record: OptionScanResult) -> OptionScanResult:
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def get_by_id(self, record_id: int) -> OptionScanResult | None:
        result = await self.session.execute(
            select(OptionScanResult).where(OptionScanResult.id == record_id)
        )
        return result.scalar_one_or_none()

    async def list_recent(
        self,
        *,
        underlying: str | None = None,
        timeframe: str | None = None,
        limit: int = 50,
    ) -> list[OptionScanResult]:
        query = select(OptionScanResult)

        if underlying:
            query = query.where(OptionScanResult.underlying == underlying.upper())

        if timeframe:
            query = query.where(OptionScanResult.timeframe == timeframe)

        query = query.order_by(OptionScanResult.scanned_at.desc()).limit(limit)

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def mark_backtested(self, record_id: int) -> None:
        record = await self.get_by_id(record_id)

        if record is not None:
            record.is_backtested = True
            await self.session.commit()


class BacktestRepository:
    """CRUD for backtest results."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def create(self, record: BacktestResult) -> BacktestResult:
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def get_by_id(self, record_id: int) -> BacktestResult | None:
        result = await self.session.execute(
            select(BacktestResult).where(BacktestResult.id == record_id)
        )
        return result.scalar_one_or_none()

    async def get_by_scan_id(self, scan_result_id: int) -> list[BacktestResult]:
        result = await self.session.execute(
            select(BacktestResult)
            .where(BacktestResult.scan_result_id == scan_result_id)
            .order_by(BacktestResult.created_at.desc())
        )
        return list(result.scalars().all())

    async def list_recent(
        self,
        *,
        underlying: str | None = None,
        timeframe: str | None = None,
        limit: int = 50,
    ) -> list[BacktestResult]:
        query = select(BacktestResult)

        if underlying:
            query = query.where(BacktestResult.underlying == underlying.upper())

        if timeframe:
            query = query.where(BacktestResult.timeframe == timeframe)

        query = query.order_by(BacktestResult.created_at.desc()).limit(limit)

        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_summary(
        self,
        *,
        underlying: str,
        timeframe: str,
    ) -> dict:
        """
        Return aggregate backtest stats for the strategy page.
        """
        result = await self.session.execute(
            select(
                func.count(BacktestResult.id).label("total"),
                func.sum(
                    func.cast(BacktestResult.is_profit, type_=None)
                ).label("wins"),
                func.avg(BacktestResult.pnl_points).label("avg_pnl_points"),
                func.avg(BacktestResult.pnl_percent).label("avg_pnl_percent"),
                func.sum(BacktestResult.pnl_points).label("total_pnl_points"),
                func.max(BacktestResult.pnl_points).label("max_win"),
                func.min(BacktestResult.pnl_points).label("max_loss"),
                func.avg(BacktestResult.total_bars_held).label("avg_bars"),
            ).where(
                BacktestResult.underlying == underlying.upper(),
                BacktestResult.timeframe == timeframe,
            )
        )

        row = result.mappings().one_or_none()

        if row is None or row["total"] == 0:
            return {
                "total_trades": 0,
                "winning_trades": 0,
                "losing_trades": 0,
                "win_rate": 0,
                "avg_pnl_points": 0,
                "avg_pnl_percent": 0,
                "total_pnl_points": 0,
                "max_win": 0,
                "max_loss": 0,
                "avg_holding_bars": 0,
            }

        total = int(row["total"] or 0)
        wins = int(row["wins"] or 0)

        return {
            "total_trades": total,
            "winning_trades": wins,
            "losing_trades": total - wins,
            "win_rate": round((wins / total) * 100, 2) if total else 0,
            "avg_pnl_points": float(row["avg_pnl_points"] or 0),
            "avg_pnl_percent": float(row["avg_pnl_percent"] or 0),
            "total_pnl_points": float(row["total_pnl_points"] or 0),
            "max_win": float(row["max_win"] or 0),
            "max_loss": float(row["max_loss"] or 0),
            "avg_holding_bars": float(row["avg_bars"] or 0),
        }
