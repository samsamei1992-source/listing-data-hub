import type { PoolClient } from "pg";

import { englishText } from "../alpha/fa-generate";
import { canonicalBase } from "../collector/aliases";
import type { PriceBook } from "../collector/pricing";
import type { Listing, SourceResult } from "../collector/types";
import { getPool } from "../db";
import { multiplierFor, NEWER_TICKER } from "../../scripts/migrate-v3/rules";
import { preferDelistings } from "./delist";
import { recordRun } from "./runs";
import { applyContractsOn } from "./contracts";
import type { ContractRow } from "../collector/networks";

type AlphaSnapshot = { capturedAt: Date; payload: unknown; contracts: ContractRow[] };

type Prepared = {
  exchange: string;
  market: string;
  symbol: string;
  base: string;
  canonical: string;
  quote: string;
  listingDate: string | null;
  seenOn: string;
  volumeQuote: number | null;
  volumeUsd: number | null;
  maxLeverage: number | null;
};

function dedupe(rows: Listing[]): Listing[] {
  const merged = new Map<string, Listing>();
  for (const row of rows) {
    if (!row.symbol || !row.base) continue;
    merged.set(`${row.exchange}\0${row.market}\0${row.symbol}`, row);
  }
  return [...merged.values()];
}

function numText(value: number | null): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  return value.toFixed(8);
}

