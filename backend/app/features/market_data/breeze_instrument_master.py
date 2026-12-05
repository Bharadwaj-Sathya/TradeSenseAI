from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any


_OPTION_PATTERN = re.compile(
    r"^OPT-(?P<underlying>.+?)-(?P<expiry>\d{2}-[A-Za-z]{3}-\d{4})-"
    r"(?P<strike>[0-9]+(?:\.[0-9]+)?)-(?P<right>CE|PE)$",
    re.IGNORECASE,
)
_FUTURE_PATTERN = re.compile(
    r"^FUT-(?P<underlying>.+?)-(?P<expiry>\d{2}-[A-Za-z]{3}-\d{4})$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class OptionContract:
    stock_code: str
    expiry: date
    strike: float
    right: str


@dataclass(frozen=True)
class FutureContract:
    stock_code: str
    expiry: date


class BreezeInstrumentMaster:
    """Read expiry and strike series from the master loaded by Breeze SDK."""

    _EXCHANGE_INDEX = {"NFO": 4, "BFO": 5}

    def __init__(self, breeze: Any) -> None:
        self.breeze = breeze

    def _contracts(
        self,
        symbol: str,
        exchange: str,
        alias_codes: tuple[str, ...] = (),
    ) -> tuple[list[OptionContract], list[FutureContract]]:
        sdk_client = getattr(self.breeze, "_client", None)
        master = getattr(sdk_client, "stock_script_dict_list", None)
        master_index = self._EXCHANGE_INDEX.get(exchange.upper())
        if not isinstance(master, list) or master_index is None or master_index >= len(master):
            return [], []

        aliases = {symbol.upper(), *(alias.upper() for alias in alias_codes)}
        options: list[OptionContract] = []
        futures: list[FutureContract] = []
        entries = master[master_index]
        if not isinstance(entries, dict):
            return options, futures

        for contract_name in entries:
            option_match = _OPTION_PATTERN.match(str(contract_name).strip('"'))
            if option_match:
                if option_match.group("underlying").upper() not in aliases:
                    continue
                try:
                    options.append(
                        OptionContract(
                            stock_code=option_match.group("underlying"),
                            expiry=datetime.strptime(option_match.group("expiry"), "%d-%b-%Y").date(),
                            strike=float(option_match.group("strike")),
                            right=option_match.group("right").upper(),
                        )
                    )
                except (ValueError, TypeError):
                    continue
                continue

            future_match = _FUTURE_PATTERN.match(str(contract_name).strip('"'))
            if future_match and future_match.group("underlying").upper() in aliases:
                try:
                    futures.append(
                        FutureContract(
                            stock_code=future_match.group("underlying"),
                            expiry=datetime.strptime(future_match.group("expiry"), "%d-%b-%Y").date(),
                        )
                    )
                except (ValueError, TypeError):
                    continue

        return options, futures

    def nearest_option_series(
        self,
        symbol: str,
        exchange: str,
        on_date: date,
        aliases: tuple[str, ...] = (),
    ) -> tuple[date, list[float], str] | None:
        options, _ = self._contracts(symbol, exchange, aliases)
        expiries = sorted({item.expiry for item in options if item.expiry >= on_date})
        if not expiries:
            return None
        expiry = expiries[0]
        selected = [item for item in options if item.expiry == expiry]
        strikes = sorted({item.strike for item in selected})
        if not strikes:
            return None
        stock_code = selected[0].stock_code
        return expiry, strikes, stock_code

    def nearest_future(
        self,
        symbol: str,
        exchange: str,
        on_date: date,
        aliases: tuple[str, ...] = (),
    ) -> FutureContract | None:
        _, futures = self._contracts(symbol, exchange, aliases)
        future_dates = sorted({item.expiry for item in futures if item.expiry >= on_date})
        if not future_dates:
            return None
        expiry = future_dates[0]
        return next(item for item in futures if item.expiry == expiry)
