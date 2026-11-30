from __future__ import annotations

"""
Options Scanner
==============

Given a live signal (BULLISH / BEARISH) and the current
underlying price, this module:

1. Finds the nearest weekly expiry date.
2. Calculates the ATM strike (rounded to the nearest lot step).
3. Applies the caller's strike_offset to get the final strike.
4. Fetches the live option quote from Breeze.

Strike convention
-----------------
  signal=BULLISH  → buy CALL (CE)
  signal=BEARISH  → buy PUT  (PE)

  strike_offset=0   → ATM
  strike_offset=+1  → one strike OTM
  strike_offset=-1  → one strike ITM

  "OTM" for a CALL means higher strike.
  "OTM" for a PUT  means lower strike.

Supported underlyings
---------------------
  NIFTY      step=50   lot=75
  BANKNIFTY  step=100  lot=15
  SENSEX     step=100  lot=10
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from app.core.exceptions import MarketDataException
from app.core.logging import get_logger
from app.features.market_data.breeze_client import BreezeClient


logger = get_logger(__name__)


# ============================================================
# Configuration table
# ============================================================


@dataclass(frozen=True)
class UnderlyingConfig:
    exchange: str
    breeze_code: str
    strike_step: int
    lot_size: int


UNDERLYING_CONFIG: dict[str, UnderlyingConfig] = {
    "NIFTY": UnderlyingConfig(
        exchange="NFO",
        breeze_code="NIFTY",
        strike_step=50,
        lot_size=75,
    ),
    "BANKNIFTY": UnderlyingConfig(
        exchange="NFO",
        breeze_code="BANKNIFTY",
        strike_step=100,
        lot_size=15,
    ),
    "SENSEX": UnderlyingConfig(
        exchange="BFO",
        breeze_code="SENSEX",
        strike_step=100,
        lot_size=10,
    ),
}


# ============================================================
# Output dataclass
# ============================================================


@dataclass
class ScannedOption:
    underlying: str
    underlying_price: Decimal
    signal_direction: str
    signal_score: int

    option_type: str        # CE / PE
    expiry_date: date
    strike_price: Decimal
    strike_selection_reason: str

    # Live quote fields (may be None if Breeze unavailable)
    ltp: Decimal | None = None
    bid: Decimal | None = None
    ask: Decimal | None = None
    open_interest: int | None = None
    volume: int | None = None
    implied_volatility: Decimal | None = None

    # Indicator snapshot
    ema9: Decimal | None = None
    ema21: Decimal | None = None
    rsi14: Decimal | None = None
    momentum: Decimal | None = None


# ============================================================
# Scanner
# ============================================================


class OptionsScanner:
    """
    Scans for the best option strike based on the live signal.
    """

    def __init__(self, breeze: BreezeClient) -> None:
        self.breeze = breeze

    # ----------------------------------------------------------
    # Public API
    # ----------------------------------------------------------

    def scan(
        self,
        *,
        underlying: str,
        signal_direction: str,
        signal_score: int,
        underlying_price: Decimal,
        expiry_offset_weeks: int = 0,
        strike_offset: int = 0,
        indicator_snapshot: dict[str, Decimal | None] | None = None,
    ) -> ScannedOption:
        """
        Perform a full option scan and return the suggested contract.

        Parameters
        ----------
        underlying:
            Index symbol (NIFTY, BANKNIFTY, SENSEX).
        signal_direction:
            BULLISH → CE, BEARISH → PE, NO_TRADE → raises.
        signal_score:
            Score from the signal engine.
        underlying_price:
            Current index price.
        expiry_offset_weeks:
            0 = current week expiry, 1 = next week, etc.
        strike_offset:
            Offset from ATM. 0 = ATM, +1 = OTM, -1 = ITM.
        indicator_snapshot:
            Optional dict with ema9, ema21, rsi14, momentum.
        """

        underlying = underlying.strip().upper()

        config = UNDERLYING_CONFIG.get(underlying)
        if config is None:
            raise MarketDataException(
                message=f"Unsupported underlying: {underlying}. "
                f"Supported: {sorted(UNDERLYING_CONFIG)}"
            )

        if signal_direction == "NO_TRADE":
            raise MarketDataException(
                message="Signal is NO_TRADE — no option strike suggested."
            )

        # ---------------------------------------------------------
        # Determine option type
        # ---------------------------------------------------------
        option_type = "CE" if signal_direction == "BULLISH" else "PE"

        # ---------------------------------------------------------
        # Find expiry
        # ---------------------------------------------------------
        expiry = self._weekly_expiry(
            today=date.today(),
            offset_weeks=expiry_offset_weeks,
        )

        # ---------------------------------------------------------
        # ATM strike
        # ---------------------------------------------------------
        atm = self._round_to_step(
            price=float(underlying_price),
            step=config.strike_step,
        )

        # ---------------------------------------------------------
        # Apply offset
        # ---------------------------------------------------------
        # For CE: OTM = higher strike, ITM = lower strike
        # For PE: OTM = lower strike, ITM = higher strike
        step = config.strike_step

        if option_type == "CE":
            strike = atm + (strike_offset * step)
        else:
            strike = atm - (strike_offset * step)

        # ---------------------------------------------------------
        # Strike label
        # ---------------------------------------------------------
        reason = self._strike_label(strike_offset, option_type)

        # ---------------------------------------------------------
        # Fetch live quote
        # ---------------------------------------------------------
        quote = self._fetch_quote(
            config=config,
            underlying=underlying,
            expiry=expiry,
            strike=strike,
            option_type=option_type,
        )

        return ScannedOption(
            underlying=underlying,
            underlying_price=underlying_price,
            signal_direction=signal_direction,
            signal_score=signal_score,
            option_type=option_type,
            expiry_date=expiry,
            strike_price=Decimal(str(strike)),
            strike_selection_reason=reason,
            ltp=quote.get("ltp"),
            bid=quote.get("bid"),
            ask=quote.get("ask"),
            open_interest=quote.get("open_interest"),
            volume=quote.get("volume"),
            implied_volatility=quote.get("implied_volatility"),
            ema9=indicator_snapshot.get("ema9") if indicator_snapshot else None,
            ema21=indicator_snapshot.get("ema21") if indicator_snapshot else None,
            rsi14=indicator_snapshot.get("rsi14") if indicator_snapshot else None,
            momentum=indicator_snapshot.get("momentum") if indicator_snapshot else None,
        )

    # ----------------------------------------------------------
    # Weekly expiry calculation
    # ----------------------------------------------------------

    @staticmethod
    def _weekly_expiry(
        today: date,
        offset_weeks: int,
    ) -> date:
        """
        Returns the nearest Thursday expiry >= today, shifted
        by offset_weeks.

        NIFTY: Thursday weekly expiry
        BANKNIFTY: Wednesday weekly expiry (approximated as Thursday here)
        SENSEX: Friday weekly expiry (approximated as Thursday here)

        For now we use Thursday for all to keep things simple.
        The correct expiry can be refined per underlying if needed.
        """

        # Find this week's Thursday
        days_until_thursday = (3 - today.weekday()) % 7
        this_thursday = today + timedelta(days=days_until_thursday)

        # If today is Thursday and market is still open, use this week
        # Otherwise find next Thursday
        if days_until_thursday == 0 and today.weekday() == 3:
            # Today is Thursday — keep it
            pass

        return this_thursday + timedelta(weeks=offset_weeks)

    # ----------------------------------------------------------
    # Strike rounding
    # ----------------------------------------------------------

    @staticmethod
    def _round_to_step(price: float, step: int) -> int:
        return round(price / step) * step

    # ----------------------------------------------------------
    # Strike label
    # ----------------------------------------------------------

    @staticmethod
    def _strike_label(offset: int, option_type: str) -> str:
        if offset == 0:
            return "ATM"

        direction_word = "OTM" if offset > 0 else "ITM"
        abs_offset = abs(offset)

        return f"{direction_word}_{abs_offset}"

    # ----------------------------------------------------------
    # Fetch live option quote from Breeze
    # ----------------------------------------------------------

    def _fetch_quote(
        self,
        *,
        config: UnderlyingConfig,
        underlying: str,
        expiry: date,
        strike: int,
        option_type: str,
    ) -> dict[str, Decimal | int | None]:
        """
        Fetch live option quote from Breeze.

        Returns a dict with ltp, bid, ask, open_interest, volume,
        implied_volatility.

        Returns empty dict values on failure (quote is optional —
        a scan result is still useful even without a live price).
        """

        empty: dict[str, Any] = {
            "ltp": None,
            "bid": None,
            "ask": None,
            "open_interest": None,
            "volume": None,
            "implied_volatility": None,
        }

        try:
            right = "Call" if option_type == "CE" else "Put"
            expiry_str = expiry.strftime("%d-%b-%Y")

            response = self.breeze.get_quote(
                stock_code=config.breeze_code,
                exchange_code=config.exchange,
                product_type="Options",
                expiry_date=expiry_str,
                right=right,
                strike_price=str(strike),
            )

            success = response.get("Success") or []

            if not success or not isinstance(success, list):
                logger.warning(
                    "No quote data returned | %s %s %s %s",
                    underlying,
                    expiry_str,
                    strike,
                    option_type,
                )
                return empty

            row = success[0]

            def _dec(key: str) -> Decimal | None:
                val = row.get(key)
                if val is None:
                    return None
                try:
                    return Decimal(str(val))
                except Exception:
                    return None

            def _int(key: str) -> int | None:
                val = row.get(key)
                if val is None:
                    return None
                try:
                    return int(val)
                except Exception:
                    return None

            return {
                "ltp": _dec("last_rate") or _dec("ltp"),
                "bid": _dec("best_bid_rate"),
                "ask": _dec("best_offer_rate"),
                "open_interest": _int("open_interest"),
                "volume": _int("total_quantity_traded") or _int("volume"),
                "implied_volatility": _dec("implied_volatility") or _dec("iv"),
            }

        except Exception:
            logger.exception(
                "Failed to fetch option quote | %s %s %s %s",
                underlying,
                expiry,
                strike,
                option_type,
            )
            return empty