/** Upsert one collect into schema v3. Idempotent for the same rows on the same day. */
export async function storeListings(rows: Listing[], book: PriceBook, results: SourceResult[], alphaSnapshot?: AlphaSnapshot): Promise<number> {
  const unique = dedupe(rows);
  const prepared = unique.map((row) => ({
    exchange: row.exchange,
    market: row.market,
    symbol: row.symbol,
    base: row.base,
    canonical: canonicalBase(row.base),
    quote: row.quote,
    listingDate: row.listingDate,
    seenOn: row.seenOn,
    volumeQuote: row.volumeQuote,
    volumeUsd: book.toUsd(row.quote, row.volumeQuote),
    maxLeverage: row.maxLeverage,
  }));
  const client = await getPool().connect();
  const started = new Date();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 0");
    if (alphaSnapshot) {
      if (!rows.length || rows.some((row) => row.exchange !== "Nobitex" || row.market !== "alpha")) {
        throw new Error("Alpha import must contain only Nobitex Alpha markets");
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nobitex-alpha-options'))");
      const previous = await client.query<{ captured_at: string }>(
        "SELECT value->>'capturedAt' AS captured_at FROM v3.app_setting WHERE key = 'nobitex_alpha_snapshot'",
      );
      if (previous.rows[0] && new Date(previous.rows[0].captured_at) > alphaSnapshot.capturedAt) {
        throw new Error("Older Alpha snapshot rejected; the current catalog is newer");
      }
    }
    const runId = await recordRun(client, "listings", results, started);
    await attachNewTickers(client, prepared);
    await upsertListings(client, prepared, !!alphaSnapshot);
    if (alphaSnapshot) {
      await client.query(
        `UPDATE v3.listing l
         SET status = CASE WHEN l.symbol = ANY($1::text[]) THEN 'active' ELSE 'delisted' END::v3.listing_status,
             delisted_on = CASE WHEN l.symbol = ANY($1::text[]) THEN NULL ELSE COALESCE(l.delisted_on, $2::date) END,
             delisted_origin = CASE WHEN l.symbol = ANY($1::text[]) THEN NULL ELSE 'disappeared'::v3.delist_origin END,
             updated_at = NOW()
         FROM v3.market m, v3.exchange e
         WHERE l.market_id = m.id AND m.exchange_id = e.id AND e.code = 'nobitex' AND m.type = 'alpha'`,
        [prepared.map((row) => row.symbol), alphaSnapshot.capturedAt.toISOString().slice(0, 10)],
      );
      await applyContractsOn(client, alphaSnapshot.contracts);
      await client.query(
        `INSERT INTO v3.app_setting (key, value, updated_at)
         VALUES ('nobitex_alpha_snapshot', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify({ capturedAt: alphaSnapshot.capturedAt.toISOString(), payload: alphaSnapshot.payload })],
      );
    } else {
      await recomputeStatus(client, prepared);
    }
    if (!alphaSnapshot) await applyNobitexListingDates(client);
    await upsertDaily(client, prepared, runId);
    await insertListingReviews(client, prepared);
    if (!alphaSnapshot) {
      await syncFx(client, book, started);
      await preferDelistings(client);
    }
    await client.query("COMMIT");
    return prepared.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function assetSymbols(client: PoolClient): Promise<Set<string>> {
  const rows = await client.query<{ symbol: string }>("SELECT symbol FROM v3.asset");
  return new Set(rows.rows.map((row) => row.symbol));
}

async function aliasWinners(client: PoolClient): Promise<Map<string, string>> {
  const rows = await client.query<{ alias: string; winner: string }>(`
    SELECT alias.symbol AS alias, r.payload->>'winner' AS winner
    FROM v3.review_item r
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.payload->'aliases', '[]'::jsonb)) AS alias(symbol)
    WHERE r.kind = 'asset_alias' AND r.status = 'resolved' AND COALESCE(r.payload->>'winner', '') <> ''
  `);
  const map = new Map<string, string>();
  for (const [alias, winner] of Object.entries(NEWER_TICKER)) map.set(alias, winner);
  for (const row of rows.rows) map.set(row.alias, row.winner);
  return map;
}

function tickerAsset(
  canonical: string,
  assets: Set<string>,
  aliases: Map<string, string>,
): { symbol: string; create: boolean } | null {
  if (assets.has(canonical)) return { symbol: canonical, create: false };
  const newer = NEWER_TICKER[canonical];
  if (newer && assets.has(newer)) return { symbol: newer, create: false };
  const alias = aliases.get(canonical);
  if (alias && assets.has(alias)) return { symbol: alias, create: false };
  if (alias || newer) return null;
  return { symbol: canonical, create: true };
}

async function nobitexNames(client: PoolClient): Promise<Map<string, string>> {
  const rows = await client.query<{ symbol: string; name: string }>(
    "SELECT upper(symbol) AS symbol, name FROM v3.nobitex_content",
  );
  return new Map(rows.rows.map((row) => [row.symbol, row.name]));
}

async function attachNewTickers(client: PoolClient, rows: Prepared[]): Promise<void> {
  const grouped = new Map<string, { exchange: string; base: string; canonicals: Set<string>; rows: Prepared[] }>();
  for (const row of rows) {
    if (!row.quote.trim()) continue;
    const key = `${row.exchange}\0${row.base}`;
    const group = grouped.get(key) ?? { exchange: row.exchange, base: row.base, canonicals: new Set<string>(), rows: [] };
    group.canonicals.add(row.canonical);
    group.rows.push(row);
    grouped.set(key, group);
  }
  if (!grouped.size) return;
  const existing = await client.query<{ exchange: string; ticker: string }>(
    `SELECT e.name AS exchange, t.ticker
     FROM v3.exchange_ticker t
     JOIN v3.exchange e ON e.id = t.exchange_id
     WHERE (e.name, t.ticker) IN (
       SELECT exchange, ticker FROM unnest($1::text[], $2::text[]) AS row(exchange, ticker)
     )`,
    [[...grouped.values()].map((row) => row.exchange), [...grouped.values()].map((row) => row.base)],
  );
  const have = new Set(existing.rows.map((row) => `${row.exchange}\0${row.ticker}`));
  const assets = await assetSymbols(client);
  const aliases = await aliasWinners(client);
  const nobitex = await nobitexNames(client);
  const create = new Map<string, string>();
  const exchanges: string[] = [];
  const bases: string[] = [];
  const symbols: string[] = [];
  const factors: number[] = [];
  const reviews: Prepared[] = [];
  const kinds: string[] = [];

  for (const group of grouped.values()) {
    if (have.has(`${group.exchange}\0${group.base}`)) continue;
    const canonicals = [...group.canonicals];
    if (canonicals.length !== 1) {
      for (const row of group.rows) {
        reviews.push(row);
        kinds.push("canonical_base_clash");
      }
      continue;
    }
    const canonical = canonicals[0] ?? "";
    const factor = multiplierFor(group.base, canonical);
    const target = tickerAsset(canonical, assets, aliases);
    if (factor == null || !target) {
      for (const row of group.rows) {
        reviews.push(row);
        kinds.push("unknown_multiplier");
      }
      continue;
    }
    if (target.create && !assets.has(target.symbol)) {
      const english = englishText(nobitex.get(target.symbol) ?? "");
      create.set(target.symbol, english || target.symbol);
    }
    exchanges.push(group.exchange);
    bases.push(group.base);
    symbols.push(target.symbol);
    factors.push(factor);
  }

  if (create.size) {
    await client.query(
      `INSERT INTO v3.asset (symbol, name)
       SELECT symbol, name
       FROM unnest($1::text[], $2::text[]) AS row(symbol, name)
       WHERE NOT EXISTS (SELECT 1 FROM v3.asset a WHERE a.symbol = row.symbol)`,
      [[...create.keys()], [...create.values()]],
    );
    for (const symbol of create.keys()) assets.add(symbol);
  }
  if (exchanges.length) {
    await client.query(
      `INSERT INTO v3.exchange_ticker (exchange_id, ticker, asset_id, multiplier)
       SELECT e.id, row.ticker, a.id, row.multiplier
       FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[]) AS row(exchange, ticker, symbol, multiplier)
       JOIN v3.exchange e ON e.name = row.exchange
       JOIN v3.asset a ON a.symbol = row.symbol
       WHERE NOT EXISTS (
         SELECT 1 FROM v3.exchange_ticker t WHERE t.exchange_id = e.id AND t.ticker = row.ticker
       )
         AND (SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol) = 1`,
      [exchanges, bases, symbols, factors],
    );
  }
  await insertPayloadReviews(client, reviews, kinds);
}

async function insertPayloadReviews(client: PoolClient, rows: Prepared[], kinds: string[]): Promise<void> {
  if (!rows.length) return;
  await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
     SELECT kind, 'listing', jsonb_build_object(
       'exchange', exchange, 'market', market, 'symbol', symbol,
       'base', base, 'canonical', canonical, 'quote', quote
     ), NULL
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       AS row(kind, exchange, market, symbol, base, canonical, quote)
     WHERE NOT EXISTS (
       SELECT 1 FROM v3.review_item r
       WHERE r.kind = row.kind
         AND r.payload = jsonb_build_object(
           'exchange', row.exchange, 'market', row.market, 'symbol', row.symbol,
           'base', row.base, 'canonical', row.canonical, 'quote', row.quote
         )
     )`,
    [
      kinds,
      rows.map((row) => row.exchange),
      rows.map((row) => row.market),
      rows.map((row) => row.symbol),
      rows.map((row) => row.base),
      rows.map((row) => row.canonical),
      rows.map((row) => row.quote),
    ],
  );
}

