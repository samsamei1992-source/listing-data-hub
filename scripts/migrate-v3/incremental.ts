import type { Pool, PoolClient } from "pg";

import { englishText } from "../../lib/alpha/fa-generate";
import { isNativeAsset } from "../../lib/collector/chains";
import {
  applyNobitexListingDates,
  capturePublicCounts,
  preferDelistings,
  publicCountsUnchanged,
  syncContractDecimals,
} from "./backfill";
import { CHAINS, KNOWN_CONTRACT_SOURCES, multiplierFor, NEWER_TICKER, placeholderPattern } from "./rules";

export type RefreshScope = "listings" | "networks" | "announcements" | "decimals";

export type IncrementalCounts = {
  listings: number;
  listingDaily: number;
  assets: number;
  tickers: number;
  contracts: number;
  announcements: number;
  reviews: number;
  decimals: number;
  sources: number;
};

const SCOPE_ORDER: RefreshScope[] = ["listings", "networks", "decimals", "announcements"];

export async function refreshV3Incremental(pool: Pool, scopes: RefreshScope[]): Promise<{ ms: number; counts: IncrementalCounts }> {
  const wanted = new Set(scopes);
  if (!wanted.size) throw new Error("v3 refresh needs a scope");
  const client = await pool.connect();
  const started = Date.now();
  const counts = emptyCounts();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 0");
    await requireV3(client);
    const before = await capturePublicCounts(client);
    if (wanted.has("listings")) await refreshListings(client, counts);
    if (wanted.has("networks")) await refreshNetworks(client, counts);
    if (wanted.has("decimals")) counts.decimals += await syncContractDecimals(client);
    if (wanted.has("announcements")) await refreshAnnouncements(client, counts);
    if (wanted.has("listings") || wanted.has("announcements")) await preferDelistings(client, { summary: false });
    if (wanted.has("decimals")) counts.reviews += await insertDecimalDisagreements(client);
    const after = await capturePublicCounts(client);
    if (!publicCountsUnchanged(before, after)) {
      throw new Error("public table counts changed during the v3 refresh");
    }
    await client.query("COMMIT");
    return { ms: Date.now() - started, counts };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function orderedScopes(scopes: RefreshScope[]): RefreshScope[] {
  const wanted = new Set(scopes);
  return SCOPE_ORDER.filter((scope) => wanted.has(scope));
}

function emptyCounts(): IncrementalCounts {
  return {
    listings: 0,
    listingDaily: 0,
    assets: 0,
    tickers: 0,
    contracts: 0,
    announcements: 0,
    reviews: 0,
    decimals: 0,
    sources: 0,
  };
}

async function requireV3(client: PoolClient): Promise<void> {
  const found = await client.query<{ listing: string | null; exchanges: number }>(`
    SELECT to_regclass('v3.listing')::text AS listing,
           CASE WHEN to_regclass('v3.exchange') IS NULL THEN 0
                ELSE (SELECT COUNT(*)::int FROM v3.exchange) END AS exchanges
  `);
  if (!found.rows[0]?.listing || !found.rows[0].exchanges) {
    throw new Error("schema v3 is not loaded; run npm run db:migrate-v3 before the cron refresh");
  }
}

async function refreshListings(client: PoolClient, counts: IncrementalCounts): Promise<void> {
  await attachNewTickers(client, counts);
  counts.listings += await upsertListings(client);
  await applyNobitexListingDates(client);
  await copyListingRuns(client);
  counts.listingDaily += await upsertListingDaily(client);
  counts.reviews += await insertListingReviews(client);
  await syncFxSettings(client);
}

async function attachNewTickers(client: PoolClient, counts: IncrementalCounts): Promise<void> {
  const missing = await client.query<{ exchange: string; base: string; canonicals: string[] }>(`
    SELECT i.exchange, i.base, array_agg(DISTINCT i.canonical ORDER BY i.canonical) AS canonicals
    FROM public.instruments i
    JOIN v3.exchange e ON e.name = i.exchange
    WHERE btrim(i.quote) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM v3.exchange_ticker t
        WHERE t.exchange_id = e.id AND t.ticker = i.base
      )
    GROUP BY i.exchange, i.base
  `);
  if (!missing.rows.length) return;

  const assets = await assetSymbols(client);
  const aliases = await aliasWinners(client);
  const nobitex = await nobitexNames(client);
  const create = new Map<string, string>();
  const exchanges: string[] = [];
  const bases: string[] = [];
  const symbols: string[] = [];
  const factors: number[] = [];
  const blockedExchange: string[] = [];
  const blockedBase: string[] = [];
  const blockedKind: string[] = [];

  for (const row of missing.rows) {
    const canonicals = row.canonicals;
    if (canonicals.length !== 1) {
      blockedExchange.push(row.exchange);
      blockedBase.push(row.base);
      blockedKind.push("canonical_base_clash");
      continue;
    }
    const canonical = canonicals[0] ?? "";
    const factor = multiplierFor(row.base, canonical);
    const target = tickerAsset(canonical, assets, aliases);
    if (factor == null || !target) {
      blockedExchange.push(row.exchange);
      blockedBase.push(row.base);
      blockedKind.push("unknown_multiplier");
      continue;
    }
    if (target.create && !assets.has(target.symbol)) {
      create.set(target.symbol, assetName(target.symbol, nobitex));
    }
    exchanges.push(row.exchange);
    bases.push(row.base);
    symbols.push(target.symbol);
    factors.push(factor);
  }

  if (create.size) {
    const inserted = await client.query(
      `INSERT INTO v3.asset (symbol, name)
       SELECT symbol, name
       FROM unnest($1::text[], $2::text[]) AS row(symbol, name)
       WHERE NOT EXISTS (SELECT 1 FROM v3.asset a WHERE a.symbol = row.symbol)
       RETURNING symbol`,
      [[...create.keys()], [...create.values()]],
    );
    counts.assets += inserted.rowCount ?? 0;
    for (const row of inserted.rows as Array<{ symbol: string }>) assets.add(row.symbol);
  }

  if (exchanges.length) {
    const inserted = await client.query(
      `INSERT INTO v3.exchange_ticker (exchange_id, ticker, asset_id, multiplier)
       SELECT e.id, row.ticker, a.id, row.multiplier
       FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[]) AS row(exchange, ticker, symbol, multiplier)
       JOIN v3.exchange e ON e.name = row.exchange
       JOIN v3.asset a ON a.symbol = row.symbol
       WHERE NOT EXISTS (
         SELECT 1 FROM v3.exchange_ticker t WHERE t.exchange_id = e.id AND t.ticker = row.ticker
       )
         AND (
           SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol
         ) = 1
       RETURNING 1`,
      [exchanges, bases, symbols, factors],
    );
    counts.tickers += inserted.rowCount ?? 0;
  }

  if (blockedExchange.length) {
    const inserted = await client.query(
      `WITH blocked AS (
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) AS row(exchange, base, kind)
       )
       INSERT INTO v3.review_item (kind, subject_table, payload, detail)
       SELECT b.kind, 'listing', jsonb_build_object(
         'exchange', i.exchange, 'market', i.market, 'symbol', i.symbol,
         'base', i.base, 'canonical', i.canonical, 'quote', i.quote
       ), NULL
       FROM public.instruments i
       JOIN blocked b ON b.exchange = i.exchange AND b.base = i.base
       WHERE btrim(i.quote) <> ''
         AND NOT EXISTS (
           SELECT 1 FROM v3.review_item r
           WHERE r.kind = b.kind
             AND r.subject_table = 'listing'
             AND r.payload = jsonb_build_object(
               'exchange', i.exchange, 'market', i.market, 'symbol', i.symbol,
               'base', i.base, 'canonical', i.canonical, 'quote', i.quote
             )
         )`,
      [blockedExchange, blockedBase, blockedKind],
    );
    counts.reviews += inserted.rowCount ?? 0;
  }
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

function assetName(symbol: string, nobitex: Map<string, string>): string {
  const english = englishText(nobitex.get(symbol) ?? "");
  return english || symbol;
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

async function nobitexNames(client: PoolClient): Promise<Map<string, string>> {
  const present = await client.query<{ name: string | null }>("SELECT to_regclass('public.nobitex_content')::text AS name");
  if (!present.rows[0]?.name) return new Map();
  const rows = await client.query<{ symbol: string; name: string }>(
    "SELECT upper(symbol) AS symbol, name FROM public.nobitex_content",
  );
  return new Map(rows.rows.map((row) => [row.symbol, row.name]));
}

async function upsertListings(client: PoolClient): Promise<number> {
  const updated = await client.query(`
    INSERT INTO v3.listing AS l (
      exchange_id, market_id, exchange_ticker_id, quote_ticker, symbol,
      listed_on, listed_on_origin, first_seen_on, last_seen_on,
      status, delisted_on, delisted_origin, max_leverage
    )
    WITH scoped AS (
      SELECT i.*, e.id AS exchange_id, m.id AS market_id, t.id AS exchange_ticker_id
      FROM public.instruments i
      JOIN v3.exchange e ON e.name = i.exchange
      JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
      JOIN v3.exchange_ticker t ON t.exchange_id = e.id AND t.ticker = i.base
      WHERE btrim(i.quote) <> ''
    ),
    blended AS (
      SELECT scoped.*,
        CASE WHEN presence.base IS NULL THEN scoped.first_seen ELSE LEAST(scoped.first_seen, presence.first_seen) END AS first_seen_on,
        CASE WHEN presence.base IS NULL THEN scoped.last_seen ELSE GREATEST(scoped.last_seen, presence.last_seen) END AS last_seen_on,
        CASE
          WHEN presence.base IS NULL THEN scoped.exchange_listing_date
          ELSE COALESCE(LEAST(scoped.exchange_listing_date, presence.exchange_listing_date), scoped.exchange_listing_date, presence.exchange_listing_date)
        END AS exchange_date
      FROM scoped
      LEFT JOIN public.presence presence
        ON presence.exchange = scoped.exchange
       AND presence.market = scoped.market
       AND presence.base = scoped.base
       AND presence.canonical = scoped.canonical
    ),
    ready AS (
      SELECT blended.*, MAX(last_seen_on) OVER (PARTITION BY market_id) AS market_max
      FROM blended
    ),
    dates AS (
      SELECT DISTINCT market_id, last_seen_on FROM ready
    ),
    next_seen AS (
      SELECT market_id, last_seen_on,
             LEAD(last_seen_on) OVER (PARTITION BY market_id ORDER BY last_seen_on) AS nxt
      FROM dates
    ),
    final AS (
      SELECT ready.*,
        CASE
          WHEN ready.last_seen_on = ready.market_max THEN NULL
          ELSE COALESCE(next_seen.nxt, ready.last_seen_on + 1)
        END AS delisted_on,
        CASE WHEN ready.exchange_date IS NOT NULL THEN ready.exchange_date ELSE ready.first_seen_on END AS listed_on,
        CASE WHEN ready.exchange_date IS NOT NULL THEN 'exchange' ELSE 'first_seen' END AS listed_origin
      FROM ready
      LEFT JOIN next_seen ON next_seen.market_id = ready.market_id AND next_seen.last_seen_on = ready.last_seen_on
    )
    SELECT exchange_id, market_id, exchange_ticker_id, quote, symbol,
      listed_on, listed_origin::v3.date_origin, first_seen_on, last_seen_on,
      CASE WHEN delisted_on IS NULL THEN 'active' ELSE 'delisted' END::v3.listing_status,
      delisted_on,
      CASE WHEN delisted_on IS NULL THEN NULL ELSE 'disappeared' END::v3.delist_origin,
      CASE WHEN max_leverage > 0 THEN max_leverage::numeric ELSE NULL END
    FROM final
    ON CONFLICT (market_id, symbol) DO UPDATE SET
      exchange_ticker_id = EXCLUDED.exchange_ticker_id,
      quote_ticker = EXCLUDED.quote_ticker,
      first_seen_on = LEAST(l.first_seen_on, EXCLUDED.first_seen_on, EXCLUDED.last_seen_on),
      last_seen_on = EXCLUDED.last_seen_on,
      max_leverage = EXCLUDED.max_leverage,
      listed_on = CASE
        WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL AND l.listed_on <= EXCLUDED.listed_on THEN l.listed_on
        ELSE EXCLUDED.listed_on
      END,
      listed_on_origin = CASE
        WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL AND l.listed_on <= EXCLUDED.listed_on THEN l.listed_on_origin
        ELSE EXCLUDED.listed_on_origin
      END,
      status = CASE WHEN EXCLUDED.delisted_on IS NULL THEN 'active'::v3.listing_status ELSE 'delisted'::v3.listing_status END,
      delisted_on = CASE
        WHEN EXCLUDED.delisted_on IS NULL THEN NULL
        WHEN l.delisted_origin = 'announcement' AND l.delisted_on IS NOT NULL THEN l.delisted_on
        ELSE EXCLUDED.delisted_on
      END,
      delisted_origin = CASE
        WHEN EXCLUDED.delisted_on IS NULL THEN NULL
        WHEN l.delisted_origin = 'announcement' THEN 'announcement'::v3.delist_origin
        ELSE 'disappeared'::v3.delist_origin
      END,
      updated_at = now()
    WHERE l.exchange_ticker_id IS DISTINCT FROM EXCLUDED.exchange_ticker_id
       OR l.quote_ticker IS DISTINCT FROM EXCLUDED.quote_ticker
       OR l.first_seen_on IS DISTINCT FROM LEAST(l.first_seen_on, EXCLUDED.first_seen_on, EXCLUDED.last_seen_on)
       OR l.last_seen_on IS DISTINCT FROM EXCLUDED.last_seen_on
       OR l.max_leverage IS DISTINCT FROM EXCLUDED.max_leverage
       OR l.listed_on IS DISTINCT FROM (
         CASE
           WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL AND l.listed_on <= EXCLUDED.listed_on THEN l.listed_on
           ELSE EXCLUDED.listed_on
         END
       )
       OR l.listed_on_origin IS DISTINCT FROM (
         CASE
           WHEN l.listed_on_origin = 'exchange_api' AND l.listed_on IS NOT NULL AND l.listed_on <= EXCLUDED.listed_on THEN l.listed_on_origin
           ELSE EXCLUDED.listed_on_origin
         END
       )
       OR l.status IS DISTINCT FROM (
         CASE WHEN EXCLUDED.delisted_on IS NULL THEN 'active'::v3.listing_status ELSE 'delisted'::v3.listing_status END
       )
       OR l.delisted_on IS DISTINCT FROM (
         CASE
           WHEN EXCLUDED.delisted_on IS NULL THEN NULL
           WHEN l.delisted_origin = 'announcement' AND l.delisted_on IS NOT NULL THEN l.delisted_on
           ELSE EXCLUDED.delisted_on
         END
       )
       OR l.delisted_origin IS DISTINCT FROM (
         CASE
           WHEN EXCLUDED.delisted_on IS NULL THEN NULL
           WHEN l.delisted_origin = 'announcement' THEN 'announcement'::v3.delist_origin
           ELSE 'disappeared'::v3.delist_origin
         END
       )
  `);
  return updated.rowCount ?? 0;
}

async function copyListingRuns(client: PoolClient): Promise<void> {
  await client.query(`
    INSERT INTO v3.run AS run (id, job, status, started_at, finished_at)
    OVERRIDING SYSTEM VALUE
    SELECT id, 'listings',
      CASE
        WHEN finished_at IS NULL THEN 'running'
        WHEN ok_sources > 0 AND failed_sources > 0 THEN 'partial'
        WHEN failed_sources > 0 AND ok_sources = 0 THEN 'failed'
        ELSE 'ok'
      END::v3.run_status,
      started_at, finished_at
    FROM public.runs
    WHERE kind = 'collect'
      AND started_at IN (
        SELECT s.fetched_at FROM public.snapshots s
        WHERE s.snapshot_date = (SELECT MAX(snapshot_date) FROM public.snapshots)
      )
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      finished_at = EXCLUDED.finished_at
    WHERE run.status IS DISTINCT FROM EXCLUDED.status
       OR run.finished_at IS DISTINCT FROM EXCLUDED.finished_at
  `);
  await client.query(`
    SELECT setval(
      pg_get_serial_sequence('v3.run', 'id'),
      GREATEST(COALESCE((SELECT MAX(id) FROM v3.run), 1), 1),
      (SELECT MAX(id) FROM v3.run) IS NOT NULL
    )
  `);
}

async function upsertListingDaily(client: PoolClient): Promise<number> {
  const today = await client.query(`
    WITH today AS (
      SELECT MAX(snapshot_date) AS day FROM public.snapshots
    ),
    run_match AS (
      SELECT started_at, MIN(id) AS id
      FROM v3.run
      WHERE job = 'listings'
      GROUP BY started_at
      HAVING COUNT(*) = 1
    ),
    upserted AS (
      INSERT INTO v3.listing_daily AS daily (listing_id, day, volume_quote, volume_usd, run_id)
      SELECT l.id, s.snapshot_date,
        CASE WHEN s.volume_quote IS NULL OR s.volume_quote < 0 THEN NULL ELSE s.volume_quote::numeric END,
        CASE WHEN s.volume_usd IS NULL OR s.volume_usd < 0 THEN NULL ELSE s.volume_usd::numeric END,
        run_match.id
      FROM public.snapshots s
      JOIN today ON s.snapshot_date = today.day
      JOIN v3.exchange e ON e.name = s.exchange
      JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = s.market
      JOIN v3.listing l ON l.market_id = m.id AND l.symbol = s.symbol
      LEFT JOIN run_match ON run_match.started_at = s.fetched_at
      ON CONFLICT (listing_id, day) DO UPDATE SET
        volume_quote = EXCLUDED.volume_quote,
        volume_usd = EXCLUDED.volume_usd,
        run_id = COALESCE(EXCLUDED.run_id, daily.run_id)
      WHERE daily.volume_quote IS DISTINCT FROM EXCLUDED.volume_quote
         OR daily.volume_usd IS DISTINCT FROM EXCLUDED.volume_usd
         OR (EXCLUDED.run_id IS NOT NULL AND daily.run_id IS DISTINCT FROM EXCLUDED.run_id)
      RETURNING 1
    )
    SELECT COUNT(*)::int AS n FROM upserted
  `);
  const fallback = await client.query(`
    INSERT INTO v3.listing_daily (listing_id, day, volume_quote, volume_usd, run_id)
    SELECT l.id, l.last_seen_on,
      CASE WHEN i.volume_quote IS NULL OR i.volume_quote < 0 THEN NULL ELSE i.volume_quote::numeric END,
      CASE WHEN i.volume_usd IS NULL OR i.volume_usd < 0 THEN NULL ELSE i.volume_usd::numeric END,
      NULL
    FROM v3.listing l
    JOIN v3.market m ON m.id = l.market_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN public.instruments i ON i.exchange = e.name AND i.market = m.type::text AND i.symbol = l.symbol
    WHERE l.last_seen_on = (SELECT MAX(snapshot_date) FROM public.snapshots)
      AND NOT EXISTS (
        SELECT 1 FROM v3.listing_daily d WHERE d.listing_id = l.id AND d.day = l.last_seen_on
      )
  `);
  return (today.rows[0]?.n ?? 0) + (fallback.rowCount ?? 0);
}

async function insertListingReviews(client: PoolClient): Promise<number> {
  const structural = await client.query(`
    WITH flagged AS (
      SELECT
        CASE
          WHEN e.id IS NULL THEN 'unknown_exchange'
          WHEN m.id IS NULL THEN 'unknown_market'
          WHEN btrim(i.quote) = '' THEN 'empty_quote'
          ELSE NULL
        END AS kind,
        jsonb_build_object(
          'exchange', i.exchange, 'market', i.market, 'symbol', i.symbol,
          'base', i.base, 'canonical', i.canonical, 'quote', i.quote
        ) AS payload
      FROM public.instruments i
      LEFT JOIN v3.exchange e ON e.name = i.exchange
      LEFT JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
    )
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT kind, 'listing', payload, NULL
    FROM flagged
    WHERE kind IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = flagged.kind AND r.payload = flagged.payload
      )
  `);
  const variants = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'ticker_case_variant', 'exchange_ticker', jsonb_build_object(
      'exchange', i.exchange, 'base', i.base, 'canonical', i.canonical, 'symbol', i.symbol
    ), 'case variants were not folded'
    FROM public.instruments i
    JOIN v3.exchange e ON e.name = i.exchange
    JOIN v3.exchange_ticker t ON t.exchange_id = e.id AND t.ticker = i.base
    WHERE btrim(i.quote) <> ''
      AND EXISTS (
        SELECT 1 FROM public.instruments other
        WHERE other.exchange = i.exchange AND upper(other.base) = upper(i.base) AND other.base <> i.base
      )
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'ticker_case_variant'
          AND r.payload->>'exchange' = i.exchange
          AND r.payload->>'base' = i.base
          AND r.payload->>'symbol' = i.symbol
      )
  `);
  const leverage = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'nonpositive_leverage', 'listing',
      jsonb_build_object('exchange', i.exchange, 'market', i.market, 'symbol', i.symbol, 'max_leverage', i.max_leverage),
      'stored null'
    FROM public.instruments i
    JOIN v3.exchange e ON e.name = i.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = i.symbol
    WHERE i.max_leverage <= 0
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'nonpositive_leverage'
          AND r.payload->>'exchange' = i.exchange
          AND r.payload->>'market' = i.market
          AND r.payload->>'symbol' = i.symbol
      )
  `);
  const volume = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
    SELECT 'negative_volume', 'listing_daily', l.id,
      jsonb_build_object(
        'exchange', s.exchange, 'market', s.market, 'symbol', s.symbol, 'day', s.snapshot_date,
        'volume_quote', s.volume_quote, 'volume_usd', s.volume_usd
      ),
      'negative volume stored null'
    FROM public.snapshots s
    JOIN v3.exchange e ON e.name = s.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = s.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = s.symbol
    WHERE s.snapshot_date = (SELECT MAX(snapshot_date) FROM public.snapshots)
      AND (s.volume_quote < 0 OR s.volume_usd < 0)
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'negative_volume' AND r.subject_id = l.id
          AND r.payload->>'day' = s.snapshot_date::text
      )
  `);
  const orphans = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
    SELECT 'orphan_presence', 'listing',
      jsonb_build_object('exchange', p.exchange, 'market', p.market, 'base', p.base, 'canonical', p.canonical),
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures'
        THEN '2026-10-09 Bitunix futures parse truncated the base; the instrument row is kept'
        ELSE 'no instrument for this exchange, market, and base'
      END,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN 'resolved' ELSE 'open' END::v3.review_status,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN 'instrument parse kept' ELSE NULL END,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN now() ELSE NULL END
    FROM public.presence p
    WHERE NOT EXISTS (
      SELECT 1 FROM public.instruments i
      WHERE i.exchange = p.exchange AND i.market = p.market AND i.base = p.base
    )
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'orphan_presence'
          AND r.payload->>'exchange' = p.exchange
          AND r.payload->>'market' = p.market
          AND r.payload->>'base' = p.base
      )
  `);
  return [structural, variants, leverage, volume, orphans].reduce((sum, result) => sum + (result.rowCount ?? 0), 0);
}

