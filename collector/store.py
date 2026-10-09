"""Upsert listings into Postgres and append the daily snapshot."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path

import psycopg

from aliases import canonical_base
from pricing import PriceBook

SCHEMA = Path(__file__).with_name("schema.sql").read_text()


@dataclass
class Listing:
    exchange: str
    market: str
    symbol: str
    base: str
    quote: str
    listing_date: date | None
    volume_quote: float | None
    fetched_at: datetime
    seen_on: date


@dataclass
class SourceResult:
    source: str
    status: str
    row_count: int | None
    detail: str | None


def connect(url: str) -> psycopg.Connection:
    return psycopg.connect(url)


def apply_schema(conn: psycopg.Connection) -> None:
    statements = [part.strip() for part in SCHEMA.split(";") if part.strip()]
    with conn.cursor() as cur:
        for statement in statements:
            cur.execute(statement)
    conn.commit()


def dedupe(rows: list[Listing]) -> list[Listing]:
    merged: dict[tuple[str, str, str], Listing] = {}
    for row in rows:
        if not row.symbol or not row.base:
            continue
        merged[(row.exchange, row.market, row.symbol)] = row
    return list(merged.values())


def store_run(
    conn: psycopg.Connection,
    rows: list[Listing],
    book: PriceBook,
    *,
    kind: str,
    results: list[SourceResult],
) -> int:
    rows = dedupe(rows)
    started = datetime.now(timezone.utc)
    ok = sum(1 for item in results if item.status == "ok")
    failed = sum(1 for item in results if item.status == "fail")

    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO runs (started_at, finished_at, kind, ok_sources, failed_sources)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id
            """,
            (started, datetime.now(timezone.utc), kind, ok, failed),
        )
        run_id = cur.fetchone()[0]
        if results:
            cur.executemany(
                """
                INSERT INTO source_results (run_id, source, status, row_count, detail)
                VALUES (%s, %s, %s, %s, %s)
                """,
                [
                    (run_id, item.source, item.status, item.row_count, item.detail)
                    for item in results
                ],
            )

        instrument_rows = []
        presence: dict[tuple[str, str, str], dict] = {}
        for row in rows:
            canonical = canonical_base(row.base)
            volume_usd = book.to_usd(row.quote, row.volume_quote)
            instrument_rows.append(
                (
                    row.exchange,
                    row.market,
                    row.symbol,
                    row.base,
                    canonical,
                    row.quote,
                    row.listing_date,
                    row.seen_on,
                    row.seen_on,
                    row.volume_quote,
                    volume_usd,
                    row.fetched_at,
                )
            )
            key = (row.exchange, row.market, row.base)
            slot = presence.get(key)
            if slot is None:
                presence[key] = {
                    "canonical": canonical,
                    "first": row.seen_on,
                    "last": row.seen_on,
                    "listing": row.listing_date,
                }
            else:
                slot["listing"] = _earlier(slot["listing"], row.listing_date)
                slot["first"] = min(slot["first"], row.seen_on)
                slot["last"] = max(slot["last"], row.seen_on)

        if instrument_rows:
            cur.executemany(
                """
                INSERT INTO instruments (
                    exchange, market, symbol, base, canonical, quote,
                    exchange_listing_date, first_seen, last_seen,
                    volume_quote, volume_usd, fetched_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (exchange, market, symbol) DO UPDATE SET
                    base = EXCLUDED.base,
                    canonical = EXCLUDED.canonical,
                    quote = EXCLUDED.quote,
                    exchange_listing_date = CASE
                        WHEN instruments.exchange_listing_date IS NULL THEN EXCLUDED.exchange_listing_date
                        WHEN EXCLUDED.exchange_listing_date IS NULL THEN instruments.exchange_listing_date
                        ELSE LEAST(instruments.exchange_listing_date, EXCLUDED.exchange_listing_date)
                    END,
                    first_seen = LEAST(instruments.first_seen, EXCLUDED.first_seen),
                    last_seen = GREATEST(instruments.last_seen, EXCLUDED.last_seen),
                    volume_quote = EXCLUDED.volume_quote,
                    volume_usd = EXCLUDED.volume_usd,
                    fetched_at = EXCLUDED.fetched_at
                """,
                instrument_rows,
            )
            cur.executemany(
                """
                INSERT INTO presence (
                    exchange, market, base, canonical, first_seen, last_seen, exchange_listing_date
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (exchange, market, base) DO UPDATE SET
                    canonical = EXCLUDED.canonical,
                    first_seen = LEAST(presence.first_seen, EXCLUDED.first_seen),
                    last_seen = GREATEST(presence.last_seen, EXCLUDED.last_seen),
                    exchange_listing_date = CASE
                        WHEN presence.exchange_listing_date IS NULL THEN EXCLUDED.exchange_listing_date
                        WHEN EXCLUDED.exchange_listing_date IS NULL THEN presence.exchange_listing_date
                        ELSE LEAST(presence.exchange_listing_date, EXCLUDED.exchange_listing_date)
                    END
                """,
                [
                    (
                        exchange,
                        market,
                        base,
                        slot["canonical"],
                        slot["first"],
                        slot["last"],
                        slot["listing"],
                    )
                    for (exchange, market, base), slot in presence.items()
                ],
            )
            fetched_ats = sorted({row.fetched_at for row in rows})
            for fetched_at in fetched_ats:
                cur.execute(
                    """
                    INSERT INTO snapshots (
                        snapshot_date, exchange, market, symbol, base, canonical, quote,
                        listing_date, volume_quote, volume_usd, fetched_at
                    )
                    SELECT
                        i.last_seen,
                        i.exchange, i.market, i.symbol, i.base, i.canonical, i.quote,
                        COALESCE(p.exchange_listing_date, p.first_seen),
                        i.volume_quote, i.volume_usd, i.fetched_at
                    FROM instruments i
                    JOIN presence p
                      ON p.exchange = i.exchange
                     AND p.market = i.market
                     AND p.base = i.base
                    WHERE i.fetched_at = %s
                    ON CONFLICT (snapshot_date, exchange, market, symbol) DO UPDATE SET
                        base = EXCLUDED.base,
                        canonical = EXCLUDED.canonical,
                        quote = EXCLUDED.quote,
                        listing_date = EXCLUDED.listing_date,
                        volume_quote = EXCLUDED.volume_quote,
                        volume_usd = EXCLUDED.volume_usd,
                        fetched_at = EXCLUDED.fetched_at
                    """,
                    (fetched_at,),
                )

        meta = {
            "rial_per_usdt": _num(book.rial_per_usdt),
            "toman_per_usdt": _num(book.toman_per_usdt),
            "price_notes": " | ".join(book.notes),
        }
        for key, value in meta.items():
            if value is None:
                continue
            cur.execute(
                """
                INSERT INTO meta (key, value, updated_at)
                VALUES (%s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
                """,
                (key, value, started),
            )

    conn.commit()
    return len(rows)


def _earlier(left: date | None, right: date | None) -> date | None:
    if left is None:
        return right
    if right is None:
        return left
    return left if left <= right else right


def _num(value: float | None) -> str | None:
    if value is None:
        return None
    return f"{value:.8f}"