async function upsertListings(client: PoolClient, rows: Prepared[], preserveListingDate = false): Promise<void> {
  const usable = rows.filter((row) => row.quote.trim());
  if (!usable.length) return;
  await client.query(
    `INSERT INTO v3.listing AS l (
       exchange_id, market_id, exchange_ticker_id, quote_ticker, symbol,
       listed_on, listed_on_origin, first_seen_on, last_seen_on,
       status, delisted_on, delisted_origin, max_leverage
     )
     SELECT e.id, m.id, t.id, row.quote, row.symbol,
       COALESCE(row.listing_date::date, row.seen_on::date),
       CASE WHEN row.listing_date IS NOT NULL THEN 'exchange' ELSE 'first_seen' END::v3.date_origin,
       row.seen_on::date, row.seen_on::date,
       'active', NULL, NULL,
       CASE WHEN row.max_leverage > 0 THEN row.max_leverage::numeric ELSE NULL END
     FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::float8[]
     ) AS row(exchange, market, symbol, base, quote, listing_date, seen_on, max_leverage)
     JOIN v3.exchange e ON e.name = row.exchange
     JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = row.market
     JOIN v3.exchange_ticker t ON t.exchange_id = e.id AND t.ticker = row.base
     ON CONFLICT (market_id, symbol) DO UPDATE SET
       exchange_ticker_id = EXCLUDED.exchange_ticker_id,
       quote_ticker = EXCLUDED.quote_ticker,
       first_seen_on = LEAST(l.first_seen_on, EXCLUDED.first_seen_on),
       last_seen_on = GREATEST(l.last_seen_on, EXCLUDED.last_seen_on),
       max_leverage = EXCLUDED.max_leverage,
       listed_on = CASE
         WHEN $9::boolean THEN l.listed_on
         WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL
              AND (EXCLUDED.listed_on IS NULL OR l.listed_on <= EXCLUDED.listed_on) THEN l.listed_on
         ELSE COALESCE(EXCLUDED.listed_on, l.listed_on)
       END,
       listed_on_origin = CASE
         WHEN $9::boolean THEN l.listed_on_origin
         WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL
              AND (EXCLUDED.listed_on IS NULL OR l.listed_on <= EXCLUDED.listed_on) THEN l.listed_on_origin
         ELSE COALESCE(EXCLUDED.listed_on_origin, l.listed_on_origin)
       END,
       updated_at = now()
     WHERE l.exchange_ticker_id IS DISTINCT FROM EXCLUDED.exchange_ticker_id
        OR l.quote_ticker IS DISTINCT FROM EXCLUDED.quote_ticker
        OR l.first_seen_on IS DISTINCT FROM LEAST(l.first_seen_on, EXCLUDED.first_seen_on)
        OR l.last_seen_on IS DISTINCT FROM GREATEST(l.last_seen_on, EXCLUDED.last_seen_on)
        OR l.max_leverage IS DISTINCT FROM EXCLUDED.max_leverage
        OR l.listed_on IS DISTINCT FROM (
          CASE
            WHEN $9::boolean THEN l.listed_on
            WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL
                 AND (EXCLUDED.listed_on IS NULL OR l.listed_on <= EXCLUDED.listed_on) THEN l.listed_on
            ELSE COALESCE(EXCLUDED.listed_on, l.listed_on)
          END
        )
        OR l.listed_on_origin IS DISTINCT FROM (
          CASE
            WHEN $9::boolean THEN l.listed_on_origin
            WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL
                 AND (EXCLUDED.listed_on IS NULL OR l.listed_on <= EXCLUDED.listed_on) THEN l.listed_on_origin
            ELSE COALESCE(EXCLUDED.listed_on_origin, l.listed_on_origin)
          END
        )`,
    [
      usable.map((row) => row.exchange),
      usable.map((row) => row.market),
      usable.map((row) => row.symbol),
      usable.map((row) => row.base),
      usable.map((row) => row.quote),
      usable.map((row) => row.listingDate),
      usable.map((row) => row.seenOn),
      usable.map((row) => row.maxLeverage),
      preserveListingDate,
    ],
  );
}

