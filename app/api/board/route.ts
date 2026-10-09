import { NextResponse } from "next/server";

import { cellKey } from "@/lib/columns";
import { getPool } from "@/lib/db";
import type { BoardResponse, Cell, TokenRow } from "@/lib/types";

function isoDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  return text.length >= 10 ? text.slice(0, 10) : null;
}

function asNumber(value: unknown): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export async function GET() {
  let pool;
  try {
    pool = getPool();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Database is not configured";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  try {
    const client = await pool.connect();
    try {
      const grouped = await client.query<{
        token: string;
        exchange: string;
        market: string;
        listing_date: Date | string | null;
        volume_usd: number | string | null;
        bases: string[];
        symbols: string[];
      }>(`
        WITH fresh AS (
          SELECT exchange, market, MAX(last_seen) AS last_seen
          FROM instruments
          GROUP BY exchange, market
        )
        SELECT
          i.canonical AS token,
          i.exchange,
          i.market,
          MIN(COALESCE(p.exchange_listing_date, p.first_seen))::text AS listing_date,
          SUM(i.volume_usd) AS volume_usd,
          ARRAY_AGG(DISTINCT i.base) AS bases,
          ARRAY_AGG(DISTINCT i.symbol) AS symbols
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
      `);

      const asOfResult = await client.query<{ as_of: Date | string | null; instruments: string }>(`
        SELECT MAX(last_seen)::text AS as_of, COUNT(*)::text AS instruments FROM instruments
      `);
      const meta = await client.query<{ key: string; value: string }>(`SELECT key, value FROM meta`);
      const runResult = await client.query<{
        id: string;
        kind: string;
        finished_at: Date | null;
        ok_sources: number;
        failed_sources: number;
      }>(`
        SELECT id, kind, finished_at, ok_sources, failed_sources
        FROM runs
        ORDER BY id DESC
        LIMIT 1
      `);

      const metaMap = new Map(meta.rows.map((row) => [row.key, row.value]));
      const tokens = new Map<string, TokenRow>();
      for (const row of grouped.rows) {
        let token = tokens.get(row.token);
        if (!token) {
          token = {
            token: row.token,
            bases: [],
            newest: null,
            totalVolumeUsd: 0,
            cells: {},
          };
          tokens.set(row.token, token);
        }
        const cell: Cell = {
          volumeUsd: asNumber(row.volume_usd),
          listingDate: isoDate(row.listing_date),
          symbols: row.symbols ?? [],
          bases: row.bases ?? [],
        };
        token.cells[cellKey(row.exchange, row.market)] = cell;
        for (const base of cell.bases) {
          if (!token.bases.includes(base)) token.bases.push(base);
        }
        if (cell.volumeUsd != null) token.totalVolumeUsd += cell.volumeUsd;
        if (cell.listingDate && (!token.newest || cell.listingDate > token.newest)) {
          token.newest = cell.listingDate;
        }
      }

      let run: BoardResponse["run"] = null;
      const latest = runResult.rows[0];
      if (latest) {
        const results = await client.query<{
          source: string;
          status: "ok" | "fail";
          row_count: number | null;
          detail: string | null;
        }>(
          `SELECT source, status, row_count, detail FROM source_results WHERE run_id = $1 ORDER BY source`,
          [latest.id]
        );
        run = {
          kind: latest.kind,
          finishedAt: latest.finished_at ? latest.finished_at.toISOString() : null,
          ok: latest.ok_sources,
          failed: latest.failed_sources,
          results: results.rows.map((row) => ({
            source: row.source,
            status: row.status,
            rowCount: row.row_count,
            detail: row.detail,
          })),
        };
      }

      const body: BoardResponse = {
        asOf: isoDate(asOfResult.rows[0]?.as_of),
        tokenCount: tokens.size,
        instrumentCount: Number(asOfResult.rows[0]?.instruments ?? 0),
        rates: {
          rialPerUsdt: asNumber(metaMap.get("rial_per_usdt")),
          tomanPerUsdt: asNumber(metaMap.get("toman_per_usdt")),
          notes: metaMap.get("price_notes") ?? "",
        },
        run,
        tokens: [...tokens.values()].sort((a, b) => a.token.localeCompare(b.token)),
      };
      return NextResponse.json(body);
    } finally {
      client.release();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the database";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
