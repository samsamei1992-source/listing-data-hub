import { cellKey } from "./columns";
import { getPool } from "./db";
import { presentNetworks } from "./networks-view";
import { readSchema } from "./read-schema";
import type { BoardResponse, Cell, ListingSource, TokenNetwork, TokenRow } from "./types";

function settingText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return "";
}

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

type Grouped = {
  token: string;
  exchange: string;
  market: string;
  exchange_listing_date: Date | string | null;
  first_seen: Date | string | null;
  volume_usd: number | string | null;
  max_leverage: number | string | null;
  bases: string[] | null;
  symbols: string[] | null;
  quote: string | null;
};

export async function loadBoard(canonical?: string): Promise<BoardResponse> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const schema = await readSchema();
    const params = canonical ? [canonical] : [];
    const grouped = await client.query<Grouped>(
      schema === "v3"
        ? `
          SELECT
            a.symbol AS token,
            e.name AS exchange,
            m.type::text AS market,
            MIN(l.listed_on) FILTER (WHERE l.listed_on_origin IN ('exchange', 'exchange_api'))::text AS exchange_listing_date,
            MIN(l.first_seen_on)::text AS first_seen,
            SUM(d.volume_usd) AS volume_usd,
            MAX(l.max_leverage) AS max_leverage,
            ARRAY_AGG(DISTINCT t.ticker) AS bases,
            ARRAY_AGG(DISTINCT l.symbol) AS symbols,
            (ARRAY_AGG(l.quote_ticker ORDER BY d.volume_usd DESC NULLS LAST))[1] AS quote
          FROM v3.listing l
          JOIN v3.market m ON m.id = l.market_id
          JOIN v3.exchange e ON e.id = l.exchange_id
          JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
          JOIN v3.asset a ON a.id = t.asset_id
          LEFT JOIN (
            SELECT DISTINCT ON (listing_id) listing_id, volume_usd
            FROM v3.listing_daily
            ORDER BY listing_id, day DESC
          ) d ON d.listing_id = l.id
          WHERE l.status = 'active'
            ${canonical ? "AND a.symbol = $1" : ""}
          GROUP BY a.symbol, e.name, m.type
        `
        : `
          WITH fresh AS (
            SELECT exchange, market, MAX(last_seen) AS last_seen
            FROM instruments
            GROUP BY exchange, market
          )
          SELECT
            i.canonical AS token,
            i.exchange,
            i.market,
            MIN(p.exchange_listing_date)::text AS exchange_listing_date,
            MIN(p.first_seen)::text AS first_seen,
            SUM(i.volume_usd) AS volume_usd,
            MAX(i.max_leverage) AS max_leverage,
            ARRAY_AGG(DISTINCT i.base) AS bases,
            ARRAY_AGG(DISTINCT i.symbol) AS symbols,
            (ARRAY_AGG(i.quote ORDER BY i.volume_usd DESC NULLS LAST))[1] AS quote
          FROM instruments i
          JOIN fresh f
            ON f.exchange = i.exchange
           AND f.market = i.market
           AND f.last_seen = i.last_seen
          JOIN presence p
            ON p.exchange = i.exchange
           AND p.market = i.market
           AND p.base = i.base
          WHERE TRUE ${canonical ? "AND i.canonical = $1" : ""}
          GROUP BY i.canonical, i.exchange, i.market
        `,
      params,
    );

    const asOfResult = await client.query<{ as_of: Date | string | null; instruments: string }>(
      schema === "v3"
        ? `
          SELECT MAX(last_seen_on)::text AS as_of,
                 COUNT(*) FILTER (WHERE status = 'active')::text AS instruments
          FROM v3.listing
        `
        : `
          WITH fresh AS (
            SELECT exchange, market, MAX(last_seen) AS last_seen
            FROM instruments
            GROUP BY exchange, market
          )
          SELECT MAX(i.last_seen)::text AS as_of, COUNT(*)::text AS instruments
          FROM instruments i
          JOIN fresh f
            ON f.exchange = i.exchange
           AND f.market = i.market
           AND f.last_seen = i.last_seen
        `,
    );
    const meta = await client.query<{ key: string; value: unknown }>(
      schema === "v3" ? `SELECT key, value FROM v3.app_setting` : `SELECT key, value FROM meta`,
    );
    const runResult = await client.query<{
      id: string;
      kind: string;
      finished_at: Date | null;
      ok_sources: number;
      failed_sources: number;
    }>(`
      SELECT id, kind, finished_at, ok_sources, failed_sources
      FROM runs
      WHERE kind IN ('collect', 'seed')
      ORDER BY id DESC
      LIMIT 1
    `);
    const contracts = await client.query<{
      canonical: string;
      chain: string;
      contract_address: string;
      source: string;
      ambiguous: boolean;
      decimals: number | null;
      decimals_note: string;
    }>(
      schema === "v3"
        ? canonical
          ? `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
                    COALESCE(ds.code, '') AS source, (ac.status = 'ambiguous') AS ambiguous,
                    ac.decimals, COALESCE(ac.status_note, '') AS decimals_note
             FROM v3.asset_contract ac
             JOIN v3.asset a ON a.id = ac.asset_id
             JOIN v3.chain c ON c.id = ac.chain_id
             LEFT JOIN v3.asset_contract_source acs ON acs.asset_contract_id = ac.id
             LEFT JOIN v3.data_source ds ON ds.id = acs.data_source_id
             WHERE a.symbol = $1
             ORDER BY c.name, ds.code`
          : `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
                    COALESCE(ds.code, '') AS source, (ac.status = 'ambiguous') AS ambiguous,
                    ac.decimals, COALESCE(ac.status_note, '') AS decimals_note
             FROM v3.asset_contract ac
             JOIN v3.asset a ON a.id = ac.asset_id
             JOIN v3.chain c ON c.id = ac.chain_id
             LEFT JOIN v3.asset_contract_source acs ON acs.asset_contract_id = ac.id
             LEFT JOIN v3.data_source ds ON ds.id = acs.data_source_id
             ORDER BY a.symbol, c.name, ds.code`
        : canonical
          ? `SELECT canonical, chain, contract_address, source, ambiguous, decimals, decimals_note
             FROM token_contracts WHERE canonical = $1
             ORDER BY chain, source`
          : `SELECT canonical, chain, contract_address, source, ambiguous, decimals, decimals_note
             FROM token_contracts
             ORDER BY canonical, chain, source`,
      params,
    );

    const networks = new Map<string, TokenNetwork[]>();
    for (const row of contracts.rows) {
      const list = networks.get(row.canonical) ?? [];
      list.push({
        chain: row.chain,
        contractAddress: row.contract_address,
        source: row.source,
        ambiguous: row.ambiguous,
        decimals: row.decimals,
        decimalsNote: row.decimals_note ?? "",
      });
      networks.set(row.canonical, list);
    }

    const metaMap = new Map(meta.rows.map((row) => [row.key, settingText(row.value)]));
    const catalogReg = await client.query<{ name: string | null }>(
      "SELECT to_regclass('public.nobitex_content')::text AS name",
    );
    let nobitexCatalog: Set<string> | null = null;
    if (catalogReg.rows[0]?.name) {
      const catalogRows = await client.query<{ canonical: string }>(
        "SELECT canonical FROM nobitex_content WHERE symbol <> 'rls'",
      );
      const any = await client.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM nobitex_content");
      if (Number(any.rows[0]?.n ?? 0) > 0) {
        nobitexCatalog = new Set(catalogRows.rows.map((row) => row.canonical));
      }
    }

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
          networks: presentNetworks(networks.get(row.token) ?? []),
          nobitexListed: nobitexCatalog ? nobitexCatalog.has(row.token) : null,
        };
        tokens.set(row.token, token);
      }
      const exchangeDate = isoDate(row.exchange_listing_date);
      const firstSeen = isoDate(row.first_seen);
      const listingSource: ListingSource | null = exchangeDate ? "exchange" : firstSeen ? "first_seen" : null;
      const cell: Cell = {
        volumeUsd: asNumber(row.volume_usd),
        listingDate: exchangeDate ?? firstSeen,
        listingSource,
        symbols: row.symbols ?? [],
        bases: row.bases ?? [],
        quote: row.quote,
        maxLeverage: asNumber(row.max_leverage),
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
        [latest.id],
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

    return {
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
  } finally {
    client.release();
  }
}