async function recomputeStatus(client: PoolClient, rows: Prepared[]): Promise<void> {
  const markets = new Map<string, { exchange: string; market: string }>();
  for (const row of rows) {
    if (!row.quote.trim()) continue;
    markets.set(`${row.exchange}\0${row.market}`, { exchange: row.exchange, market: row.market });
  }
  const touched = [...markets.values()];
  if (!touched.length) return;
  await client.query(
    `WITH touched AS (
       SELECT m.id AS market_id
       FROM unnest($1::text[], $2::text[]) AS row(exchange, market)
       JOIN v3.exchange e ON e.name = row.exchange
       JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = row.market
     ),
     bounds AS (
       SELECT l.market_id, MAX(l.last_seen_on) AS market_max
       FROM v3.listing l
       JOIN touched ON touched.market_id = l.market_id
       GROUP BY l.market_id
     ),
     dates AS (
       SELECT DISTINCT l.market_id, l.last_seen_on
       FROM v3.listing l
       JOIN touched ON touched.market_id = l.market_id
     ),
     next_seen AS (
       SELECT market_id, last_seen_on,
              LEAD(last_seen_on) OVER (PARTITION BY market_id ORDER BY last_seen_on) AS nxt
       FROM dates
     )
     UPDATE v3.listing l
     SET status = CASE WHEN l.last_seen_on = bounds.market_max THEN 'active' ELSE 'delisted' END::v3.listing_status,
         delisted_on = CASE
           WHEN l.last_seen_on = bounds.market_max THEN NULL
           WHEN l.delisted_origin = 'announcement' AND l.delisted_on IS NOT NULL THEN l.delisted_on
           ELSE COALESCE(next_seen.nxt, l.last_seen_on + 1)
         END,
         delisted_origin = CASE
           WHEN l.last_seen_on = bounds.market_max THEN NULL
           WHEN l.delisted_origin = 'announcement' THEN 'announcement'::v3.delist_origin
           ELSE 'disappeared'::v3.delist_origin
         END,
         updated_at = now()
     FROM bounds
     JOIN next_seen ON next_seen.market_id = bounds.market_id
     WHERE l.market_id = bounds.market_id
       AND next_seen.last_seen_on = l.last_seen_on
       AND (
         l.status IS DISTINCT FROM (CASE WHEN l.last_seen_on = bounds.market_max THEN 'active' ELSE 'delisted' END)::v3.listing_status
         OR l.delisted_on IS DISTINCT FROM (
           CASE
             WHEN l.last_seen_on = bounds.market_max THEN NULL
             WHEN l.delisted_origin = 'announcement' AND l.delisted_on IS NOT NULL THEN l.delisted_on
             ELSE COALESCE(next_seen.nxt, l.last_seen_on + 1)
           END
         )
         OR l.delisted_origin IS DISTINCT FROM (
           CASE
             WHEN l.last_seen_on = bounds.market_max THEN NULL
             WHEN l.delisted_origin = 'announcement' THEN 'announcement'::v3.delist_origin
             ELSE 'disappeared'::v3.delist_origin
           END
         )
       )`,
    [touched.map((row) => row.exchange), touched.map((row) => row.market)],
  );
}