async function syncFxSettings(client: PoolClient): Promise<void> {
  await client.query(`
    INSERT INTO v3.app_setting AS setting (key, value, updated_at)
    SELECT key,
      CASE
        WHEN key IN ('rial_per_usdt', 'toman_per_usdt') AND value ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN to_jsonb(value::numeric)
        ELSE to_jsonb(value)
      END,
      updated_at
    FROM public.meta
    WHERE key IN ('rial_per_usdt', 'toman_per_usdt', 'price_notes')
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
    WHERE setting.value IS DISTINCT FROM EXCLUDED.value
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'fx_not_numeric', 'app_setting', jsonb_build_object('key', key, 'value', value), 'stored as a JSON string'
    FROM public.meta
    WHERE key IN ('rial_per_usdt', 'toman_per_usdt')
      AND value !~ '^-?[0-9]+(\\.[0-9]+)?$'
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'fx_not_numeric' AND r.payload->>'key' = public.meta.key
      )
  `);
}

type ContractCandidate = {
  canonical: string;
  chain_id: string;
  chain_name: string;
  address: string | null;
  source: string;
  ambiguous: boolean;
  updated_at: Date;
};

async function refreshNetworks(client: PoolClient, counts: IncrementalCounts): Promise<void> {
  const displays = displayPairs();
  counts.reviews += await insertPlaceholderReviews(client);
  counts.reviews += await insertUnknownChainReviews(client, displays.names);
  const fresh = await client.query<ContractCandidate>(
    `WITH display AS (
       SELECT * FROM unnest($1::text[], $2::text[]) AS row(name, chain_id)
     )
     SELECT tc.canonical, display.chain_id, display.name AS chain_name,
            NULLIF(tc.contract_address, '') AS address,
            tc.source, tc.ambiguous, tc.updated_at
     FROM public.token_contracts tc
     JOIN display ON display.name = tc.chain
     WHERE tc.contract_address !~* '^invalid-'
       AND NOT EXISTS (
         SELECT 1 FROM v3.asset_contract c
         WHERE c.chain_id = display.chain_id
           AND c.address IS NOT DISTINCT FROM NULLIF(tc.contract_address, '')
       )
       AND NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = 'shared_contract' AND r.status = 'open'
           AND r.payload->>'chainId' = display.chain_id
           AND r.payload->>'address' IS NOT DISTINCT FROM NULLIF(tc.contract_address, '')
       )`,
    [displays.names, displays.ids],
  );
  if (fresh.rows.length) counts.sources += await insertNewContracts(client, fresh.rows, counts);
}

