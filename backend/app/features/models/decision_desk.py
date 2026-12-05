from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Index, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.Base import Base


class DecisionDeskSnapshot(Base):
    __tablename__ = "decision_desk_snapshots"
    __table_args__ = (
        Index("ix_decision_desk_symbol_timestamp", "symbol", "timestamp"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    symbol: Mapped[str] = mapped_column(String(20), nullable=False)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