async function applyNobitexListingDates(client: PoolClient): Promise<void> {
  const count = await client.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM v3.nobitex_content");
  if (Number(count.rows[0]?.n ?? 0) === 0) return;
  await client.query(`
    WITH content AS (
      SELECT upper(symbol) AS ticker,
        (listing_at AT TIME ZONE 'Asia/Tehran')::date AS listed_on
      FROM v3.nobitex_content
      WHERE listing_at IS NOT NULL AND lower(symbol) <> 'rls'
    )
    UPDATE v3.listing l
    SET listed_on = content.listed_on,
        listed_on_origin = 'exchange_api',
        updated_at = now()
    FROM content, v3.exchange e, v3.exchange_ticker t
    WHERE e.code = 'nobitex'
      AND l.exchange_id = e.id
      AND l.market_id NOT IN (SELECT id FROM v3.market WHERE type = 'alpha')
      AND t.id = l.exchange_ticker_id
      AND t.exchange_id = e.id
      AND content.ticker = upper(t.ticker)
      AND (
        l.listed_on IS NULL
        OR content.listed_on < l.listed_on
        OR (l.listed_on_origin = 'first_seen' AND content.listed_on <= l.first_seen_on)
      )
  `);
}

async function upsertDaily(client: PoolClient, rows: Prepared[], runId: string): Promise<void> {
  const usable = rows.filter((row) => row.quote.trim());
  if (!usable.length) return;
  await client.query(
    `INSERT INTO v3.listing_daily AS daily (listing_id, day, volume_quote, volume_usd, run_id)
     SELECT l.id, row.seen_on::date,
       CASE WHEN row.volume_quote IS NULL OR row.volume_quote < 0 THEN NULL ELSE row.volume_quote::numeric END,
       CASE WHEN row.volume_usd IS NULL OR row.volume_usd < 0 THEN NULL ELSE row.volume_usd::numeric END,
       $9::bigint
     FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::float8[], $7::float8[], $8::text[]
     ) AS row(exchange, market, symbol, quote, base, volume_quote, volume_usd, seen_on)
     JOIN v3.exchange e ON e.name = row.exchange
     JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = row.market
     JOIN v3.listing l ON l.market_id = m.id AND l.symbol = row.symbol
     ON CONFLICT (listing_id, day) DO UPDATE SET
       volume_quote = EXCLUDED.volume_quote,
       volume_usd = EXCLUDED.volume_usd,
       run_id = EXCLUDED.run_id
     WHERE daily.volume_quote IS DISTINCT FROM EXCLUDED.volume_quote
        OR daily.volume_usd IS DISTINCT FROM EXCLUDED.volume_usd
        OR daily.run_id IS DISTINCT FROM EXCLUDED.run_id`,
    [
      usable.map((row) => row.exchange),
      usable.map((row) => row.market),
      usable.map((row) => row.symbol),
      usable.map((row) => row.quote),
      usable.map((row) => row.base),
      usable.map((row) => row.volumeQuote),
      usable.map((row) => row.volumeUsd),
      usable.map((row) => row.seenOn),
      runId,
    ],
  );
  const negative = usable.filter((row) => (row.volumeQuote != null && row.volumeQuote < 0) || (row.volumeUsd != null && row.volumeUsd < 0));
  if (!negative.length) return;
  await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
     SELECT 'negative_volume', 'listing_daily', l.id,
       jsonb_build_object(
         'exchange', row.exchange, 'market', row.market, 'symbol', row.symbol, 'day', row.seen_on,
         'volume_quote', row.volume_quote, 'volume_usd', row.volume_usd
       ),
       'negative volume stored null'
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[])
       AS row(exchange, market, symbol, seen_on, volume_quote, volume_usd)
     JOIN v3.exchange e ON e.name = row.exchange
     JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = row.market
     JOIN v3.listing l ON l.market_id = m.id AND l.symbol = row.symbol
     WHERE NOT EXISTS (
       SELECT 1 FROM v3.review_item r
       WHERE r.kind = 'negative_volume' AND r.subject_id = l.id AND r.payload->>'day' = row.seen_on
     )`,
    [
      negative.map((row) => row.exchange),
      negative.map((row) => row.market),
      negative.map((row) => row.symbol),
      negative.map((row) => row.seenOn),
      negative.map((row) => row.volumeQuote),
      negative.map((row) => row.volumeUsd),
    ],
  );
}

async function insertListingReviews(client: PoolClient, rows: Prepared[]): Promise<void> {
  if (!rows.length) return;
  await client.query(
    `WITH incoming AS (
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::float8[])
         AS row(exchange, market, symbol, base, canonical, quote, max_leverage)
     ),
     flagged AS (
       SELECT
         CASE
           WHEN e.id IS NULL THEN 'unknown_exchange'
           WHEN m.id IS NULL THEN 'unknown_market'
           WHEN btrim(row.quote) = '' THEN 'empty_quote'
           ELSE NULL
         END AS kind,
         jsonb_build_object(
           'exchange', row.exchange, 'market', row.market, 'symbol', row.symbol,
           'base', row.base, 'canonical', row.canonical, 'quote', row.quote
         ) AS payload
       FROM incoming row
       LEFT JOIN v3.exchange e ON e.name = row.exchange
       LEFT JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = row.market
     )
     INSERT INTO v3.review_item (kind, subject_table, payload, detail)
     SELECT kind, 'listing', payload, NULL
     FROM flagged
     WHERE kind IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = flagged.kind AND r.payload = flagged.payload
       )`,
    [
      rows.map((row) => row.exchange),
      rows.map((row) => row.market),
      rows.map((row) => row.symbol),
      rows.map((row) => row.base),
      rows.map((row) => row.canonical),
      rows.map((row) => row.quote),
      rows.map((row) => row.maxLeverage),
    ],
  );
  await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
     SELECT 'nonpositive_leverage', 'listing',
       jsonb_build_object('exchange', row.exchange, 'market', row.market, 'symbol', row.symbol, 'max_leverage', row.max_leverage),
       'stored null'
     FROM unnest($1::text[], $2::text[], $3::text[], $4::float8[]) AS row(exchange, market, symbol, max_leverage)
     WHERE row.max_leverage <= 0
       AND NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = 'nonpositive_leverage'
           AND r.payload->>'exchange' = row.exchange
           AND r.payload->>'market' = row.market
           AND r.payload->>'symbol' = row.symbol
       )`,
    [
      rows.map((row) => row.exchange),
      rows.map((row) => row.market),
      rows.map((row) => row.symbol),
      rows.map((row) => row.maxLeverage),
    ],
  );
}

async function syncFx(client: PoolClient, book: PriceBook, updatedAt: Date): Promise<void> {
  const entries: Array<{ key: string; value: string }> = [];
  const rial = numText(book.rialPerUsdt);
  const toman = numText(book.tomanPerUsdt);
  if (rial) entries.push({ key: "rial_per_usdt", value: JSON.stringify(Number(rial)) });
  if (toman) entries.push({ key: "toman_per_usdt", value: JSON.stringify(Number(toman)) });
  const notes = book.notes.join(" | ");
  if (notes) entries.push({ key: "price_notes", value: JSON.stringify(notes) });
  if (!entries.length) return;
  await client.query(
    `INSERT INTO v3.app_setting AS setting (key, value, updated_at)
     SELECT key, value::jsonb, $3
     FROM unnest($1::text[], $2::text[]) AS row(key, value)
     ON CONFLICT (key) DO UPDATE
     SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
     WHERE setting.value IS DISTINCT FROM EXCLUDED.value`,
    [entries.map((row) => row.key), entries.map((row) => row.value), updatedAt],
  );
}