function displayPairs(): { names: string[]; ids: string[] } {
  return {
    names: CHAINS.flatMap((chain) => chain.displays),
    ids: CHAINS.flatMap((chain) => chain.displays.map(() => chain.id)),
  };
}

async function insertPlaceholderReviews(client: PoolClient): Promise<number> {
  const rows = await client.query<{ address: string }>(
    "SELECT contract_address AS address FROM public.token_contracts WHERE contract_address ~* '^invalid-'",
  );
  const grouped = new Map<string, number>();
  for (const row of rows.rows) {
    const pattern = placeholderPattern(row.address);
    grouped.set(pattern, (grouped.get(pattern) ?? 0) + 1);
  }
  let inserted = 0;
  for (const [pattern, count] of grouped) {
    const result = await client.query(
      `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
       SELECT 'placeholder_contract', 'asset_contract',
         jsonb_build_object('pattern', $1::text, 'count', $2::int),
         'placeholder addresses are not contracts'
       WHERE NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = 'placeholder_contract' AND r.payload->>'pattern' = $1
       )`,
      [pattern, count],
    );
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}

async function insertUnknownChainReviews(client: PoolClient, names: string[]): Promise<number> {
  const result = await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
     SELECT 'unknown_chain', 'asset_contract',
       jsonb_build_object('canonical', tc.canonical, 'chain', tc.chain, 'address', tc.contract_address, 'source', tc.source),
       'no chain slug invented'
     FROM public.token_contracts tc
     WHERE tc.contract_address !~* '^invalid-'
       AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS known(name) WHERE known.name = tc.chain)
       AND NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = 'unknown_chain'
           AND r.payload->>'chain' = tc.chain
           AND r.payload->>'address' = tc.contract_address
           AND r.payload->>'canonical' = tc.canonical
           AND r.payload->>'source' = tc.source
       )`,
    [names],
  );
  return result.rowCount ?? 0;
}

async function insertNewContracts(client: PoolClient, rows: ContractCandidate[], counts: IncrementalCounts): Promise<number> {
  const assets = await assetSymbols(client);
  const aliases = await aliasWinners(client);
  const nobitex = await nobitexNames(client);
  const siblings = new Set(
    (
      await client.query<{ symbol: string; chain_id: string }>(`
        SELECT a.symbol, c.chain_id
        FROM v3.asset_contract c
        JOIN v3.asset a ON a.id = c.asset_id
        WHERE c.address IS NOT NULL
        GROUP BY a.symbol, c.chain_id
      `)
    ).rows.map((row) => `${row.symbol}\0${row.chain_id}`),
  );
  const natives = new Set(
    (await client.query<{ chain_id: string }>("SELECT chain_id FROM v3.asset_contract WHERE kind = 'native'")).rows.map(
      (row) => row.chain_id,
    ),
  );

  type Group = { chainId: string; chainName: string; address: string | null; rows: ContractCandidate[] };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = `${row.chain_id}\0${row.address ?? ""}`;
    const group = groups.get(key) ?? { chainId: row.chain_id, chainName: row.chain_name, address: row.address, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const assetIds: string[] = [];
  const chainIds: string[] = [];
  const kinds: string[] = [];
  const addresses: Array<string | null> = [];
  const statuses: string[] = [];
  const notes: Array<string | null> = [];
  const create = new Map<string, string>();
  const reviews: Array<{ kind: string; payload: unknown; detail: string; status?: string; resolution?: string }> = [];
  const linkSymbols: string[] = [];
  const linkChains: string[] = [];
  const linkAddresses: Array<string | null> = [];
  const linkSources: string[] = [];
  const linkSeen: Date[] = [];
  const rememberSources = (symbol: string, group: Group, kept: ContractCandidate[]) => {
    for (const row of kept) {
      if (!KNOWN_CONTRACT_SOURCES.has(row.source)) continue;
      linkSymbols.push(symbol);
      linkChains.push(group.chainId);
      linkAddresses.push(group.address);
      linkSources.push(row.source);
      linkSeen.push(row.updated_at);
    }
  };

  for (const group of groups.values()) {
    if (!group.address) {
      if (natives.has(group.chainId)) continue;
      const canonicals = [...new Set(group.rows.map((row) => row.canonical))];
      const matches = canonicals.filter((canonical) => isNativeAsset(canonical, group.chainName));
      const chosen = canonicals.length === 1 ? canonicals[0] : matches.length === 1 ? matches[0] : null;
      if (!chosen) {
        reviews.push({
          kind: "shared_native",
          payload: { chain: group.chainName, chainId: group.chainId, canonicals },
          detail: matches.length > 1 ? "several natives match" : "no native match",
        });
        continue;
      }
      const target = tickerAsset(chosen, assets, aliases) ?? { symbol: chosen, create: !assets.has(chosen) };
      if (target.create) create.set(target.symbol, assetName(target.symbol, nobitex));
      assetIds.push(target.symbol);
      chainIds.push(group.chainId);
      kinds.push("native");
      addresses.push(null);
      statuses.push("unverified");
      notes.push(null);
      natives.add(group.chainId);
      rememberSources(target.symbol, group, group.rows.filter((row) => row.canonical === chosen));
      continue;
    }

    const claimants = new Set(group.rows.map((row) => row.canonical));
    const kept = group.rows.filter((row) => {
      if (row.source !== "coingecko" || !row.ambiguous) return true;
      const newer = NEWER_TICKER[row.canonical];
      return Boolean(newer && claimants.has(newer));
    });
    if (!kept.length) {
      reviews.push({
        kind: "ambiguous_contract_claim",
        payload: { chainId: group.chainId, address: group.address, canonicals: [...new Set(group.rows.map((row) => row.canonical))] },
        detail: "ambiguous CoinGecko claim dropped from identity",
        status: "resolved",
        resolution: "dropped; no non-ambiguous claimant",
      });
      continue;
    }
    const symbols = new Set<string>();
    let blocked = false;
    for (const canonical of new Set(kept.map((row) => row.canonical))) {
      const target = tickerAsset(canonical, assets, aliases);
      if (!target) {
        blocked = true;
        break;
      }
      if (target.create) create.set(target.symbol, assetName(target.symbol, nobitex));
      symbols.add(target.symbol);
    }
    if (blocked || symbols.size !== 1) {
      reviews.push({
        kind: "shared_contract",
        payload: {
          chain: group.chainName,
          chainId: group.chainId,
          address: group.address,
          canonicals: [...new Set(kept.map((row) => row.canonical))].sort(),
        },
        detail: "claimants each have other contracts",
      });
      continue;
    }
    const symbol = [...symbols][0] ?? "";
    const siblingKey = `${symbol}\0${group.chainId}`;
    const sibling = siblings.has(siblingKey);
    const sourceAmbiguous = kept.some((row) => row.ambiguous);
    assetIds.push(symbol);
    chainIds.push(group.chainId);
    kinds.push("token");
    addresses.push(group.address);
    statuses.push(sourceAmbiguous || sibling ? "ambiguous" : "unverified");
    notes.push(sourceAmbiguous ? "source marked ambiguous" : sibling ? "sibling address on this chain" : null);
    siblings.add(siblingKey);
    rememberSources(symbol, group, kept);
  }

  if (create.size) {
    const inserted = await client.query(
      `INSERT INTO v3.asset (symbol, name)
       SELECT symbol, name FROM unnest($1::text[], $2::text[]) AS row(symbol, name)
       WHERE NOT EXISTS (SELECT 1 FROM v3.asset a WHERE a.symbol = row.symbol)
       RETURNING symbol`,
      [[...create.keys()], [...create.values()]],
    );
    counts.assets += inserted.rowCount ?? 0;
  }
  if (assetIds.length) {
    const inserted = await client.query(
      `INSERT INTO v3.asset_contract (asset_id, chain_id, kind, address, status, status_note)
       SELECT a.id, row.chain_id, row.kind::v3.contract_kind, row.address, row.status::v3.contract_status, row.status_note
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
         AS row(symbol, chain_id, kind, address, status, status_note)
       JOIN v3.asset a ON a.symbol = row.symbol
       WHERE (SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol) = 1
         AND NOT EXISTS (
           SELECT 1 FROM v3.asset_contract c
           WHERE c.chain_id = row.chain_id AND c.address IS NOT DISTINCT FROM row.address
         )
       RETURNING 1`,
      [assetIds, chainIds, kinds, addresses, statuses, notes],
    );
    counts.contracts += inserted.rowCount ?? 0;
  }
  counts.reviews += await insertReviewRows(client, reviews);
  if (!linkSymbols.length) return 0;
  const linked = await client.query(
    `INSERT INTO v3.asset_contract_source (asset_contract_id, data_source_id, first_seen_at, last_seen_at)
     SELECT c.id, ds.id, MIN(row.seen_at), MAX(row.seen_at)
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[])
       AS row(symbol, chain_id, address, source, seen_at)
     JOIN v3.asset a ON a.symbol = row.symbol
     JOIN v3.asset_contract c
       ON c.asset_id = a.id
      AND c.chain_id = row.chain_id
      AND c.address IS NOT DISTINCT FROM row.address
     JOIN v3.data_source ds ON ds.code = row.source
     WHERE (SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol) = 1
     GROUP BY c.id, ds.id
     ON CONFLICT (asset_contract_id, data_source_id) DO NOTHING`,
    [linkSymbols, linkChains, linkAddresses, linkSources, linkSeen],
  );
  return linked.rowCount ?? 0;
}

async function insertReviewRows(
  client: PoolClient,
  rows: Array<{ kind: string; payload: unknown; detail: string; status?: string; resolution?: string }>,
): Promise<number> {
  if (!rows.length) return 0;
  const result = await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
     SELECT kind, 'asset_contract', payload::jsonb, detail, status::v3.review_status, resolution,
            CASE WHEN status = 'open' THEN NULL ELSE now() END
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
       AS row(kind, payload, detail, status, resolution)
     WHERE NOT EXISTS (
       SELECT 1 FROM v3.review_item r
       WHERE r.kind = row.kind
         AND (
           r.payload = row.payload::jsonb
           OR (
             row.kind IN ('shared_contract', 'ambiguous_contract_claim')
             AND r.payload->>'chainId' IS NOT DISTINCT FROM row.payload::jsonb->>'chainId'
             AND r.payload->>'address' IS NOT DISTINCT FROM row.payload::jsonb->>'address'
           )
           OR (
             row.kind = 'shared_native'
             AND r.payload->>'chainId' IS NOT DISTINCT FROM row.payload::jsonb->>'chainId'
           )
         )
     )`,
    [
      rows.map((row) => row.kind),
      rows.map((row) => JSON.stringify(row.payload)),
      rows.map((row) => row.detail),
      rows.map((row) => row.status ?? "open"),
      rows.map((row) => row.resolution ?? null),
    ],
  );
  return result.rowCount ?? 0;
}

