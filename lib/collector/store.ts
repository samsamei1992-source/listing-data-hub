import { canonicalBase } from "./aliases";
import { getPool } from "../db";
import { SCHEMA_SQL } from "./schema";
import type { PriceBook } from "./pricing";
import type { Listing, SourceResult } from "./types";

function statements(sql: string): string[] {
  return sql
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

export async function migrate(): Promise<void> {
  const client = await getPool().connect();
  try {
    for (const statement of statements(SCHEMA_SQL)) {
      await client.query(statement);
    }
  } finally {
    client.release();
  }
}

/** Idempotent schema apply used by the Vercel build and by /api/cron. */
export async function ensureSchema(): Promise<void> {
  await migrate();
}

export async function instrumentCount(): Promise<number> {
  const result = await getPool().query<{ n: string }>("SELECT COUNT(*)::text AS n FROM instruments");
  return Number(result.rows[0]?.n ?? 0);
}

function dedupe(rows: Listing[]): Listing[] {
  const merged = new Map<string, Listing>();
  for (const row of rows) {
    if (!row.symbol || !row.base) continue;
    merged.set(`${row.exchange}\0${row.market}\0${row.symbol}`, row);
  }
  return [...merged.values()];
}

function earlier(left: string | null, right: string | null): string | null {
  if (left == null) return right;
  if (right == null) return left;
  return left <= right ? left : right;
}

function numText(value: number | null): string | null {
  if (value == null) return null;
  return value.toFixed(8);
}

export async function storeRun(
  rows: Listing[],
  book: PriceBook,
  kind: string,
  results: SourceResult[],
): Promise<number> {
  const unique = dedupe(rows);
  const started = new Date();
  const ok = results.filter((item) => item.status === "ok").length;
  const failed = results.filter((item) => item.status === "fail").length;

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO runs (started_at, finished_at, kind, ok_sources, failed_sources)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [started, new Date(), kind, ok, failed],
    );
    const runId = inserted.rows[0]?.id;
    if (!runId) throw new Error("run insert did not return an id");

    if (results.length) {
      await client.query(
        `INSERT INTO source_results (run_id, source, status, row_count, detail)
         SELECT $1, source, status, row_count, detail
         FROM UNNEST($2::text[], $3::text[], $4::int[], $5::text[])
           AS t(source, status, row_count, detail)`,
        [
          runId,
          results.map((item) => item.source),
          results.map((item) => item.status),
          results.map((item) => item.rowCount),
          results.map((item) => item.detail),
        ],
      );
    }

    if (unique.length) {
      const exchanges: string[] = [];
      const markets: string[] = [];
      const symbols: string[] = [];
      const bases: string[] = [];
      const canonicals: string[] = [];
      const quotes: string[] = [];
      const listingDates: (string | null)[] = [];
      const firstSeen: string[] = [];
      const lastSeen: string[] = [];
      const volumeQuotes: (number | null)[] = [];
      const volumeUsds: (number | null)[] = [];
      const leverages: (number | null)[] = [];
      const fetchedAts: string[] = [];

      const presence = new Map<
        string,
        { exchange: string; market: string; base: string; canonical: string; first: string; last: string; listing: string | null }
      >();

      for (const row of unique) {
        const canonical = canonicalBase(row.base);
        exchanges.push(row.exchange);
        markets.push(row.market);
        symbols.push(row.symbol);
        bases.push(row.base);
        canonicals.push(canonical);
        quotes.push(row.quote);
        listingDates.push(row.listingDate);
        firstSeen.push(row.seenOn);
        lastSeen.push(row.seenOn);
        volumeQuotes.push(row.volumeQuote);
        volumeUsds.push(book.toUsd(row.quote, row.volumeQuote));
        leverages.push(row.maxLeverage);
        fetchedAts.push(row.fetchedAt.toISOString());

        const key = `${row.exchange}\0${row.market}\0${row.base}`;
        const slot = presence.get(key);
        if (!slot) {
          presence.set(key, {
            exchange: row.exchange,
            market: row.market,
            base: row.base,
            canonical,
            first: row.seenOn,
            last: row.seenOn,
            listing: row.listingDate,
          });
        } else {
          slot.listing = earlier(slot.listing, row.listingDate);
          if (row.seenOn < slot.first) slot.first = row.seenOn;
          if (row.seenOn > slot.last) slot.last = row.seenOn;
        }
      }

      await client.query(
        `INSERT INTO instruments (
           exchange, market, symbol, base, canonical, quote,
           exchange_listing_date, first_seen, last_seen,
           volume_quote, volume_usd, max_leverage, fetched_at
         )
         SELECT
           exchange, market, symbol, base, canonical, quote,
           exchange_listing_date::date, first_seen::date, last_seen::date,
           volume_quote, volume_usd, max_leverage, fetched_at::timestamptz
         FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
           $7::text[], $8::text[], $9::text[], $10::float8[], $11::float8[], $12::float8[], $13::text[]
         ) AS t(
           exchange, market, symbol, base, canonical, quote,
           exchange_listing_date, first_seen, last_seen,
           volume_quote, volume_usd, max_leverage, fetched_at
         )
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
           max_leverage = EXCLUDED.max_leverage,
           fetched_at = EXCLUDED.fetched_at`,
        [
          exchanges,
          markets,
          symbols,
          bases,
          canonicals,
          quotes,
          listingDates,
          firstSeen,
          lastSeen,
          volumeQuotes,
          volumeUsds,
          leverages,
          fetchedAts,
        ],
      );

      const slots = [...presence.values()];
      await client.query(
        `INSERT INTO presence (
           exchange, market, base, canonical, first_seen, last_seen, exchange_listing_date
         )
         SELECT exchange, market, base, canonical, first_seen::date, last_seen::date, exchange_listing_date::date
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
           AS t(exchange, market, base, canonical, first_seen, last_seen, exchange_listing_date)
         ON CONFLICT (exchange, market, base) DO UPDATE SET
           canonical = EXCLUDED.canonical,
           first_seen = LEAST(presence.first_seen, EXCLUDED.first_seen),
           last_seen = GREATEST(presence.last_seen, EXCLUDED.last_seen),
           exchange_listing_date = CASE
             WHEN presence.exchange_listing_date IS NULL THEN EXCLUDED.exchange_listing_date
             WHEN EXCLUDED.exchange_listing_date IS NULL THEN presence.exchange_listing_date
             ELSE LEAST(presence.exchange_listing_date, EXCLUDED.exchange_listing_date)
           END`,
        [
          slots.map((slot) => slot.exchange),
          slots.map((slot) => slot.market),
          slots.map((slot) => slot.base),
          slots.map((slot) => slot.canonical),
          slots.map((slot) => slot.first),
          slots.map((slot) => slot.last),
          slots.map((slot) => slot.listing),
        ],
      );

      const fetchedGroups = [...new Set(fetchedAts)];
      for (const fetchedAt of fetchedGroups) {
        await client.query(
          `INSERT INTO snapshots (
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
           WHERE i.fetched_at = $1::timestamptz
           ON CONFLICT (snapshot_date, exchange, market, symbol) DO UPDATE SET
             base = EXCLUDED.base,
             canonical = EXCLUDED.canonical,
             quote = EXCLUDED.quote,
             listing_date = EXCLUDED.listing_date,
             volume_quote = EXCLUDED.volume_quote,
             volume_usd = EXCLUDED.volume_usd,
             fetched_at = EXCLUDED.fetched_at`,
          [fetchedAt],
        );
      }
    }

    const meta: Record<string, string | null> = {
      rial_per_usdt: numText(book.rialPerUsdt),
      toman_per_usdt: numText(book.tomanPerUsdt),
      price_notes: book.notes.join(" | "),
    };
    for (const [key, value] of Object.entries(meta)) {
      if (value == null || value === "") continue;
      await client.query(
        `INSERT INTO meta (key, value, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [key, value, started],
      );
    }

    await client.query("COMMIT");
    return unique.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
