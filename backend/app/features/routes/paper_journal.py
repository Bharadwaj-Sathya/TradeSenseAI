from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.database import get_db
from app.features.models.paper_trade import PaperTrade


router = APIRouter(prefix="/paper-journal", tags=["Paper Trading Journal"])


class PaperTradeCreate(BaseModel):
    symbol: Literal["NIFTY", "SENSEX"]
    side: Literal["CE", "PE"]
    strike: float | None = Field(default=None, gt=0)
    expiry_date: str | None = Field(default=None, max_length=20)
    quantity: int = Field(gt=0, le=10_000_000)
    entry_price: float = Field(gt=0, le=100_000_000)
    entry_time: datetime | None = None
    fees: float = Field(default=0, ge=0, le=100_000_000)
    setup: str = Field(min_length=1, max_length=100)
    strategy: str = Field(min_length=1, max_length=100)
    market_condition: str = Field(min_length=1, max_length=100)
    reason: str = Field(min_length=1, max_length=4000)
    notes: str | None = Field(default=None, max_length=4000)


class PaperTradeClose(BaseModel):
    exit_price: float = Field(gt=0, le=100_000_000)
    exit_time: datetime | None = None
    additional_fees: float = Field(default=0, ge=0, le=100_000_000)
    notes: str | None = Field(default=None, max_length=4000)


def _as_utc(value: datetime | None) -> datetime:
    value = value or datetime.now(timezone.utc)
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _trade_response(trade: PaperTrade) -> dict:
    return {
        "id": trade.id,
        "symbol": trade.symbol,
        "side": trade.side,
        "strike": trade.strike,
        "expiry_date": trade.expiry_date,
        "quantity": trade.quantity,
        "entry_price": trade.entry_price,
        "entry_time": trade.entry_time,
        "exit_price": trade.exit_price,
        "exit_time": trade.exit_time,
        "fees": trade.fees,
        "pnl": trade.pnl,
        "status": trade.status,
        "setup": trade.setup,
        "strategy": trade.strategy,
        "market_condition": trade.market_condition,
        "reason": trade.reason,
        "notes": trade.notes,
        "created_at": trade.created_at,
        "updated_at": trade.updated_at,
    }


@router.post("/trades", status_code=status.HTTP_201_CREATED)
async def create_paper_trade(payload: PaperTradeCreate, session: AsyncSession = Depends(get_db)):
    trade = PaperTrade(
        **payload.model_dump(exclude={"entry_time"}),
        entry_time=_as_utc(payload.entry_time),
        status="OPEN",
    )
    session.add(trade)
    await session.flush()
    await session.refresh(trade)
    return _trade_response(trade)


@router.get("/trades")
async def list_paper_trades(
    trade_status: Literal["OPEN", "CLOSED"] | None = Query(default=None, alias="status"),
    limit: int = Query(default=500, ge=1, le=2000),
    session: AsyncSession = Depends(get_db),
):
    query = select(PaperTrade)
    if trade_status:
        query = query.where(PaperTrade.status == trade_status)
    query = query.order_by(PaperTrade.entry_time.desc(), PaperTrade.id.desc()).limit(limit)
    result = await session.execute(query)
    return [_trade_response(trade) for trade in result.scalars().all()]


@router.post("/trades/{trade_id}/close")
async def close_paper_trade(
    trade_id: int,
    payload: PaperTradeClose,
    session: AsyncSession = Depends(get_db),
):
    trade = await session.get(PaperTrade, trade_id)
    if trade is None:
        raise HTTPException(status_code=404, detail="Paper trade not found")
    if trade.status != "OPEN":
        raise HTTPException(status_code=409, detail="Paper trade is already closed")
    trade.exit_price = payload.exit_price
    trade.exit_time = _as_utc(payload.exit_time)
    trade.fees += payload.additional_fees
    trade.status = "CLOSED"
    if payload.notes:
        trade.notes = "\n".join(part for part in (trade.notes, payload.notes) if part)
    trade.updated_at = datetime.now(timezone.utc)
    await session.flush()
    await session.refresh(trade)
    return _trade_response(trade)


@router.get("/summary")
async def paper_journal_summary(session: AsyncSession = Depends(get_db)):
    result = await session.execute(select(PaperTrade).order_by(PaperTrade.id.asc()))
    trades = result.scalars().all()
    closed = [trade for trade in trades if trade.status == "CLOSED"]

    def group_summary(attribute: str) -> list[dict]:
        groups: dict[str, list[PaperTrade]] = {}
        for trade in closed:
            groups.setdefault(getattr(trade, attribute) or "Unspecified", []).append(trade)
        summaries = []
        for name, rows in groups.items():
            pnl_values = [trade.pnl or 0.0 for trade in rows]
            wins = sum(value > 0 for value in pnl_values)
            summaries.append({
                "name": name,
                "trades": len(rows),
                "wins": wins,
                "losses": sum(value < 0 for value in pnl_values),
                "win_rate": round(wins / len(rows) * 100, 1) if rows else 0.0,
                "net_pnl": round(sum(pnl_values), 2),
                "average_pnl": round(sum(pnl_values) / len(rows), 2) if rows else 0.0,
            })
        return sorted(summaries, key=lambda row: (row["net_pnl"], row["trades"]), reverse=True)

    pnls = [trade.pnl or 0.0 for trade in closed]
    wins = sum(value > 0 for value in pnls)
    return {
        "total_trades": len(trades),
        "open_trades": sum(trade.status == "OPEN" for trade in trades),
        "closed_trades": len(closed),
        "wins": wins,
        "losses": sum(value < 0 for value in pnls),
        "win_rate": round(wins / len(closed) * 100, 1) if closed else 0.0,
        "net_pnl": round(sum(pnls), 2),
        "by_setup": group_summary("setup"),
        "by_strategy": group_summary("strategy"),
        "by_market_condition": group_summary("market_condition"),
    }