async function insertDecimalDisagreements(client: PoolClient): Promise<number> {
  const result = await client.query(
    `WITH display AS (
       SELECT * FROM unnest($1::text[], $2::text[]) AS row(name, chain_id)
     ),
     split AS (
       SELECT display.chain_id, NULLIF(cd.contract_address, '') AS address
       FROM public.contract_decimals cd
       JOIN display ON display.name = cd.chain
       GROUP BY display.chain_id, NULLIF(cd.contract_address, '')
       HAVING COUNT(DISTINCT cd.decimals) FILTER (WHERE cd.decimals IS NOT NULL) > 1
     )
     INSERT INTO v3.review_item (kind, subject_table, payload, detail)
     SELECT 'decimals_disagree', 'asset_contract',
       jsonb_build_object('chainId', chain_id, 'address', address),
       'two non-null decimals differ'
     FROM split
     WHERE NOT EXISTS (
       SELECT 1 FROM v3.review_item r
       WHERE r.kind = 'decimals_disagree'
         AND r.payload->>'chainId' = split.chain_id
         AND r.payload->>'address' IS NOT DISTINCT FROM split.address
     )`,
    [CHAINS.flatMap((chain) => chain.displays), CHAINS.flatMap((chain) => chain.displays.map(() => chain.id))],
  );
  return result.rowCount ?? 0;
}

