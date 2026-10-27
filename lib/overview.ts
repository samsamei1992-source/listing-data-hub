import { getPool } from "./db";
import { readSchema } from "./read-schema";
import type { OverviewResponse } from "./types";

type MarketRow = {
  exchange: string;
  market: string;
  listed: string;
  pairs: string;
  new7: string;
  new7_pairs: string;
  new30: string;
  new30_pairs: string;
};

const PUBLIC_MARKETS = `
  WITH fresh AS (
    SELECT exchange, market, MAX(last_seen) AS last_seen
    FROM instruments
    GROUP BY exchange, market
  ),
  pair AS (
    SELECT
      i.exchange,
      i.market,
      i.canonical,
      COALESCE(p.exchange_listing_date, p.first_seen) AS display_date
    FROM instruments i
    JOIN fresh f
      ON f.exchange = i.exchange
     AND f.market = i.market
     AND f.last_seen = i.last_seen
    JOIN presence p
      ON p.exchange = i.exchange
     AND p.market = i.market
     AND p.base = i.base
  ),
  live AS (
    SELECT exchange, market, canonical, MIN(display_date) AS display_date
    FROM pair
    GROUP BY exchange, market, canonical
  ),
  pair_counts AS (
    SELECT
      exchange,
      market,
      COUNT(*)::text AS pairs,
      COUNT(*) FILTER (
        WHERE display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 7)
      )::text AS new7_pairs,
      COUNT(*) FILTER (
        WHERE display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)
      )::text AS new30_pairs
    FROM pair
    GROUP BY exchange, market
  )
  SELECT
    live.exchange,
    live.market,
    COUNT(*)::text AS listed,
    COALESCE(pair_counts.pairs, '0') AS pairs,
    COUNT(*) FILTER (
      WHERE live.display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 7)
    )::text AS new7,
    COALESCE(pair_counts.new7_pairs, '0') AS new7_pairs,
    COUNT(*) FILTER (
      WHERE live.display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)
    )::text AS new30,
    COALESCE(pair_counts.new30_pairs, '0') AS new30_pairs
  FROM live
  LEFT JOIN pair_counts
    ON pair_counts.exchange = live.exchange
   AND pair_counts.market = live.market
  GROUP BY live.exchange, live.market, pair_counts.pairs, pair_counts.new7_pairs, pair_counts.new30_pairs
`;

const V3_MARKETS = `
  WITH active AS (
    SELECT e.name AS exchange, m.type::text AS market, t.asset_id, l.listed_on
    FROM v3.listing l
    JOIN v3.market m ON m.id = l.market_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
    WHERE l.status = 'active'
  ),
  live AS (
    SELECT exchange, market, asset_id, MIN(listed_on) AS listed_on
    FROM active
    GROUP BY exchange, market, asset_id
  ),
  pair_counts AS (
    SELECT
      exchange,
      market,
      COUNT(*)::text AS pairs,
      COUNT(*) FILTER (
        WHERE listed_on >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 7)
      )::text AS new7_pairs,
      COUNT(*) FILTER (
        WHERE listed_on >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)
      )::text AS new30_pairs
    FROM active
    GROUP BY exchange, market
  )
  SELECT
    live.exchange,
    live.market,
    COUNT(*)::text AS listed,
    COALESCE(pair_counts.pairs, '0') AS pairs,
    COUNT(*) FILTER (
      WHERE live.listed_on >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 7)
    )::text AS new7,
    COALESCE(pair_counts.new7_pairs, '0') AS new7_pairs,
    COUNT(*) FILTER (
      WHERE live.listed_on >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)
    )::text AS new30,
    COALESCE(pair_counts.new30_pairs, '0') AS new30_pairs
  FROM live
  LEFT JOIN pair_counts
    ON pair_counts.exchange = live.exchange
   AND pair_counts.market = live.market
  GROUP BY live.exchange, live.market, pair_counts.pairs, pair_counts.new7_pairs, pair_counts.new30_pairs
`;

function marketsOf(rows: MarketRow[]): OverviewResponse["markets"] {
  return rows.map((row) => ({
    exchange: row.exchange,
    market: row.market,
    listed: Number(row.listed),
    pairs: Number(row.pairs),
    new7: Number(row.new7),
    new7Pairs: Number(row.new7_pairs),
    new30: Number(row.new30),
    new30Pairs: Number(row.new30_pairs),
  }));
}

export async function loadOverview(): Promise<OverviewResponse> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const schema = await readSchema();
    const markets = await client.query<MarketRow>(schema === "v3" ? V3_MARKETS : PUBLIC_MARKETS);

    const asOf = await client.query<{ as_of: string | null }>(
      schema === "v3"
        ? `SELECT MAX(last_seen_on)::text AS as_of FROM v3.listing WHERE status = 'active'`
        : `SELECT MAX(last_seen)::text AS as_of FROM instruments`,
    );
    const sources = await client.query<{
      source: string;
      finished_at: Date | null;
      row_count: number | null;
    }>(`
      SELECT DISTINCT ON (sr.source)
        sr.source,
        r.finished_at,
        sr.row_count
      FROM source_results sr
      JOIN runs r ON r.id = sr.run_id
      WHERE sr.status = 'ok' AND r.kind IN ('collect', 'seed')
      ORDER BY sr.source, r.finished_at DESC NULLS LAST, r.id DESC
    `);

    const announcements = await client.query<{ exchange: string; count: string }>(
      schema === "v3"
        ? `
          SELECT e.name AS exchange, COUNT(*)::text AS count
          FROM v3.announcement a
          JOIN v3.exchange e ON e.id = a.exchange_id
          WHERE a.published_at >= NOW() - INTERVAL '7 days'
          GROUP BY e.name
        `
        : `
          SELECT exchange, COUNT(*)::text AS count
          FROM announcements
          WHERE published_at >= NOW() - INTERVAL '7 days'
          GROUP BY exchange
        `,
    );

    return {
      asOf: asOf.rows[0]?.as_of ? String(asOf.rows[0].as_of).slice(0, 10) : null,
      markets: marketsOf(markets.rows),
      sources: sources.rows.map((row) => ({
        source: row.source,
        collectedAt: row.finished_at ? row.finished_at.toISOString() : null,
        rowCount: row.row_count,
      })),
      announcements7d: announcements.rows.map((row) => ({
        exchange: row.exchange,
        count: Number(row.count),
      })),
    };
  } finally {
    client.release();
  }
}
