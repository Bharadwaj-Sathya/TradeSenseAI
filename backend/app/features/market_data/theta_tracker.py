"""
Theta Tracker Service
=====================

Tracks CE (Call) and PE (Put) theta values for indices
and broadcasts them via WebSocket for live visualization.

Theta calculation:
- For ATM options, theta represents time decay per day
- Negative values indicate loss of option value over time
- Higher absolute theta = faster time decay
"""

from __future__ import annotations

import asyncio
import math
from datetime import datetime, date, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo


from app.core.logging import get_logger
from app.features.market_data.breeze_client import BreezeClient
from app.features.market_data.options_scanner import UNDERLYING_CONFIG
from app.features.models.theta_point import ThetaPoint


logger = get_logger(__name__)


class ThetaTracker:
    """
    Tracks ATM CE and PE theta for indices and broadcasts updates.
    """

    def __init__(
        self,
        breeze: BreezeClient,
        broadcast_callback: Any = None,
        session_factory: Any = None,
        index_feed: Any = None,
    ) -> None:
        self.breeze = breeze
        self.broadcast_callback = broadcast_callback
        self.session_factory = session_factory
        self.index_feed = index_feed
        self._running = False
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        """Start the theta tracking loop."""
        if self._running:
            logger.warning("Theta tracker already running")
            return

        self._running = True
        self._task = asyncio.create_task(self._track_loop())
        logger.info("Theta tracker started")

    def stop(self) -> None:
        """Stop the theta tracking loop."""
        if not self._running:
            return

        self._running = False
        if self._task:
            self._task.cancel()
        logger.info("Theta tracker stopped")

    async def _track_loop(self) -> None:
        """Main tracking loop - fetches theta every 10 seconds."""
        # Track immediately on start
        try:
            await self._track_symbol("NIFTY")
            await self._track_symbol("SENSEX")
        except Exception:
            logger.exception("Error in initial theta tracking")

        while self._running:
            try:
                # Wait before next update
                await asyncio.sleep(10)

                # Track NIFTY
                await self._track_symbol("NIFTY")

                # Track SENSEX
                await self._track_symbol("SENSEX")

            except asyncio.CancelledError:
                logger.info("Theta tracker loop cancelled")
                break
            except Exception:
                logger.exception("Error in theta tracking loop")
                await asyncio.sleep(5)

    async def _track_symbol(self, symbol: str) -> None:
        """
        Track CE and PE theta for a specific symbol.

        Args:
            symbol: Index symbol (NIFTY, SENSEX, etc.)
        """
        try:
            config = UNDERLYING_CONFIG.get(symbol)
            if not config:
                logger.warning(f"Unknown symbol for theta tracking: {symbol}")
                return

            # Use the live spot price supplied by the Breeze index feed.
            spot_price = await self._get_spot_price(symbol)
            if not spot_price:
                logger.warning(f"Could not get spot price for {symbol}")
                return

            # Calculate ATM strike
            atm_strike = round(spot_price / config.strike_step) * config.strike_step

            # Get weekly expiry
            expiry = self._get_weekly_expiry(symbol)

            # Fetch all three Greeks from each live ATM option quote.
            ce_greeks = await self._fetch_greeks(
                config=config,
                symbol=symbol,
                strike=atm_strike,
                expiry=expiry,
                option_type="CE",
                underlying_price=spot_price,
            )

            pe_greeks = await self._fetch_greeks(
                config=config,
                symbol=symbol,
                strike=atm_strike,
                expiry=expiry,
                option_type="PE",
                underlying_price=spot_price,
            )

            # Broadcast if we have valid theta values
            if ce_greeks is not None and pe_greeks is not None:
                await self._broadcast_theta(
                    symbol=symbol,
                    ce_greeks=ce_greeks,
                    pe_greeks=pe_greeks,
                    underlying_price=spot_price,
                )

        except Exception:
            logger.exception(f"Error tracking theta for {symbol}")

    async def _get_spot_price(self, symbol: str) -> float | None:
        """
        Get current spot price for the symbol.

        Return the latest value from the live Breeze index feed.
        """
        if self.index_feed is None:
            return None
        price_data = self.index_feed.get_price(symbol)
        if not price_data:
            return None
        price = price_data.get("price")
        return float(price) if price is not None else None

    async def _fetch_greeks(
        self,
        config: Any,
        symbol: str,
        strike: int,
        expiry: date,
        option_type: str,
        underlying_price: float,
    ) -> dict[str, float] | None:
        """
        Fetch an option quote and derive Theta, Vega, and Gamma.

        Returns:
            Theta per calendar day, Vega per 1% volatility, and Gamma per point.
        """
        try:
            right = "Call" if option_type == "CE" else "Put"
            expiry_str = expiry.strftime("%d-%b-%Y")

            response = await asyncio.to_thread(
                self.breeze.get_quote,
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
                    f"No quote data for {symbol} {strike} {option_type}"
                )
                return None

            row = success[0]

            premium = row.get("last_rate") or row.get("ltp")
            if premium is None:
                logger.warning("Breeze quote has no premium for %s %s %s", symbol, strike, option_type)
                return None
            greeks = self._greeks_from_market_price(
                spot=underlying_price,
                strike=float(strike),
                premium=float(premium),
                expiry=expiry,
                is_call=option_type == "CE",
            )
            if greeks is None:
                logger.warning("Could not derive option Greeks for %s %s %s", symbol, strike, option_type)
            return greeks

        except Exception:
            logger.exception(
                f"Error fetching theta for {symbol} {strike} {option_type}"
            )
            return None

    @staticmethod
    def _greeks_from_market_price(
        *, spot: float, strike: float, premium: float, expiry: date, is_call: bool
    ) -> dict[str, float] | None:
        """Estimate Greeks with Black-Scholes and IV implied by the live premium."""
        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        expiry_at_close = datetime.combine(
            expiry, time(15, 30), tzinfo=ZoneInfo("Asia/Kolkata")
        )
        years = (expiry_at_close - now).total_seconds() / (365.0 * 24 * 60 * 60)
        if spot <= 0 or strike <= 0 or premium <= 0 or years <= 0:
            return None

        rate = 0.06
        sqrt_years = math.sqrt(years)

        def price(volatility: float) -> float:
            d1 = (math.log(spot / strike) + (rate + volatility * volatility / 2) * years) / (volatility * sqrt_years)
            d2 = d1 - volatility * sqrt_years
            cdf_d1 = 0.5 * (1 + math.erf(d1 / math.sqrt(2)))
            cdf_d2 = 0.5 * (1 + math.erf(d2 / math.sqrt(2)))
            if is_call:
                return spot * cdf_d1 - strike * math.exp(-rate * years) * cdf_d2
            return strike * math.exp(-rate * years) * (1 - cdf_d2) - spot * (1 - cdf_d1)

        intrinsic_value = max(spot - strike, 0.0) if is_call else max(strike - spot, 0.0)
        if premium < intrinsic_value - 0.01 or premium > price(high):
            return None

        low, high = 0.01, 5.0
        for _ in range(60):
            volatility = (low + high) / 2
            if price(volatility) > premium:
                high = volatility
            else:
                low = volatility

        volatility = (low + high) / 2
        d1 = (math.log(spot / strike) + (rate + volatility * volatility / 2) * years) / (volatility * sqrt_years)
        d2 = d1 - volatility * sqrt_years
        density = math.exp(-d1 * d1 / 2) / math.sqrt(2 * math.pi)
        decay = -(spot * density * volatility) / (2 * sqrt_years)
        if is_call:
            annual_theta = decay - rate * strike * math.exp(-rate * years) * 0.5 * (
                1 + math.erf(d2 / math.sqrt(2))
            )
        else:
            annual_theta = decay + rate * strike * math.exp(-rate * years) * 0.5 * (
                1 + math.erf(-d2 / math.sqrt(2))
            )
        vega_per_one_percent = spot * density * sqrt_years / 100.0
        gamma = density / (spot * volatility * sqrt_years)
        return {
            "theta": annual_theta / 365.0,
            "vega": vega_per_one_percent,
            "gamma": gamma,
        }

    def _get_weekly_expiry(self, symbol: str) -> date:
        """
        Get the nearest weekly expiry for the tracked index.

        NIFTY and SENSEX weekly contracts expire Tuesday. If expiry
        session has passed, roll forward to the following Tuesday.

        Returns:
            Next Thursday's date
        """
        if symbol not in {"NIFTY", "SENSEX"}:
            raise ValueError(f"Unsupported theta expiry symbol: {symbol}")

        now = datetime.now(ZoneInfo("Asia/Kolkata"))
        today = now.date()
        days_until_tuesday = (1 - today.weekday()) % 7

        if days_until_tuesday == 0 and today.weekday() == 1:
            # Once the expiry session has ended, use next week's contract.
            if now.time() < time(15, 30):
                return today
            return today + timedelta(days=7)

        return today + timedelta(days=days_until_tuesday)

    async def _broadcast_theta(
        self,
        symbol: str,
        ce_greeks: dict[str, float],
        pe_greeks: dict[str, float],
        underlying_price: float,
    ) -> None:
        """
        Broadcast theta data via WebSocket.

        Args:
            symbol: Index symbol
            ce_greeks: Call option Greeks
            pe_greeks: Put option Greeks
            underlying_price: Current spot price
        """
        if not self.broadcast_callback:
            logger.warning("No broadcast callback configured")
            return

        timestamp = datetime.now(ZoneInfo("Asia/Kolkata"))
        message = {
            "type": "theta_update",
            "symbol": symbol,
            "timestamp": timestamp.isoformat(),
            "ce_theta": ce_greeks["theta"],
            "pe_theta": pe_greeks["theta"],
            "ce_vega": ce_greeks["vega"],
            "pe_vega": pe_greeks["vega"],
            "ce_gamma": ce_greeks["gamma"],
            "pe_gamma": pe_greeks["gamma"],
            "underlying_price": underlying_price,
        }

        if self.session_factory is not None:
            try:
                async with self.session_factory() as session:
                    session.add(
                        ThetaPoint(
                            symbol=symbol,
                            timestamp=timestamp,
                            ce_theta=ce_greeks["theta"],
                            pe_theta=pe_greeks["theta"],
                            ce_vega=ce_greeks["vega"],
                            pe_vega=pe_greeks["vega"],
                            ce_gamma=ce_greeks["gamma"],
                            pe_gamma=pe_greeks["gamma"],
                            underlying_price=underlying_price,
                        )
                    )
                    await session.commit()
            except Exception:
                # Storage issues must not interrupt the live WebSocket feed.
                logger.exception("Could not store theta snapshot | %s", symbol)

        try:
            await self.broadcast_callback(message)
            logger.info(
                "Broadcast Greeks | %s | CE theta %.4f vega %.4f gamma %.8f "
                "| PE theta %.4f vega %.4f gamma %.8f | Spot %.2f",
                symbol,
                ce_greeks["theta"], ce_greeks["vega"], ce_greeks["gamma"],
                pe_greeks["theta"], pe_greeks["vega"], pe_greeks["gamma"],
                underlying_price,
            )
        except Exception:
            logger.exception(f"Error broadcasting theta for {symbol}")