async function refreshAnnouncements(client: PoolClient, counts: IncrementalCounts): Promise<void> {
  const inserted = await client.query(`
    WITH prepared AS (
      SELECT a.*,
        e.id AS exchange_id,
        CASE a.category
          WHEN 'market_change' THEN 'market_condition'
          WHEN 'delisting' THEN 'delisting'
          WHEN 'rebrand' THEN 'rebrand'
          WHEN 'other' THEN 'other'
          WHEN 'listing' THEN 'listing'
          ELSE NULL
        END AS category_v3,
        CASE
          WHEN a.language IN ('en', 'fa') THEN a.language
          WHEN a.language IS NULL AND a.title ~ '[\\u0600-\\u06FF]' THEN 'fa'
          WHEN a.language IS NULL THEN 'en'
          ELSE NULL
        END AS language_v3
      FROM public.announcements a
      LEFT JOIN v3.exchange e ON e.name = a.exchange
    ),
    ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY source_url ORDER BY id) AS rn
      FROM prepared
      WHERE exchange_id IS NOT NULL AND category_v3 IS NOT NULL AND language_v3 IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM v3.announcement n WHERE n.url = prepared.source_url OR n.id = prepared.id)
    )
    INSERT INTO v3.announcement (
      id, exchange_id, url, title, language, category, subcategory, excerpt, published_at, fetched_at
    )
    OVERRIDING SYSTEM VALUE
    SELECT id, exchange_id, source_url, title, language_v3, category_v3::v3.ann_category,
           subcategory, raw_excerpt, published_at, fetched_at
    FROM ranked
    WHERE rn = 1
  `);
  counts.announcements += inserted.rowCount ?? 0;
  await client.query(`
    SELECT setval(
      pg_get_serial_sequence('v3.announcement', 'id'),
      GREATEST(COALESCE((SELECT MAX(id) FROM v3.announcement), 1), 1),
      (SELECT MAX(id) FROM v3.announcement) IS NOT NULL
    )
  `);
  const newerAliases = Object.keys(NEWER_TICKER);
  const newerWinners = newerAliases.map((alias) => NEWER_TICKER[alias] ?? "");
  const links = await client.query(
    `INSERT INTO v3.announcement_asset (announcement_id, asset_id, market_type, matched_text, confidence)
     SELECT DISTINCT ON (t.announcement_id, asset.asset_id)
       t.announcement_id, asset.asset_id,
       CASE WHEN t.market IN ('spot', 'futures', 'margin') THEN t.market::v3.market_type ELSE NULL END,
       t.symbol_as_written,
       t.match_confidence::v3.match_confidence
     FROM public.announcement_tokens t
     JOIN v3.announcement n ON n.id = t.announcement_id
     JOIN LATERAL (
       SELECT a.id AS asset_id
       FROM v3.asset a
       WHERE a.symbol = t.canonical
          OR a.symbol = (
            SELECT r.payload->>'winner' FROM v3.review_item r
            WHERE r.kind = 'asset_alias' AND r.status = 'resolved' AND r.payload->'aliases' ? t.canonical
            LIMIT 1
          )
          OR a.symbol = (
            SELECT winner FROM unnest($1::text[], $2::text[]) AS map(alias, winner) WHERE map.alias = t.canonical
          )
       ORDER BY (a.symbol = t.canonical) DESC, a.id
       LIMIT 1
     ) asset ON true
     WHERE t.match_confidence IN ('high', 'medium')
       AND NOT EXISTS (
         SELECT 1 FROM v3.announcement_asset aa
         WHERE aa.announcement_id = t.announcement_id AND aa.asset_id = asset.asset_id
       )
     ORDER BY t.announcement_id, asset.asset_id,
       CASE t.match_confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
       t.symbol_as_written`,
    [newerAliases, newerWinners],
  );
  counts.announcements += links.rowCount ?? 0;
  const skipped = await client.query(`
    WITH flagged AS (
      SELECT
        CASE
          WHEN e.id IS NULL THEN 'unknown_exchange'
          WHEN a.category NOT IN ('delisting', 'rebrand', 'other', 'market_change', 'listing') THEN 'announcement_category'
          WHEN a.language IS NOT NULL AND a.language NOT IN ('en', 'fa') THEN 'announcement_language'
          ELSE 'duplicate_announcement_url'
        END AS kind,
        a.id
      FROM public.announcements a
      LEFT JOIN v3.exchange e ON e.name = a.exchange
      WHERE NOT EXISTS (SELECT 1 FROM v3.announcement n WHERE n.id = a.id)
    )
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT f.kind, 'announcement', jsonb_build_object('id', f.id), NULL
    FROM flagged f
    WHERE NOT EXISTS (
      SELECT 1 FROM v3.review_item r
      WHERE r.kind = f.kind AND r.subject_table = 'announcement' AND r.payload->>'id' = f.id::text
    )
  `);
  const markets = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'announcement_market', 'announcement_asset',
      jsonb_build_object('announcement_id', t.announcement_id, 'canonical', t.canonical, 'market', t.market),
      'market stored null'
    FROM public.announcement_tokens t
    JOIN v3.announcement n ON n.id = t.announcement_id
    WHERE t.market IS NOT NULL AND t.market NOT IN ('spot', 'futures', 'margin')
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'announcement_market'
          AND r.payload->>'announcement_id' = t.announcement_id::text
          AND r.payload->>'canonical' = t.canonical
      )
  `);
  const confidence = await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'announcement_confidence', 'announcement_asset',
      jsonb_build_object('announcement_id', t.announcement_id, 'canonical', t.canonical, 'match_confidence', t.match_confidence),
      'link skipped'
    FROM public.announcement_tokens t
    JOIN v3.announcement n ON n.id = t.announcement_id
    WHERE t.match_confidence NOT IN ('high', 'medium')
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'announcement_confidence'
          AND r.payload->>'announcement_id' = t.announcement_id::text
          AND r.payload->>'canonical' = t.canonical
      )
  `);
  counts.reviews += [skipped, markets, confidence].reduce((sum, result) => sum + (result.rowCount ?? 0), 0);
}
