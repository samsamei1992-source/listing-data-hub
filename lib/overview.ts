import { getPool } from "./db";
import type { OverviewExchange, OverviewResponse } from "./types";

export type ListingIdentity = {
  exchange: string;
  market: string;
  assetId: string;
  /** Exchange symbol. 1000PEPE and PEPE can share one assetId. */
  ticker: string;
};

/** Same rule as V3_EXCHANGE_TOKENS: distinct asset_id per exchange, and once across exchanges. */
export function uniqueTokensFromListings(rows: ListingIdentity[]): {
  exchanges: OverviewExchange[];
  totalTokens: number;
} {
  const byExchange = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const row of rows) {
    const assets = byExchange.get(row.exchange) ?? new Set<string>();
    assets.add(row.assetId);
    byExchange.set(row.exchange, assets);
    all.add(row.assetId);
  }
  return {
    exchanges: [...byExchange.entries()].map(([exchange, assets]) => ({ exchange, tokens: assets.size })),
    totalTokens: all.size,
  };
}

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

const V3_EXCHANGE_TOKENS = `
  SELECT e.name AS exchange, COUNT(DISTINCT t.asset_id)::text AS tokens
  FROM v3.listing l
  JOIN v3.market m ON m.id = l.market_id
  JOIN v3.exchange e ON e.id = l.exchange_id
  JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
  WHERE l.status = 'active'
  GROUP BY ROLLUP (e.name)
`;

type ExchangeTokenRow = {
  exchange: string | null;
  tokens: string;
};

function exchangesOf(rows: ExchangeTokenRow[]): { exchanges: OverviewExchange[]; totalTokens: number } {
  let totalTokens = 0;
  const exchanges: OverviewExchange[] = [];
  for (const row of rows) {
    const tokens = Number(row.tokens);
    if (!row.exchange) {
      totalTokens = tokens;
      continue;
    }
    exchanges.push({ exchange: row.exchange, tokens });
  }
  return { exchanges, totalTokens };
}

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
    const markets = await client.query<MarketRow>(V3_MARKETS);
    const exchangeTokens = await client.query<ExchangeTokenRow>(V3_EXCHANGE_TOKENS);
    const { exchanges, totalTokens } = exchangesOf(exchangeTokens.rows);

    const asOf = await client.query<{ as_of: string | null }>(
      `SELECT MAX(last_seen_on)::text AS as_of FROM v3.listing WHERE status = 'active'`,
    );
    // Select the latest success per label in Postgres instead of transferring
    // the entire run history (including verbose failure details) on every visit.
    // A data source can contain several labels, so deduplicate after splitting.
    const runs = await client.query<{ source: string; finished_at: Date | null; row_count: number | null }>(`
      SELECT DISTINCT ON (parts[1])
             parts[1] AS source, r.finished_at, NULLIF(parts[2], 'null')::int AS row_count
      FROM v3.run r
      JOIN v3.run_source rs ON rs.run_id = r.id
      CROSS JOIN LATERAL regexp_split_to_table(COALESCE(rs.detail, ''), chr(10)) AS lines(line)
      CROSS JOIN LATERAL regexp_match(line, '^(.+) status=ok row_count=([0-9]+|null) detail=') AS parsed(parts)
      WHERE r.job = 'listings' AND parts IS NOT NULL
      ORDER BY parts[1], r.finished_at DESC NULLS LAST, r.id DESC
    `);
    const sources = runs.rows.map((row) => ({
      source: row.source,
      collectedAt: row.finished_at ? row.finished_at.toISOString() : null,
      rowCount: row.row_count,
    }));

    const announcements = await client.query<{ exchange: string; count: string }>(`
      SELECT e.name AS exchange, COUNT(*)::text AS count
      FROM v3.announcement a
      JOIN v3.exchange e ON e.id = a.exchange_id
      WHERE a.published_at >= NOW() - INTERVAL '7 days'
      GROUP BY e.name
    `);

    return {
      asOf: asOf.rows[0]?.as_of ? String(asOf.rows[0].as_of).slice(0, 10) : null,
      markets: marketsOf(markets.rows),
      exchanges,
      totalTokens,
      sources,
      announcements7d: announcements.rows.map((row) => ({
        exchange: row.exchange,
        count: Number(row.count),
      })),
    };
  } finally {
    client.release();
  }
}
