import { getPool } from "./db";

export type BoardSeries = {
  days: string[];
  volumes: Record<string, Array<number | null>>;
};

/** Fourteen days ending on the newest listing_daily day, so the score can see a prior week. */
export async function loadBoardSeries(): Promise<BoardSeries> {
  const pool = getPool();
  const bounds = await pool.query<{ last_day: string | null }>(
    `SELECT MAX(day)::text AS last_day FROM v3.listing_daily`,
  );
  const last = bounds.rows[0]?.last_day;
  if (!last) return { days: [], volumes: {} };
  const rows = await pool.query<{ symbol: string; day: string; volume: string | null }>(
    `
      WITH days AS (
        SELECT generate_series(($1::date - 13), $1::date, interval '1 day')::date AS day
      )
      SELECT a.symbol, d.day::text AS day, SUM(ld.volume_usd)::text AS volume
      FROM days d
      JOIN v3.listing_daily ld ON ld.day = d.day
      JOIN v3.listing l ON l.id = ld.listing_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      JOIN v3.asset a ON a.id = t.asset_id
      GROUP BY a.symbol, d.day
      ORDER BY a.symbol, d.day
    `,
    [last],
  );
  const days: string[] = [];
  const cursor = new Date(`${last}T00:00:00Z`);
  cursor.setUTCDate(cursor.getUTCDate() - 13);
  for (let index = 0; index < 14; index += 1) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const volumes: Record<string, Array<number | null>> = {};
  for (const row of rows.rows) {
    const series = volumes[row.symbol] ?? days.map(() => null);
    const index = days.indexOf(row.day);
    if (index >= 0) series[index] = row.volume == null ? null : Number(row.volume);
    volumes[row.symbol] = series;
  }
  return { days, volumes };
}
