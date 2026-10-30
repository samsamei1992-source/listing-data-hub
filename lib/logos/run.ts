import { getPool } from "../db";
import { fetchLogos } from "./store";

const BATCH = 8;

/** Unchecked active assets, plus a Sunday pass over misses older than seven days. `~~` contracts are left out. */
export async function runLogoBackfill(now = new Date()): Promise<{ checked: number; pending: number; recheck: boolean }> {
  const recheck = now.getUTCDay() === 0;
  const rows = await getPool().query<{ symbol: string }>(
    `SELECT a.symbol
     FROM v3.asset a
     WHERE a.symbol NOT LIKE '%~~%'
       AND EXISTS (
         SELECT 1
         FROM v3.listing l
         JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
         WHERE t.asset_id = a.id AND l.status = 'active'
       )
       AND (
         NOT EXISTS (
           SELECT 1 FROM v3.logo logo
           WHERE logo.asset_id = a.id AND logo.variant = 'png'
             AND logo.status IN ('found', 'missing', 'ambiguous', 'skipped')
         )
         OR (
           $1::boolean
           AND EXISTS (
             SELECT 1 FROM v3.logo logo
             WHERE logo.asset_id = a.id AND logo.variant = 'png'
               AND logo.status = 'missing'
               AND logo.checked_at < NOW() - INTERVAL '7 days'
           )
         )
       )
     ORDER BY a.id
     LIMIT $2`,
    [recheck, BATCH],
  );
  if (!rows.rows.length) return { checked: 0, pending: 0, recheck };
  const symbols = rows.rows.map((row) => row.symbol);
  const result = await fetchLogos(symbols);
  return { checked: result.results.length, pending: result.pending.length, recheck };
}
