from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import DateTime, Float, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.Base import Base


class PaperTrade(Base):
    """A simulated long option trade. Never connected to broker orders."""

    __tablename__ = "paper_trades"
    __table_args__ = (
        Index("ix_paper_trades_status_entry_time", "status", "entry_time"),
        Index("ix_paper_trades_setup_market_condition", "setup", "market_condition"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    symbol: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    side: Mapped[str] = mapped_column(String(2), nullable=False)
    strike: Mapped[float | None] = mapped_column(Float, nullable=True)
    expiry_date: Mapped[str | None] = mapped_column(String(20), nullable=True)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    entry_price: Mapped[float] = mapped_column(Float, nullable=False)
    entry_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    exit_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    exit_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    fees: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    setup: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    strategy: Mapped[str] = mapped_column(String(100), nullable=False, default="Manual", index=True)
    market_condition: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="OPEN", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    @property
    def pnl(self) -> float | None:
        if self.exit_price is None:
            return None
        return round((self.exit_price - self.entry_price) * self.quantity - self.fees, 2)
