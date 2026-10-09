#!/usr/bin/env python3
"""Collect spot, futures, alpha, and convert listings into Postgres.

Each source is isolated: a geo-block, 403, or schema change is logged on the
run and the rest of the book still lands. A source that fails does not move
last_seen, so the site keeps the previous snapshot for that market instead of
marking every token delisted.

Bybit spot and linear (stored as market "futures") use the public v5
instruments-info launchTime. Bybit Alpha's official list is signed; set
BYBIT_API_KEY and BYBIT_API_SECRET to collect it. Public Alpha URLs are tried
first. Nobitex, Bitpin, and Tabdeal have no separate public convert catalog
(the candidates are tried and recorded). Wallex convert is public.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import hmac
import json
import os
import sys
import time
import traceback
from datetime import date, datetime, timezone
from pathlib import Path

import requests

from pricing import PriceBook
from store import Listing, SourceResult, apply_schema, connect, store_run

ROOT = Path(__file__).resolve().parents[1]
UA = {"User-Agent": "token-listing-tracker/1.0"}
BYBIT_HOSTS = ("https://api.bybit.com", "https://api.bytick.com")
# Unauthenticated guesses. The documented list is POST /v5/alpha/trade/biz-token-list.
BYBIT_ALPHA_PUBLIC = (
    "https://api.bybit.com/v5/market/alpha/tokens",
    "https://api2.bybit.com/spot/api/alpha/public/token/list",
    "https://api2.bybit.com/spot/api/alpha/v1/token/list",
)
# Tried in order. None of these currently publish a distinct convert book.
NOBITEX_CONVERT = (
    "https://apiv2.nobitex.ir/v2/otc/markets",
    "https://apiv2.nobitex.ir/otc/markets",
    "https://apiv2.nobitex.ir/v2/convert/pairs",
    "https://apiv2.nobitex.ir/convert/pairs",
)
BITPIN_CONVERT = (
    "https://api.bitpin.ir/api/v1/otc/markets/",
    "https://api.bitpin.ir/api/v1/otc/currencies/",
    "https://api.bitpin.ir/api/v2/otc/markets/",
)
TABDEAL_CONVERT = (
    "https://api1.tabdeal.org/r/api/v1/convert/markets",
    "https://api1.tabdeal.org/r/api/v1/otc/markets",
    "https://api1.tabdeal.org/r/api/v1/swap/markets",
    "https://api1.tabdeal.org/r/swap/v1/markets",
)


class CollectError(RuntimeError):
    pass


class Unavailable(CollectError):
    """No public endpoint for this market. Logged, not treated as an outage."""


def load_env() -> None:
    for name in (".env.local", ".env"):
        path = ROOT / name
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def fl(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def ms_date(value) -> date | None:
    try:
        stamp = int(value)
    except (TypeError, ValueError):
        return None
    if stamp <= 0:
        return None
    seconds = stamp / 1000 if stamp > 10**11 else stamp
    try:
        return datetime.fromtimestamp(seconds, timezone.utc).date()
    except (OverflowError, OSError, ValueError):
        return None


def parse_day(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


class Client:
    def __init__(self) -> None:
        self.session = requests.Session()
        self.session.headers.update(UA)

    def get_json(self, url: str, *, params=None, timeout: int = 40):
        response = self.session.get(url, params=params, timeout=timeout)
        self._raise_for_block(response, url)
        response.raise_for_status()
        return response.json()

    def post_json(self, url: str, body: dict, headers: dict, *, timeout: int = 40):
        response = self.session.post(url, data=json.dumps(body, separators=(",", ":")), headers=headers, timeout=timeout)
        self._raise_for_block(response, url)
        response.raise_for_status()
        return response.json()

    @staticmethod
    def _raise_for_block(response: requests.Response, url: str) -> None:
        if response.status_code in (403, 451):
            snippet = " ".join(response.text.split())[:180]
            raise CollectError(f"HTTP {response.status_code} from {url}: {snippet}")


def listing(exchange, market, symbol, base, quote, listing_date, volume, when: datetime) -> Listing:
    return Listing(
        exchange=exchange,
        market=market,
        symbol=str(symbol or "").strip(),
        base=str(base or "").upper().strip(),
        quote=str(quote or "").upper().strip(),
        listing_date=listing_date,
        volume_quote=fl(volume),
        fetched_at=when,
        seen_on=when.date(),
    )


def binance_spot(http: Client, when: datetime) -> list[Listing]:
    tickers = {
        item["symbol"]: item
        for item in http.get_json("https://data-api.binance.vision/api/v3/ticker/24hr")
    }
    info = http.get_json("https://data-api.binance.vision/api/v3/exchangeInfo")
    rows = []
    for item in info["symbols"]:
        if item.get("status") != "TRADING":
            continue
        ticker = tickers.get(item["symbol"], {})
        rows.append(
            listing(
                "Binance",
                "spot",
                item["symbol"],
                item.get("baseAsset"),
                item.get("quoteAsset"),
                None,
                ticker.get("quoteVolume"),
                when,
            )
        )
    return rows


def binance_futures(http: Client, when: datetime) -> list[Listing]:
    info = None
    errors = []
    for url in (
        "https://data-api.binance.vision/fapi/v1/exchangeInfo",
        "https://www.binance.com/fapi/v1/exchangeInfo",
    ):
        try:
            info = http.get_json(url)
            break
        except Exception as exc:  # noqa: BLE001 — try the next host
            errors.append(str(exc))
    if info is None:
        raise CollectError(" ; ".join(errors))
    rows = []
    for item in info["symbols"]:
        if item.get("status") != "TRADING":
            continue
        rows.append(
            listing(
                "Binance",
                "futures",
                item["symbol"],
                item.get("baseAsset"),
                item.get("quoteAsset"),
                ms_date(item.get("onboardDate")),
                None,
                when,
            )
        )
    return rows


def binance_alpha(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json(
        "https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list"
    )
    if str(payload.get("code")) not in ("000000", "0"):
        raise CollectError(f"Binance Alpha code {payload.get('code')}")
    rows = []
    for item in payload.get("data") or []:
        if item.get("fullyDelisted") or item.get("offline"):
            continue
        symbol = item.get("alphaId") or item.get("tokenId")
        rows.append(
            listing(
                "Binance",
                "alpha",
                symbol,
                item.get("symbol"),
                "USD",
                ms_date(item.get("listingTime")),
                item.get("volume24h"),
                when,
            )
        )
    return rows


def okx(http: Client, kind: str, market: str, when: datetime) -> list[Listing]:
    tickers = http.get_json(f"https://www.okx.com/api/v5/market/tickers?instType={kind}")
    instruments = http.get_json(f"https://www.okx.com/api/v5/public/instruments?instType={kind}")
    if tickers.get("code") != "0" or instruments.get("code") != "0":
        raise CollectError(tickers.get("msg") or instruments.get("msg") or "OKX error")
    by_id = {item["instId"]: item for item in tickers.get("data") or []}
    rows = []
    for item in instruments.get("data") or []:
        if item.get("state") != "live":
            continue
        inst_id = item["instId"]
        if kind == "SPOT":
            base, quote = item.get("baseCcy"), item.get("quoteCcy")
        else:
            parts = inst_id.split("-")
            base, quote = (parts[0], parts[1]) if len(parts) >= 2 else (inst_id, "")
        ticker = by_id.get(inst_id, {})
        vol_ccy = fl(ticker.get("volCcy24h"))
        last = fl(ticker.get("last"))
        if kind == "SPOT":
            volume = vol_ccy
        elif vol_ccy is None:
            volume = None
        else:
            volume = vol_ccy * (last or 0)
        rows.append(
            listing("OKX", market, inst_id, base, quote, ms_date(item.get("listTime")), volume, when)
        )
    return rows


def _bybit_host(http: Client) -> str:
    errors = []
    for host in BYBIT_HOSTS:
        try:
            payload = http.get_json(f"{host}/v5/market/time")
            if payload.get("retCode") == 0:
                return host
            errors.append(f"{host}: {payload.get('retMsg')}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{host}: {exc}")
    raise CollectError(" ; ".join(errors))


def _bybit_list(http: Client, host: str, path: str, params: dict) -> list[dict]:
    cursor = ""
    items: list[dict] = []
    for _ in range(40):
        query = dict(params)
        if cursor:
            query["cursor"] = cursor
        payload = http.get_json(f"{host}{path}", params=query)
        if payload.get("retCode") != 0:
            raise CollectError(payload.get("retMsg") or "Bybit error")
        result = payload.get("result") or {}
        items.extend(result.get("list") or [])
        cursor = result.get("nextPageCursor") or ""
        if not cursor:
            break
    return items


def bybit_market(http: Client, category: str, market: str, when: datetime) -> list[Listing]:
    host = _bybit_host(http)
    tickers = {
        item["symbol"]: item
        for item in _bybit_list(http, host, "/v5/market/tickers", {"category": category})
    }
    rows = []
    for item in _bybit_list(http, host, "/v5/market/instruments-info", {"category": category, "limit": 1000}):
        if item.get("status") != "Trading":
            continue
        symbol = item.get("symbol")
        ticker = tickers.get(symbol, {})
        rows.append(
            listing(
                "Bybit",
                market,
                symbol,
                item.get("baseCoin"),
                item.get("quoteCoin"),
                ms_date(item.get("launchTime")),
                ticker.get("turnover24h"),
                when,
            )
        )
    return rows


def _bybit_sign(body: str) -> dict:
    key = os.environ.get("BYBIT_API_KEY", "").strip()
    secret = os.environ.get("BYBIT_API_SECRET", "").strip()
    if not key or not secret:
        raise CollectError(
            "Bybit Alpha's documented list is signed. Set BYBIT_API_KEY and BYBIT_API_SECRET. "
            "Public Alpha URLs did not return a token list."
        )
    timestamp = str(int(time.time() * 1000))
    window = "5000"
    signature = hmac.new(
        secret.encode(),
        f"{timestamp}{key}{window}{body}".encode(),
        hashlib.sha256,
    ).hexdigest()
    return {
        "X-BAPI-API-KEY": key,
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-RECV-WINDOW": window,
        "X-BAPI-SIGN": signature,
        "Content-Type": "application/json",
        **UA,
    }


def bybit_alpha(http: Client, when: datetime) -> list[Listing]:
    public_errors = []
    for url in BYBIT_ALPHA_PUBLIC:
        try:
            payload = http.get_json(url)
        except Exception as exc:  # noqa: BLE001
            public_errors.append(f"{url}: {exc}")
            continue
        rows = _rows_from_alpha_payload(payload, when, volumes={})
        if rows:
            return rows
        public_errors.append(f"{url}: no tokens in payload")

    host = BYBIT_HOSTS[0]
    body = {"tokenTag": 0}
    raw = json.dumps(body, separators=(",", ":"))
    try:
        headers = _bybit_sign(raw)
    except CollectError as exc:
        raise CollectError(f"{exc} Public attempts: {' | '.join(public_errors)}") from exc
    try:
        payload = http.post_json(f"{host}/v5/alpha/trade/biz-token-list", body, headers)
    except CollectError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise CollectError(f"{exc}. Public attempts: {' | '.join(public_errors)}") from exc
    if payload.get("retCode") not in (0, "0", None) and payload.get("retCode", 0) != 0:
        raise CollectError(payload.get("retMsg") or "Bybit Alpha error")
    tokens = _alpha_tokens(payload)
    volumes = _bybit_alpha_volumes(http, host, tokens)
    rows = _rows_from_alpha_payload({"result": tokens}, when, volumes)
    if not rows:
        raise CollectError("Bybit Alpha returned no tokens. Public attempts: " + " | ".join(public_errors))
    return rows


def _alpha_tokens(payload: dict) -> list[dict]:
    result = payload.get("result")
    if isinstance(result, list):
        return result
    if isinstance(result, dict):
        for key in ("list", "tokens", "data"):
            if isinstance(result.get(key), list):
                return result[key]
    if isinstance(payload.get("data"), list):
        return payload["data"]
    return []


def _rows_from_alpha_payload(payload: dict, when: datetime, volumes: dict) -> list[Listing]:
    rows = []
    for item in _alpha_tokens(payload):
        symbol = item.get("symbol") or item.get("tokenSymbol")
        if not symbol:
            continue
        token_code = item.get("tokenCode") or item.get("tokenAddress") or symbol
        chain = item.get("chainCode") or ""
        key = f"{chain}:{item.get('tokenAddress') or token_code}"
        volume = volumes.get(key)
        if volume is None:
            volume = item.get("vol24h") or item.get("volume24h")
        rows.append(
            listing(
                "Bybit",
                "alpha",
                token_code,
                symbol,
                "USD",
                ms_date(item.get("createTime") or item.get("listingTime")),
                volume,
                when,
            )
        )
    return rows


def _bybit_alpha_volumes(http: Client, host: str, tokens: list[dict]) -> dict:
    pairs = []
    for item in tokens:
        chain = item.get("chainCode")
        address = item.get("tokenAddress")
        if chain and address:
            pairs.append({"chainCode": chain, "tokenAddress": address})
    volumes = {}
    for offset in range(0, len(pairs), 20):
        chunk = pairs[offset : offset + 20]
        body = {"tokenAddressInfo": chunk}
        raw = json.dumps(body, separators=(",", ":"))
        payload = http.post_json(
            f"{host}/v5/alpha/trade/biz-token-price-list",
            body,
            _bybit_sign(raw),
        )
        result = payload.get("result") or {}
        infos = result.get("tokenPriceInfoList") or result.get("list") or []
        for info in infos:
            key = f"{info.get('chainCode')}:{info.get('tokenAddress')}"
            volumes[key] = info.get("vol24h")
    return volumes


def coinex(http: Client, when: datetime) -> list[Listing]:
    ticker_payload = http.get_json("https://api.coinex.com/v2/spot/ticker")
    market_payload = http.get_json("https://api.coinex.com/v2/spot/market")
    _coinex_ok(ticker_payload)
    _coinex_ok(market_payload)
    tickers = {item["market"]: item for item in ticker_payload.get("data") or []}
    rows = []
    for item in market_payload.get("data") or []:
        if item.get("delisted_at") not in (0, "0", None):
            continue
        market = item["market"]
        rows.append(
            listing(
                "CoinEx",
                "spot",
                market,
                item.get("base_ccy"),
                item.get("quote_ccy"),
                None,
                (tickers.get(market) or {}).get("value"),
                when,
            )
        )
    futures = http.get_json("https://api.coinex.com/v2/futures/ticker")
    _coinex_ok(futures)
    for item in futures.get("data") or []:
        market = item.get("market") or ""
        if not market or market.endswith("_INDEX"):
            continue
        base, quote = _split_suffix(market, ("USDT", "USDC", "USD"))
        rows.append(listing("CoinEx", "futures", market, base, quote, None, item.get("value"), when))
    return rows


def _coinex_ok(payload: dict) -> None:
    if payload.get("code") not in (0, "0"):
        raise CollectError(str(payload.get("message") or payload.get("code")))


def _split_suffix(symbol: str, suffixes: tuple[str, ...]) -> tuple[str, str]:
    for suffix in suffixes:
        if symbol.endswith(suffix) and len(symbol) > len(suffix):
            return symbol[: -len(suffix)], suffix
    return symbol, ""


def lbank(http: Client, when: datetime) -> list[Listing]:
    spot = http.get_json("https://api.lbkex.com/v2/ticker/24hr.do?symbol=all")
    rows = []
    for item in spot.get("data") or []:
        parts = str(item.get("symbol") or "").split("_")
        if len(parts) != 2:
            continue
        ticker = item.get("ticker") or {}
        rows.append(
            listing("LBank", "spot", item["symbol"], parts[0], parts[1], None, ticker.get("turnover"), when)
        )
    futures = http.get_json("https://lbkperp.lbank.com/cfd/openApi/v1/pub/marketData?productGroup=SwapU")
    for item in futures.get("data") or []:
        symbol = item.get("symbol") or ""
        base, quote = _split_suffix(symbol, ("USDT", "USDC", "USD"))
        if quote == "USD" and symbol.endswith("USDT"):
            base, quote = symbol[:-4], "USDT"
        rows.append(listing("LBank", "futures", symbol, base, quote or "USDT", None, item.get("turnover"), when))
    return rows


def ourbit(http: Client, when: datetime) -> list[Listing]:
    rows = []
    for item in http.get_json("https://api.ourbit.com/api/v3/ticker/24hr"):
        symbol = item.get("symbol") or ""
        base, quote = _split_suffix(symbol, ("USDT", "USDC", "USD"))
        if not quote:
            continue
        rows.append(listing("Ourbit", "spot", symbol, base, quote, None, item.get("quoteVolume"), when))
    futures = http.get_json("https://futures.ourbit.com/api/v1/contract/ticker")
    for item in futures.get("data") or []:
        parts = str(item.get("symbol") or "").split("_")
        if len(parts) != 2:
            continue
        rows.append(
            listing("Ourbit", "futures", item["symbol"], parts[0], parts[1], None, item.get("amount24"), when)
        )
    return rows


def bitunix(http: Client, when: datetime) -> list[Listing]:
    spot = http.get_json("https://openapi.bitunix.com/api/spot/v1/common/coin_pair/list")
    rows = []
    data = spot.get("data") if isinstance(spot, dict) else spot
    for item in data or []:
        rows.append(
            listing(
                "Bitunix",
                "spot",
                item.get("symbol"),
                item.get("base") or item.get("baseCoin"),
                item.get("quote") or item.get("quoteCoin"),
                ms_date(item.get("listTime") or item.get("launchTime")),
                item.get("quoteVol") or item.get("quoteVolume"),
                when,
            )
        )
    futures = http.get_json("https://fapi.bitunix.com/api/v1/futures/market/tickers")
    for item in (futures.get("data") if isinstance(futures, dict) else futures) or []:
        symbol = item.get("symbol") or ""
        base, quote = _split_suffix(symbol, ("USDT", "USDC"))
        rows.append(
            listing("Bitunix", "futures", symbol, base, quote or "USDT", None, item.get("quoteVol"), when)
        )
    return rows


def nobitex(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json("https://apiv2.nobitex.ir/market/stats")
    if payload.get("status") != "ok":
        raise CollectError("Nobitex stats not ok")
    rows = []
    for key, item in (payload.get("stats") or {}).items():
        if item.get("isClosed") is True:
            continue
        parts = key.split("-")
        if len(parts) != 2:
            continue
        rows.append(listing("Nobitex", "spot", key, parts[0], parts[1], None, item.get("volumeDst"), when))
    return rows


def nobitex_convert(http: Client, when: datetime) -> list[Listing]:
    return _probe_convert(http, "Nobitex", NOBITEX_CONVERT, when)


def wallex(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json("https://api.wallex.ir/v1/markets")
    symbols = (payload.get("result") or {}).get("symbols") or {}
    rows = []
    for item in symbols.values():
        stats = item.get("stats") or {}
        rows.append(
            listing(
                "Wallex",
                "spot",
                item.get("symbol"),
                item.get("baseAsset"),
                item.get("quoteAsset"),
                None,
                stats.get("24h_quoteVolume"),
                when,
            )
        )
    return rows


def wallex_convert(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json("https://api.wallex.ir/v1/otc/markets")
    result = payload.get("result") or {}
    if not isinstance(result, dict) or not result:
        raise CollectError("Wallex OTC payload was empty")
    rows = []
    for item in result.values():
        stats = item.get("stats") or {}
        volume = stats.get("24h_quoteVolume")
        if volume is None and fl(stats.get("24h_volume")) is not None and fl(stats.get("lastPrice")) is not None:
            volume = fl(stats.get("24h_volume")) * fl(stats.get("lastPrice"))
        rows.append(
            listing(
                "Wallex",
                "convert",
                item.get("symbol"),
                item.get("baseAsset"),
                item.get("quoteAsset"),
                None,
                volume,
                when,
            )
        )
    return rows


def bitpin(http: Client, when: datetime) -> list[Listing]:
    markets = http.get_json("https://api.bitpin.ir/api/v1/mkt/markets/")
    tickers = {
        item.get("symbol"): item
        for item in http.get_json("https://api.bitpin.ir/api/v1/mkt/tickers/")
    }
    rows = []
    for item in markets:
        if item.get("tradable") is False or item.get("suspended") is True:
            continue
        symbol = item.get("symbol")
        ticker = tickers.get(symbol) or {}
        # Tickers publish price, not 24h turnover. Leave volume empty rather than invent it.
        rows.append(
            listing(
                "Bitpin",
                "spot",
                symbol,
                item.get("base"),
                item.get("quote"),
                None,
                ticker.get("quote_volume") or ticker.get("volume"),
                when,
            )
        )
    return rows


def bitpin_convert(http: Client, when: datetime) -> list[Listing]:
    return _probe_convert(http, "Bitpin", BITPIN_CONVERT, when)


def tabdeal(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json("https://api1.tabdeal.org/r/api/v1/exchangeInfo")
    items = payload if isinstance(payload, list) else payload.get("symbols") or []
    rows = []
    for item in items:
        if item.get("status") not in (None, "TRADING"):
            continue
        rows.append(
            listing(
                "Tabdeal",
                "spot",
                item.get("symbol"),
                item.get("baseAsset"),
                item.get("quoteAsset"),
                None,
                None,
                when,
            )
        )
    return rows


def tabdeal_futures(http: Client, when: datetime) -> list[Listing]:
    payload = http.get_json("https://api1.tabdeal.org/r/fapi/v1/exchangeInfo")
    items = payload.get("symbols") if isinstance(payload, dict) else payload
    rows = []
    for item in items or []:
        if item.get("status") not in (None, "TRADING"):
            continue
        rows.append(
            listing(
                "Tabdeal",
                "futures",
                item.get("symbol"),
                item.get("baseAsset"),
                item.get("quoteAsset"),
                ms_date(item.get("onboardDate")),
                None,
                when,
            )
        )
    return rows


def tabdeal_convert(http: Client, when: datetime) -> list[Listing]:
    return _probe_convert(http, "Tabdeal", TABDEAL_CONVERT, when)


def _probe_convert(http: Client, exchange: str, urls: tuple[str, ...], when: datetime) -> list[Listing]:
    notes = []
    for url in urls:
        try:
            payload = http.get_json(url)
        except Exception as exc:  # noqa: BLE001
            notes.append(f"{url} -> {exc}")
            continue
        rows = _convert_rows(exchange, payload, when)
        if rows:
            return rows
        notes.append(f"{url} -> 200 but not a convert market list")
    raise Unavailable("No public convert catalog. " + " | ".join(notes))


def _convert_rows(exchange: str, payload, when: datetime) -> list[Listing]:
    items = []
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        for key in ("markets", "symbols", "data", "result", "pairs"):
            value = payload.get(key)
            if isinstance(value, list):
                items = value
                break
            if isinstance(value, dict) and key == "result":
                items = list(value.values())
                break
    rows = []
    for item in items:
        if not isinstance(item, dict):
            continue
        base = item.get("base") or item.get("baseAsset") or item.get("srcCurrency")
        quote = item.get("quote") or item.get("quoteAsset") or item.get("dstCurrency")
        symbol = item.get("symbol") or item.get("market")
        if not base or not quote or not symbol:
            continue
        rows.append(listing(exchange, "convert", symbol, base, quote, None, item.get("volume"), when))
    return rows


SOURCES = [
    ("Binance spot", binance_spot),
    ("Binance futures", binance_futures),
    ("Binance alpha", binance_alpha),
    ("OKX spot", lambda http, when: okx(http, "SPOT", "spot", when)),
    ("OKX futures", lambda http, when: okx(http, "SWAP", "futures", when)),
    ("Bybit spot", lambda http, when: bybit_market(http, "spot", "spot", when)),
    ("Bybit futures", lambda http, when: bybit_market(http, "linear", "futures", when)),
    ("Bybit alpha", bybit_alpha),
    ("CoinEx", coinex),
    ("LBank", lbank),
    ("Ourbit", ourbit),
    ("Bitunix", bitunix),
    ("Nobitex spot", nobitex),
    ("Nobitex convert", nobitex_convert),
    ("Wallex spot", wallex),
    ("Wallex convert", wallex_convert),
    ("Bitpin spot", bitpin),
    ("Bitpin convert", bitpin_convert),
    ("Tabdeal spot", tabdeal),
    ("Tabdeal futures", tabdeal_futures),
    ("Tabdeal convert", tabdeal_convert),
]


def build_price_book(http: Client) -> PriceBook:
    book = PriceBook()
    try:
        stats = http.get_json("https://apiv2.nobitex.ir/market/stats")
        usdt = (stats.get("stats") or {}).get("usdt-rls") or {}
        book.set_rial_rate(fl(usdt.get("latest")), "Nobitex USDT-RLS")
    except Exception as exc:  # noqa: BLE001
        book.notes.append(f"Nobitex rate failed: {exc}")
    try:
        markets = http.get_json("https://api.wallex.ir/v1/markets")
        symbols = (markets.get("result") or {}).get("symbols") or {}
        usdt_tmn = symbols.get("USDTTMN") or {}
        last = fl((usdt_tmn.get("stats") or {}).get("lastPrice"))
        if last:
            book.set_toman_rate(last, "Wallex USDTTMN")
    except Exception as exc:  # noqa: BLE001
        book.notes.append(f"Wallex rate failed: {exc}")
    try:
        for item in http.get_json("https://data-api.binance.vision/api/v3/ticker/price"):
            book.absorb_usdt_pair(item.get("symbol"), fl(item.get("price")))
        book.notes.append("majors via Binance vision ticker/price")
    except Exception as exc:  # noqa: BLE001
        book.notes.append(f"Binance prices failed: {exc}")
        try:
            payload = http.get_json("https://www.okx.com/api/v5/market/tickers?instType=SPOT")
            for item in payload.get("data") or []:
                inst = item.get("instId") or ""
                if inst.endswith("-USDT"):
                    book.set_usd(inst[:-5], fl(item.get("last")))
            book.notes.append("majors via OKX spot tickers")
        except Exception as okx_exc:  # noqa: BLE001
            book.notes.append(f"OKX prices failed: {okx_exc}")
    return book


def collect_all(http: Client, when: datetime) -> tuple[list[Listing], list[SourceResult]]:
    rows: list[Listing] = []
    results: list[SourceResult] = []
    for name, fn in SOURCES:
        try:
            got = fn(http, when)
            rows.extend(got)
            results.append(SourceResult(name, "ok", len(got), None))
            print(f"[ok]   {name:22} {len(got):6} rows", flush=True)
        except Unavailable as exc:
            results.append(SourceResult(name, "ok", 0, str(exc)[:500]))
            print(f"[skip] {name:22} {exc}", flush=True)
        except Exception as exc:  # noqa: BLE001 — one source must not fail the run
            detail = f"{exc.__class__.__name__}: {exc}"
            results.append(SourceResult(name, "fail", None, detail[:500]))
            print(f"[fail] {name:22} {detail}", flush=True)
            if os.environ.get("COLLECT_TRACE"):
                traceback.print_exc()
    return rows, results


def load_seed(path: Path, when_fallback: datetime) -> list[Listing]:
    rows = []
    with path.open(newline="") as handle:
        for item in csv.DictReader(handle):
            fetched = item.get("fetched_at") or ""
            try:
                fetched_at = datetime.fromisoformat(fetched.replace("Z", "+00:00"))
            except ValueError:
                fetched_at = when_fallback
            if fetched_at.tzinfo is None:
                fetched_at = fetched_at.replace(tzinfo=timezone.utc)
            volume = item.get("volume_24h_quote") or item.get("volume_24h")
            rows.append(
                Listing(
                    exchange=item["exchange"].strip(),
                    market=item["market"].strip(),
                    symbol=item["symbol"].strip(),
                    base=item["base"].upper().strip(),
                    quote=item["quote"].upper().strip(),
                    listing_date=parse_day(item.get("listing_date")),
                    volume_quote=fl(volume),
                    fetched_at=fetched_at,
                    seen_on=fetched_at.date(),
                )
            )
    return rows


def report_unpriced(rows: list[Listing], book: PriceBook) -> None:
    missing: dict[str, int] = {}
    for row in rows:
        if row.volume_quote is None:
            continue
        if book.to_usd(row.quote, row.volume_quote) is None:
            missing[row.quote] = missing.get(row.quote, 0) + 1
    if missing:
        top = ", ".join(f"{quote}={count}" for quote, count in sorted(missing.items(), key=lambda item: -item[1])[:12])
        print(f"[warn] quote volume left unpriced: {top}")


def main(argv: list[str] | None = None) -> int:
    load_env()
    parser = argparse.ArgumentParser(description="Collect exchange listings into Postgres")
    parser.add_argument("--seed", type=Path, help="Load a collector CSV instead of calling exchanges")
    args = parser.parse_args(argv)
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        print("DATABASE_URL is not set", file=sys.stderr)
        return 1

    http = Client()
    when = utcnow()
    try:
        book = build_price_book(http)
    except Exception as exc:  # noqa: BLE001
        print(f"[warn] price book failed: {exc}")
        book = PriceBook()
    for note in book.notes:
        print(f"[fx]   {note}")

    if args.seed:
        rows = load_seed(args.seed, when)
        results = [SourceResult("seed csv", "ok", len(rows), str(args.seed))]
        kind = "seed"
    else:
        rows, results = collect_all(http, when)
        kind = "collect"

    report_unpriced(rows, book)
    ok = sum(1 for item in results if item.status == "ok")
    failed = sum(1 for item in results if item.status == "fail")
    try:
        with connect(url) as conn:
            apply_schema(conn)
            stored = store_run(conn, rows, book, kind=kind, results=results)
    except Exception as exc:  # noqa: BLE001
        print(f"[db]   {exc.__class__.__name__}: {exc}", file=sys.stderr)
        return 1

    print(f"[done] stored {stored} instruments, sources ok={ok} fail={failed}")
    if kind == "collect" and ok == 0:
        print("[done] every source failed; the run was logged and did not wipe earlier snapshots")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
