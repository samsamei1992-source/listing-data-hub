import type { Pool, PoolClient } from "pg";
import { getPool } from "./db";

export type BoardSeries = {
  days: string[];
  volumes: Record<string, Array<number | null>>;
};

export const MAX_SERIES_TOKENS = 100;

/** Compact score inputs: two sums per active token, never fourteen daily rows. */
export const boardMomentumSql = `
  WITH bounds AS (SELECT MAX(day) AS last_day FROM v3.listing_daily)
  SELECT a.symbol,
         SUM(ld.volume_usd) FILTER (WHERE ld.day < bounds.last_day - 6)::text AS prior,
         SUM(ld.volume_usd) FILTER (WHERE ld.day >= bounds.last_day - 6)::text AS recent
  FROM v3.listing_daily ld
  JOIN v3.listing l ON l.id = ld.listing_id
  JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
  JOIN v3.asset a ON a.id = t.asset_id
  CROSS JOIN bounds
  WHERE a.symbol = ANY($1::text[]) AND ld.day BETWEEN bounds.last_day - 13 AND bounds.last_day
  GROUP BY a.symbol
`;

export function weeklyMomentum(prior: string | null, recent: string | null): number | null {
  if (prior == null || recent == null) return null;
  const before = Number(prior);
  const after = Number(recent);
  return before === 0 ? (after === 0 ? 0 : 1) : (after - before) / before;
}

export async function loadBoardMomentum(symbols: string[], database: Pool | PoolClient = getPool()): Promise<Record<string, number | null>> {
  if (!symbols.length) return {};
  const result = await database.query<{ symbol: string; prior: string | null; recent: string | null }>(boardMomentumSql, [symbols]);
  return Object.fromEntries(result.rows.map((row) => [row.symbol, weeklyMomentum(row.prior, row.recent)]));
}

/** Only chart tokens currently in view. Postgres packs each token's days into
 * one array so symbols and dates aren't repeated fourteen times on the wire. */
export const boardSeriesSql = `
  WITH bounds AS (SELECT MAX(day) AS last_day FROM v3.listing_daily),
  daily AS (
    SELECT a.symbol, ld.day, SUM(ld.volume_usd) AS volume
    FROM v3.listing_daily ld
    JOIN v3.listing l ON l.id = ld.listing_id
    JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
    JOIN v3.asset a ON a.id = t.asset_id
    CROSS JOIN bounds
    WHERE a.symbol = ANY($1::text[]) AND ld.day BETWEEN bounds.last_day - 13 AND bounds.last_day
    GROUP BY a.symbol, ld.day
  ), symbols AS (SELECT DISTINCT symbol FROM daily),
  days AS (SELECT last_day - day_offset AS day FROM bounds CROSS JOIN generate_series(0, 13) AS offsets(day_offset))
  SELECT s.symbol, bounds.last_day::text AS last_day,
         array_agg(d.volume::text ORDER BY days.day) AS volumes
  FROM symbols s CROSS JOIN days CROSS JOIN bounds
  LEFT JOIN daily d ON d.symbol = s.symbol AND d.day = days.day
  GROUP BY s.symbol, bounds.last_day
`;

export async function loadBoardSeries(symbols: string[]): Promise<BoardSeries> {
  const requested = [...new Set(symbols)];
  if (requested.length > MAX_SERIES_TOKENS) throw new Error(`At most ${MAX_SERIES_TOKENS} chart tokens per request`);
  if (!requested.length) return { days: [], volumes: {} };
  const result = await getPool().query<{ symbol: string; last_day: string; volumes: Array<string | null> }>(boardSeriesSql, [requested]);
  const last = result.rows[0]?.last_day;
  if (!last) return { days: [], volumes: {} };
  const cursor = new Date(`${last}T00:00:00Z`);
  cursor.setUTCDate(cursor.getUTCDate() - 13);
  const days = Array.from({ length: 14 }, () => {
    const day = cursor.toISOString().slice(0, 10);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    return day;
  });
  return {
    days,
    volumes: Object.fromEntries(result.rows.map((row) => [row.symbol, row.volumes.map((value) => value == null ? null : Number(value))])),
  };
}
