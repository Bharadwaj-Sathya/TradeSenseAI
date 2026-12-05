from __future__ import annotations

import asyncio
import json
import math
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.core.logging import get_logger
from app.features.market_data.breeze_client import BreezeClient
from app.features.market_data.breeze_instrument_master import BreezeInstrumentMaster
from app.features.models.candle import Candle
from app.features.models.decision_desk import DecisionDeskSnapshot


logger = get_logger(__name__)
RULES_PATH = Path(__file__).with_name("decision_desk_rules.json")
RULES = json.loads(RULES_PATH.read_text(encoding="utf-8"))
MARKET_TZ = ZoneInfo(RULES["market_timezone"])


def _number(value: Any) -> float | None:
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def _first_number(row: dict[str, Any], *keys: str) -> float | None:
    for key in keys:
        value = _number(row.get(key))
        if value is not None:
            return value
    return None


def _parse_breeze_time(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        parsed = None
        for fmt in ("%d-%b-%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%c"):
            try:
                parsed = datetime.strptime(str(value), fmt)
                break
            except ValueError:
                continue
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=MARKET_TZ)
    return parsed.astimezone(MARKET_TZ)


def black76_greeks(
    *,
    future: float,
    strike: float,
    premium: float,
    years_to_expiry: float,
    rate: float,
    is_call: bool,
) -> dict[str, float] | None:
    """Solve Black-76 implied volatility from a premium, then calculate Greeks."""
    if min(future, strike, premium, years_to_expiry) <= 0:
        return None
    discount = math.exp(-rate * years_to_expiry)
    intrinsic = discount * (max(future - strike, 0.0) if is_call else max(strike - future, 0.0))
    if premium < intrinsic - 0.01:
        return None

    sqrt_t = math.sqrt(years_to_expiry)

    def cdf(x: float) -> float:
        return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))

    def option_price(vol: float) -> float:
        d1 = (math.log(future / strike) + 0.5 * vol * vol * years_to_expiry) / (vol * sqrt_t)
        d2 = d1 - vol * sqrt_t
        if is_call:
            return discount * (future * cdf(d1) - strike * cdf(d2))
        return discount * (strike * cdf(-d2) - future * cdf(-d1))

    low, high = 0.0001, 5.0
    if premium > option_price(high) + 0.01:
        return None
    for _ in range(64):
        mid_vol = (low + high) / 2
        if option_price(mid_vol) > premium:
            high = mid_vol
        else:
            low = mid_vol
    volatility = (low + high) / 2
    d1 = (math.log(future / strike) + 0.5 * volatility * volatility * years_to_expiry) / (volatility * sqrt_t)
    d2 = d1 - volatility * sqrt_t
    density = math.exp(-0.5 * d1 * d1) / math.sqrt(2.0 * math.pi)
    delta = discount * (cdf(d1) if is_call else cdf(d1) - 1.0)
    gamma = discount * density / (future * volatility * sqrt_t)
    vega_per_vol_point = discount * future * density * sqrt_t / 100.0
    option_value = option_price(volatility)
    theta_per_calendar_day = (
        rate * option_value - discount * future * density * volatility / (2.0 * sqrt_t)
    ) / 365.0
    return {
        "iv": volatility * 100.0,
        "delta": delta,
        "gamma": gamma,
        "theta": theta_per_calendar_day,
        "vega": vega_per_vol_point,
    }


