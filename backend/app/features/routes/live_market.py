from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import get_db
from app.features.models.theta_point import ThetaPoint
from app.features.models.decision_desk import DecisionDeskSnapshot


router = APIRouter(prefix="/live-market", tags=["Live Market"])
MARKET_TZ = ZoneInfo("Asia/Kolkata")


@router.get("/theta/today")
async def get_today_theta(session: AsyncSession = Depends(get_db)):
    now = datetime.now(MARKET_TZ)
    start = datetime.combine(now.date(), time.min, tzinfo=MARKET_TZ)
    end = start + timedelta(days=1)
    result = await session.execute(
        select(ThetaPoint)
        .where(ThetaPoint.timestamp >= start, ThetaPoint.timestamp < end)
        .order_by(ThetaPoint.timestamp.asc())
    )
    return [
        {
            "symbol": point.symbol,
            "timestamp": point.timestamp.isoformat(),
            "ce_theta": float(point.ce_theta),
            "pe_theta": float(point.pe_theta),
            "ce_vega": float(point.ce_vega) if point.ce_vega is not None else None,
            "pe_vega": float(point.pe_vega) if point.pe_vega is not None else None,
            "ce_gamma": float(point.ce_gamma) if point.ce_gamma is not None else None,
            "pe_gamma": float(point.pe_gamma) if point.pe_gamma is not None else None,
            "underlying_price": float(point.underlying_price),
        }
        for point in result.scalars().all()
    ]


@router.get("/decision-desk/{symbol}/today")
async def get_today_decision_desk(
    symbol: str,
    session: AsyncSession = Depends(get_db),
):
    normalized_symbol = symbol.strip().upper()
    if normalized_symbol not in {"NIFTY", "SENSEX"}:
        return []
    now = datetime.now(MARKET_TZ)
    start = datetime.combine(now.date(), time.min, tzinfo=MARKET_TZ)
    end = start + timedelta(days=1)
    result = await session.execute(
        select(DecisionDeskSnapshot.payload)
        .where(
            DecisionDeskSnapshot.symbol == normalized_symbol,
            DecisionDeskSnapshot.timestamp >= start,
            DecisionDeskSnapshot.timestamp < end,
        )
        .order_by(DecisionDeskSnapshot.timestamp.asc())
    )
    return list(result.scalars().all())
