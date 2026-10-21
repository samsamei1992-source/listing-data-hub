import { getPool } from "./db";
import type { OverviewResponse } from "./types";

export async function loadOverview(): Promise<OverviewResponse> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const markets = await client.query<{
      exchange: string;
      market: string;
      listed: string;
      new7: string;
      new30: string;
    }>(`
      WITH fresh AS (
        SELECT exchange, market, MAX(last_seen) AS last_seen
        FROM instruments
        GROUP BY exchange, market
      ),
      live AS (
        SELECT
          i.canonical,
          i.exchange,
          i.market,
          COALESCE(MIN(p.exchange_listing_date), MIN(p.first_seen)) AS display_date
        FROM instruments i
        JOIN fresh f
          ON f.exchange = i.exchange
         AND f.market = i.market
         AND f.last_seen = i.last_seen
        JOIN presence p
          ON p.exchange = i.exchange
         AND p.market = i.market
         AND p.base = i.base
        GROUP BY i.canonical, i.exchange, i.market
      )
      SELECT
        exchange,
        market,
        COUNT(*)::text AS listed,
        COUNT(*) FILTER (
          WHERE display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 7)
        )::text AS new7,
        COUNT(*) FILTER (
          WHERE display_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)
        )::text AS new30
      FROM live
      GROUP BY exchange, market
    `);

    const asOf = await client.query<{ as_of: string | null }>(
      `SELECT MAX(last_seen)::text AS as_of FROM instruments`,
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

    const announcements = await client.query<{ exchange: string; count: string }>(`
      SELECT exchange, COUNT(*)::text AS count
      FROM announcements
      WHERE published_at >= NOW() - INTERVAL '7 days'
      GROUP BY exchange
    `);

    return {
      asOf: asOf.rows[0]?.as_of ? String(asOf.rows[0].as_of).slice(0, 10) : null,
      markets: markets.rows.map((row) => ({
        exchange: row.exchange,
        market: row.market,
        listed: Number(row.listed),
        new7: Number(row.new7),
        new30: Number(row.new30),
      })),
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
