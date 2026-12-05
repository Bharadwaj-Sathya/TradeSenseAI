from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Numeric, String, Index
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.Base import Base


class ThetaPoint(Base):
    """Live CE/PE theta snapshot used by the Live Market charts."""

    __tablename__ = "live_theta_points"
    __table_args__ = (Index("ix_live_theta_symbol_timestamp", "symbol", "timestamp"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    symbol: Mapped[str] = mapped_column(String(20), nullable=False)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ce_theta: Mapped[float] = mapped_column(Numeric(14, 6), nullable=False)
    pe_theta: Mapped[float] = mapped_column(Numeric(14, 6), nullable=False)
    ce_vega: Mapped[float | None] = mapped_column(Numeric(14, 6), nullable=True)
    pe_vega: Mapped[float | None] = mapped_column(Numeric(14, 6), nullable=True)
    ce_gamma: Mapped[float | None] = mapped_column(Numeric(18, 10), nullable=True)
    pe_gamma: Mapped[float | None] = mapped_column(Numeric(18, 10), nullable=True)
    underlying_price: Mapped[float] = mapped_column(Numeric(20, 6), nullable=False)