class DecisionDeskService:
    """Build and broadcast live scalping decision snapshots for NIFTY/SENSEX."""

    def __init__(self, *, breeze: BreezeClient, index_feed: Any, session_factory: Any, broadcast: Any) -> None:
        self.breeze = breeze
        self.index_feed = index_feed
        self.session_factory = session_factory
        self.broadcast = broadcast
        self.instrument_master = BreezeInstrumentMaster(breeze)
        self._task: asyncio.Task | None = None
        self._running = False

    def start(self) -> None:
        if not self._running:
            self._running = True
            self._task = asyncio.create_task(self._run(), name="decision-desk")
            logger.info("Decision Desk snapshot service started")

    async def stop(self) -> None:
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run(self) -> None:
        while self._running:
            started = datetime.now(MARKET_TZ)
            for symbol in RULES["indices"]:
                try:
                    snapshot = await self.build_snapshot(symbol)
                    await self._persist(snapshot)
                    await self.broadcast(snapshot)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Decision Desk snapshot failed | symbol=%s", symbol)
            elapsed = (datetime.now(MARKET_TZ) - started).total_seconds()
            await asyncio.sleep(max(1.0, RULES["snapshot_interval_seconds"] - elapsed))

    async def build_snapshot(self, symbol: str) -> dict[str, Any]:
        symbol = symbol.upper()
        config = RULES["indices"].get(symbol)
        if not config:
            raise ValueError(f"Unsupported Decision Desk symbol: {symbol}")
        now = datetime.now(MARKET_TZ)
        spot_data = self.index_feed.get_price(symbol) or {}
        spot = _number(spot_data.get("price"))
        spot_time = _parse_breeze_time(spot_data.get("timestamp"))
        spot_age = (now - spot_time).total_seconds() if spot_time else None
        session_open = self._market_is_open(now)
        market_open = session_open and spot_data.get("status") == "LIVE"
        stale = (
            spot is None
            or spot_age is None
            or spot_age < -5
            or spot_age > RULES["stale_data_seconds"]
            or spot_data.get("status") != "LIVE"
        )
        snapshot: dict[str, Any] = {
            "type": "decision_desk_snapshot",
            "symbol": symbol,
            "display_name": config["display_name"],
            "timestamp": now.isoformat(),
            "connection": "connected",
            "market_status": "OPEN" if session_open else "CLOSED",
            "spot": spot,
            "spot_timestamp": spot_time.isoformat() if spot_time else None,
            "spot_age_seconds": spot_age,
            "expiry_date": None,
            "time_to_expiry_minutes": None,
            "futures": None,
            "india_vix": None,
            "vix_is_proxy": symbol == "SENSEX",
            "expected_move": None,
            "atm_strike": None,
            "atm_straddle": None,
            "options": [],
            "greeks": {"theta": None, "gamma": None, "vega": None, "theta_burn_percent": None},
            "structure": {"state": "unavailable", "direction": None, "opening_range": None, "fvg": None},
            "factors": [],
            "decision": "No signal",
            "why": [],
            "what_to_do": "Wait for fresh market data before considering a trade.",
            "what_would_change": "A fresh spot, futures, VIX and option-chain snapshot during market hours.",
            "data_quality": {"stale": stale, "missing": [], "errors": []},
            "thresholds": {
                "vix_falling_points": RULES["vix_falling_points"],
                "theta_burn_high_risk_percent": RULES["theta_burn_high_risk_percent"],
                "max_spread_percent": RULES["max_spread_percent"],
                "minimum_option_volume": RULES["minimum_option_volume"],
                "stale_data_seconds": RULES["stale_data_seconds"],
            },
        }

        if not session_open:
            snapshot["data_quality"]["missing"].append("market is closed or spot feed is not live")
            snapshot["factors"] = self._factor_list(snapshot)
            return snapshot
        if stale:
            snapshot["data_quality"]["missing"].append("spot feed is stale")
            snapshot["factors"] = self._factor_list(snapshot)
            return snapshot

        aliases = tuple(config["instrument_aliases"])
        option_series = self.instrument_master.nearest_option_series(
            symbol, config["exchange"], now.date(), aliases
        )
        future_contract = self.instrument_master.nearest_future(
            symbol, config["exchange"], now.date(), aliases
        )
        if option_series is None:
            snapshot["data_quality"]["missing"].append("option expiry/strikes missing from Breeze instrument master")
        if future_contract is None:
            snapshot["data_quality"]["missing"].append("futures contract missing from Breeze instrument master")
        if option_series is None or future_contract is None:
            snapshot["data_quality"]["stale"] = True
            snapshot["factors"] = self._factor_list(snapshot)
            return snapshot

        expiry, strikes, option_stock_code = option_series
        snapshot["expiry_date"] = expiry.isoformat()
        snapshot["time_to_expiry_minutes"] = max(
            0.0,
            (datetime.combine(expiry, time(15, 30), MARKET_TZ) - now).total_seconds() / 60.0,
        )

        future_task = asyncio.to_thread(
            self.breeze.get_quote,
            stock_code=future_contract.stock_code,
            exchange_code=config["exchange"],
            product_type="Futures",
            expiry_date=future_contract.expiry.strftime("%d-%b-%Y"),
            right="Others",
            strike_price="0",
        )
        call_task = asyncio.to_thread(
            self.breeze.get_option_chain_quotes,
            stock_code=option_stock_code,
            exchange_code=config["exchange"],
            expiry_date=expiry.strftime("%Y-%m-%dT06:00:00.000Z"),
            right="call",
        )
        put_task = asyncio.to_thread(
            self.breeze.get_option_chain_quotes,
            stock_code=option_stock_code,
            exchange_code=config["exchange"],
            expiry_date=expiry.strftime("%Y-%m-%dT06:00:00.000Z"),
            right="put",
        )
        vix_task = asyncio.to_thread(
            self.breeze.get_quote,
            stock_code=config["vix_symbol"],
            exchange_code="NSE",
            product_type="cash",
        )
        results = await asyncio.gather(future_task, call_task, put_task, vix_task, return_exceptions=True)
        future_response, call_response, put_response, vix_response = results
        for label, result in zip(("futures", "call chain", "put chain", "India VIX"), results):
            if isinstance(result, Exception):
                snapshot["data_quality"]["errors"].append(f"{label}: {str(result)}")

        futures = self._success_rows(future_response)
        futures_row = futures[0] if futures else {}
        future_price = _first_number(futures_row, "ltp", "last_rate", "last")
        future_timestamp = _parse_breeze_time(futures_row.get("ltt"))
        vix_rows = self._success_rows(vix_response)
        vix_row = vix_rows[0] if vix_rows else {}
        vix = _first_number(vix_row, "ltp", "last_rate", "last")
        vix_previous_close = _first_number(vix_row, "previous_close", "close")
        vix_timestamp = _parse_breeze_time(vix_row.get("ltt"))
        vix_age = (now - vix_timestamp).total_seconds() if vix_timestamp else None
        if future_price is None:
            snapshot["data_quality"]["missing"].append("futures price")
        if vix is None or vix_timestamp is None or vix_age is None or vix_age > RULES["stale_data_seconds"]:
            snapshot["data_quality"]["missing"].append("fresh India VIX quote")
        if vix_previous_close is None:
            snapshot["data_quality"]["missing"].append("India VIX previous close for day change")
        if future_timestamp is None or (now - future_timestamp).total_seconds() > RULES["stale_data_seconds"]:
            snapshot["data_quality"]["missing"].append("fresh futures quote")
        snapshot["futures"] = {
            "price": future_price,
            "timestamp": future_timestamp.isoformat() if future_timestamp else None,
        }
        atm_reference = future_price if future_price is not None else spot
        nearest_index = min(range(len(strikes)), key=lambda idx: abs(strikes[idx] - atm_reference))
        selected_strikes = strikes[max(0, nearest_index - 2): nearest_index + 3]
        atm = strikes[nearest_index]
        step_candidates = [b - a for a, b in zip(strikes, strikes[1:]) if b > a]
        strike_step = min(step_candidates) if step_candidates else None
        snapshot["atm_strike"] = atm
        snapshot["instrument"] = {
            "expiry_source": "Breeze instrument master",
            "strike_step": strike_step,
            "option_stock_code": option_stock_code,
        }
        vix_change = vix - vix_previous_close if vix is not None and vix_previous_close is not None else None
        snapshot["india_vix"] = {
            "value": vix,
            "previous_close": vix_previous_close,
            "change_points": vix_change,
            "falling": vix_change is not None and vix_change < -RULES["vix_falling_points"],
            "timestamp": vix_timestamp.isoformat() if vix_timestamp else None,
            "is_proxy": symbol == "SENSEX",
        }
        if spot is not None and vix is not None:
            snapshot["expected_move"] = spot * vix / 100.0 / math.sqrt(252.0)

        call_rows = self._success_rows(call_response)
        put_rows = self._success_rows(put_response)
        by_contract: dict[tuple[float, str], dict[str, Any]] = {}
        for right, rows in (("CE", call_rows), ("PE", put_rows)):
            for row in rows:
                row_strike = _first_number(row, "strike_price")
                if row_strike is not None and row_strike in selected_strikes:
                    by_contract[(row_strike, right)] = row

        expiry_close = datetime.combine(expiry, time(15, 30), MARKET_TZ)
        years = (expiry_close - now).total_seconds() / (365.0 * 24 * 60 * 60)
        option_points: list[dict[str, Any]] = []
        for strike in selected_strikes:
            for right in ("CE", "PE"):
                row = by_contract.get((strike, right))
                if not row:
                    snapshot["data_quality"]["missing"].append(f"{right} quote at {strike}")
                    continue
                bid = _first_number(row, "best_bid_price", "best_bid_rate", "bPrice")
                ask = _first_number(row, "best_offer_price", "best_offer_rate", "sPrice")
                ltp = _first_number(row, "ltp", "last_rate", "last")
                mid = (bid + ask) / 2.0 if bid is not None and ask is not None and bid > 0 and ask >= bid else None
                spread_percent = ((ask - bid) / mid * 100.0) if mid and ask is not None and bid is not None else None
                volume = _first_number(row, "total_quantity_traded", "volume", "ttq")
                quote_time = _parse_breeze_time(row.get("ltt"))
                age = (now - quote_time).total_seconds() if quote_time else None
                fresh = age is not None and -5 <= age <= RULES["stale_data_seconds"]
                if strike == atm and not fresh:
                    snapshot["data_quality"]["missing"].append(f"fresh {right} ATM quote")
                if strike == atm and mid is None:
                    snapshot["data_quality"]["missing"].append(f"ATM {right} bid/ask midpoint")
                greeks = black76_greeks(
                    future=future_price or 0,
                    strike=strike,
                    premium=mid or 0,
                    years_to_expiry=years,
                    rate=RULES["risk_free_rate"],
                    is_call=right == "CE",
                )
                if strike == atm and greeks is None:
                    snapshot["data_quality"]["missing"].append(f"ATM {right} implied volatility/Greeks")
                option_points.append({
                    "strike": strike,
                    "right": right,
                    "ltp": ltp,
                    "bid": bid,
                    "ask": ask,
                    "mid": mid,
                    "spread_percent": spread_percent,
                    "open_interest": _first_number(row, "open_interest", "OI"),
                    "volume": volume,
                    "quote_timestamp": quote_time.isoformat() if quote_time else None,
                    "fresh": fresh,
                    "liquidity_risks": [
                        *(["wide spread"] if spread_percent is not None and spread_percent > RULES["max_spread_percent"] else []),
                        *(["low volume"] if volume is not None and volume < RULES["minimum_option_volume"] else []),
                        *(["spread unavailable"] if spread_percent is None else []),
                        *(["volume unavailable"] if volume is None else []),
                        *(["stale quote"] if not fresh else []),
                    ],
                    "iv": greeks["iv"] if greeks else None,
                    "greeks": greeks,
                })
        snapshot["options"] = option_points

        atm_ce = next((o for o in option_points if o["strike"] == atm and o["right"] == "CE"), None)
        atm_pe = next((o for o in option_points if o["strike"] == atm and o["right"] == "PE"), None)
        if atm_ce and atm_pe:
            ce_greeks = atm_ce["greeks"]
            pe_greeks = atm_pe["greeks"]
            snapshot["atm_straddle"] = (
                atm_ce["mid"] + atm_pe["mid"]
                if atm_ce["mid"] is not None and atm_pe["mid"] is not None
                else None
            )
            snapshot["greeks"] = {
                "theta": {
                    "ce": ce_greeks["theta"] if ce_greeks else None,
                    "pe": pe_greeks["theta"] if pe_greeks else None,
                },
                "gamma": {
                    "ce": ce_greeks["gamma"] if ce_greeks else None,
                    "pe": pe_greeks["gamma"] if pe_greeks else None,
                    "combined": (ce_greeks["gamma"] + pe_greeks["gamma"]) if ce_greeks and pe_greeks else None,
                },
                "vega": {
                    "ce": ce_greeks["vega"] if ce_greeks else None,
                    "pe": pe_greeks["vega"] if pe_greeks else None,
                },
                "theta_burn_percent": max(
                    (abs(ce_greeks["theta"]) / atm_ce["mid"] * 100) if ce_greeks and atm_ce["mid"] else 0,
                    (abs(pe_greeks["theta"]) / atm_pe["mid"] * 100) if pe_greeks and atm_pe["mid"] else 0,
                ) or None,
            }
        if not snapshot["greeks"].get("theta_burn_percent"):
            snapshot["data_quality"]["missing"].append("ATM theta burn calculation")

        candles = await self._load_today_candles(symbol, now)
        snapshot["structure"] = self._price_structure(candles, now)
        if snapshot["structure"].get("state") == "unavailable":
            snapshot["data_quality"]["missing"].append("closed 5-minute candles for the opening range")
        snapshot["data_quality"]["stale"] = bool(snapshot["data_quality"]["missing"])
        snapshot["factors"] = self._factor_list(snapshot)
        self._decide(snapshot, expiry, now)
        return snapshot

    @staticmethod
    def _success_rows(response: Any) -> list[dict[str, Any]]:
        if not isinstance(response, dict):
            return []
        rows = response.get("Success") or []
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def _market_is_open(self, now: datetime) -> bool:
        if now.weekday() >= 5:
            return False
        open_at = time.fromisoformat(RULES["market_open"])
        close_at = time.fromisoformat(RULES["market_close"])
        return open_at <= now.time().replace(tzinfo=None) <= close_at

    async def _load_today_candles(self, symbol: str, now: datetime) -> list[dict[str, Any]]:
        start = datetime.combine(now.date(), time.fromisoformat(RULES["market_open"]), MARKET_TZ)
        async with self.session_factory() as session:
            result = await session.execute(
                select(Candle)
                .where(
                    Candle.symbol == symbol,
                    Candle.timeframe == "1m",
                    Candle.timestamp >= start,
                    Candle.timestamp < now,
                )
                .order_by(Candle.timestamp.asc())
            )
            rows = result.scalars().all()
        one_minute = [
            {
                "timestamp": row.timestamp.astimezone(MARKET_TZ) if row.timestamp.tzinfo else row.timestamp.replace(tzinfo=MARKET_TZ),
                "open": float(row.open), "high": float(row.high), "low": float(row.low),
                "close": float(row.close), "volume": row.volume,
            }
            for row in rows
        ]
        return self._closed_five_minute_candles(one_minute, now)

    @staticmethod
    def _closed_five_minute_candles(rows: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
        buckets: dict[datetime, list[dict[str, Any]]] = {}
        for row in rows:
            ts = row["timestamp"]
            minute = (ts.minute // 5) * 5
            bucket = ts.replace(minute=minute, second=0, microsecond=0)
            if bucket + timedelta(minutes=5) > now:
                continue
            buckets.setdefault(bucket, []).append(row)
        candles = []
        for bucket, points in sorted(buckets.items()):
            points.sort(key=lambda point: point["timestamp"])
            candles.append({
                "timestamp": bucket,
                "open": points[0]["open"],
                "high": max(point["high"] for point in points),
                "low": min(point["low"] for point in points),
                "close": points[-1]["close"],
                "volume": sum(point["volume"] or 0 for point in points),
            })
        return candles

    def _price_structure(self, candles: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
        open_time = time.fromisoformat(RULES["market_open"])
        open_at = datetime.combine(now.date(), open_time, MARKET_TZ)
        opening_end = open_at + timedelta(minutes=RULES["opening_range_minutes"])
        opening_bars = [bar for bar in candles if open_at <= bar["timestamp"] < opening_end]
        required_opening_bars = RULES["opening_range_minutes"] // RULES["structure_timeframe_minutes"]
        if len(opening_bars) < required_opening_bars:
            return {"state": "unavailable", "direction": None, "opening_range": None, "fvg": self._fvg(candles)}

        range_high = max(bar["high"] for bar in opening_bars)
        range_low = min(bar["low"] for bar in opening_bars)
        after_range = [bar for bar in candles if bar["timestamp"] >= opening_bars[-1]["timestamp"] + timedelta(minutes=5)]
        breakout_index = next(
            (i for i, bar in enumerate(after_range) if bar["close"] > range_high or bar["close"] < range_low),
            None,
        )
        state, direction = "inside_range", None
        if breakout_index is not None:
            breakout_bar = after_range[breakout_index]
            direction = "up" if breakout_bar["close"] > range_high else "down"
            level = range_high if direction == "up" else range_low
            following = after_range[breakout_index + 1:breakout_index + 1 + RULES["false_breakout_candles"]]
            false_breakout = any(range_low <= bar["close"] <= range_high for bar in following)
            retest = any(
                bar["low"] <= level <= bar["high"] and bar["close"] > level
                if direction == "up"
                else bar["low"] <= level <= bar["high"] and bar["close"] < level
                for bar in following
            )
            if false_breakout:
                state = "false_breakout"
            elif retest:
                state = "confirmed_breakout"
            else:
                state = "breakout_waiting_retest"
        return {
            "state": state,
            "direction": direction,
            "opening_range": {"high": range_high, "low": range_low},
            "fvg": self._fvg(candles),
            "closed_candle_count": len(candles),
        }

    @staticmethod
    def _fvg(candles: list[dict[str, Any]]) -> dict[str, Any] | None:
        for idx in range(len(candles) - 1, 1, -1):
            first, third = candles[idx - 2], candles[idx]
            if first["high"] < third["low"]:
                return {"direction": "up", "low": first["high"], "high": third["low"]}
            if first["low"] > third["high"]:
                return {"direction": "down", "low": third["high"], "high": first["low"]}
        return None

    def _factor_list(self, snapshot: dict[str, Any]) -> list[dict[str, str]]:
        vix = snapshot.get("india_vix") or {}
        greeks = snapshot.get("greeks") or {}
        structure = snapshot.get("structure") or {}
        theta_burn = greeks.get("theta_burn_percent")
        vix_falling = vix.get("falling")
        state = structure.get("state")
        theta_limit = RULES["theta_burn_high_risk_percent"]
        return [
            {
                "name": "VIX",
                "effect": "Neutral" if vix_falling is None else ("Hurts" if vix_falling else "Helps"),
                "reading": "India VIX is missing or stale." if vix_falling is None else (
                    "Volatility is falling; breakouts have less volatility support."
                    if vix_falling else "Volatility is not falling, so a confirmed move has support."
                ),
            },
            {
                "name": "Theta",
                "effect": "Neutral" if theta_burn is None else ("Hurts" if theta_burn > theta_limit else "Neutral"),
                "reading": "Waiting for ATM option premiums and Greeks." if theta_burn is None else f"ATM premium loses about {theta_burn:.1f}% to one calendar day of theta.",
            },
            {
                "name": "Gamma",
                "effect": "Neutral" if (greeks.get("gamma") or {}).get("combined") is None else (
                    "Helps" if state == "confirmed_breakout" else "Neutral"
                ),
                "reading": "Gamma estimates how quickly delta changes as the index moves.",
            },
            {
                "name": "Structure",
                "effect": "Helps" if state == "confirmed_breakout" else ("Hurts" if state == "false_breakout" else "Neutral"),
                "reading": {
                    "confirmed_breakout": "A 5-minute close broke the opening range and retested it.",
                    "false_breakout": "Price closed back inside the opening range within three candles.",
                    "inside_range": "Closed 5-minute candles remain inside the opening range.",
                    "breakout_waiting_retest": "A range break has not yet retested the level.",
                    "unavailable": "Not enough closed candles to read structure.",
                }.get(state, "Structure is not available."),
            },
        ]

    def _decide(self, snapshot: dict[str, Any], expiry: date, now: datetime) -> None:
        missing = snapshot["data_quality"]["missing"]
        why: list[str] = []
        if snapshot["market_status"] != "OPEN" or snapshot["data_quality"]["stale"]:
            snapshot["decision"] = "No signal"
            why.append("Market is closed or at least one required input is missing or stale.")
            snapshot["what_to_do"] = "Do not use this snapshot to choose a scalp. Wait for fresh data during market hours."
            snapshot["what_would_change"] = "Fresh spot, futures, India VIX, ATM call/put quotes and closed candles."
        elif now.date() == expiry:
            snapshot["decision"] = "High risk"
            why.append("Today is the option expiry day; rapid time decay and price swings can distort scalps.")
            snapshot["what_to_do"] = "Avoid treating a normal setup as low risk; reduce exposure or wait."
            snapshot["what_would_change"] = "A non-expiry session with fresh data and a confirmed structure setup."
        elif (snapshot["greeks"].get("theta_burn_percent") or 0) > RULES["theta_burn_high_risk_percent"]:
            snapshot["decision"] = "High risk"
            why.append(f"ATM theta burn is above {RULES['theta_burn_high_risk_percent']:.0f}% of premium per calendar day.")
            snapshot["what_to_do"] = "Treat long options as high risk because time decay is large relative to the premium."
            snapshot["what_would_change"] = "Lower theta burn or a later-expiry contract with more time value."
        elif snapshot["structure"].get("state") == "confirmed_breakout" and not snapshot["india_vix"].get("falling"):
            up = snapshot["structure"].get("direction") == "up"
            side = "CE" if up else "PE"
            selected = next((option for option in snapshot["options"] if option["strike"] == snapshot["atm_strike"] and option["right"] == side), None)
            liquidity_risks = selected.get("liquidity_risks", []) if selected else ["ATM quote unavailable"]
            if liquidity_risks:
                snapshot["decision"] = "High risk"
                why.append(f"The {side} ATM quote has execution/liquidity flags: {', '.join(liquidity_risks)}.")
                snapshot["what_to_do"] = "Avoid chasing this option until its quote is fresh, spread is tighter, and volume is adequate."
                snapshot["what_would_change"] = f"A fresh {side} ATM quote with spread at or below {RULES['max_spread_percent']:.1f}% and volume at or above {RULES['minimum_option_volume']:,.0f}."
            else:
                snapshot["decision"] = "Consider CE" if up else "Consider PE"
                why.append("A closed 5-minute candle broke the opening range, retested it, and India VIX is not falling.")
                snapshot["what_to_do"] = "Consider the matching option side only after checking its spread and liquidity; this is not an order instruction."
                snapshot["what_would_change"] = "A close back inside the range, a falling VIX, stale quotes, or theta burn above the risk threshold."
        else:
            snapshot["decision"] = "Wait"
            why.append("No confirmed opening-range retest is supported by a non-falling VIX.")
            snapshot["what_to_do"] = "Wait for a confirmed breakout or breakdown; avoid anticipating the move."
            snapshot["what_would_change"] = "A closed 5-minute breakout, a retest closing in its direction, and VIX not falling."
        if missing:
            why.extend(f"Missing: {item}." for item in missing)
        snapshot["why"] = why

    async def _persist(self, snapshot: dict[str, Any]) -> None:
        async with self.session_factory() as session:
            session.add(
                DecisionDeskSnapshot(
                    symbol=snapshot["symbol"],
                    timestamp=datetime.fromisoformat(snapshot["timestamp"]),
                    payload=snapshot,
                )
            )
            await session.commit()
