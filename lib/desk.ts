import { boardNetworksSql } from "./board-networks";
import { loadBoardMomentum } from "./board-series";
import { persianName } from "./board-view";
import { cellKey } from "./columns";
import { getPool } from "./db";
import { presentNetworks } from "./networks-view";
import type { BoardResponse, Cell, ListingSource, LogoPart, SourceStatus, TokenNetwork, TokenRow } from "./types";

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

/** Newest finished listings run. Same order as the overview's per-source times. */
export const latestListingsRunSql = `
  SELECT id::text, job AS kind, finished_at
  FROM v3.run
  WHERE job = 'listings'
  ORDER BY finished_at DESC NULLS LAST, id DESC
  LIMIT 1
`;

function parseRunDetail(detail: string | null): SourceStatus[] {
  if (!detail) return [];
  const parsed: SourceStatus[] = [];
  for (const line of detail.split("\n")) {
    const match = /^(.*) status=(ok|failed) row_count=(\d+|null) detail=(.*)$/.exec(line);
    if (!match) continue;
    parsed.push({
      source: match[1] ?? "",
      status: match[2] === "failed" ? "fail" : "ok",
      rowCount: match[3] === "null" ? null : Number(match[3]),
      detail: match[4] ? match[4] : null,
    });
  }
  return parsed;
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
  const summary = !canonical;
  const pool = getPool();
  const client = await pool.connect();
  try {
    const params = canonical ? [canonical] : [];
    const grouped = await client.query<Grouped>(
      `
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
          LEFT JOIN LATERAL (
            SELECT volume_usd FROM v3.listing_daily
            WHERE listing_id = l.id ORDER BY day DESC LIMIT 1
          ) d ON true
          WHERE l.status = 'active'
            ${canonical ? "AND a.symbol = $1" : ""}
          GROUP BY a.symbol, e.name, m.type
      `,
      params,
    );

    const symbols = [...new Set(grouped.rows.map((row) => row.token))];
    const asOfResult = await client.query<{ as_of: Date | string | null; instruments: string }>(`
      SELECT MAX(last_seen_on)::text AS as_of,
             COUNT(*) FILTER (WHERE status = 'active')::text AS instruments
      FROM v3.listing
    `);
    // Other settings contain large checklist maps; the board only uses these rates.
    const meta = canonical ? { rows: [] } : await client.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM v3.app_setting WHERE key = ANY($1::text[])`,
      [["rial_per_usdt", "toman_per_usdt", "price_notes"]],
    );
    const runResult = canonical ? { rows: [] } : await client.query<{
      id: string;
      kind: string;
      finished_at: Date | null;
    }>(latestListingsRunSql);
    const contracts = await client.query<{
      canonical: string;
      chain: string;
      contract_address: string;
      source: string;
      ambiguous: boolean;
      decimals: number | null;
      decimals_note: string;
    }>(
      summary ? boardNetworksSql : `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
              COALESCE(ds.code, '') AS source, (ac.status = 'ambiguous') AS ambiguous,
              ac.decimals, COALESCE(ac.status_note, '') AS decimals_note
       FROM v3.asset_contract ac
       JOIN v3.asset a ON a.id = ac.asset_id
       JOIN v3.chain c ON c.id = ac.chain_id
       LEFT JOIN v3.asset_contract_source acs ON acs.asset_contract_id = ac.id
       LEFT JOIN v3.data_source ds ON ds.id = acs.data_source_id
       WHERE a.symbol = ANY($1::text[])
       ORDER BY a.symbol, c.name, ds.code`,
      summary ? [symbols, grouped.rows.filter((row) => row.exchange === "Binance" && row.market === "alpha").map((row) => row.token)] : [symbols],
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
    const catalogRows = await client.query<{ canonical: string | null }>(
      `SELECT canonical FROM v3.nobitex_content WHERE symbol <> 'rls' AND canonical = ANY($1::text[])
       UNION ALL
       SELECT NULL::text WHERE EXISTS (SELECT 1 FROM v3.nobitex_content WHERE symbol <> 'rls')`,
      [symbols],
    );
    const nobitexCatalog = catalogRows.rows.length ? new Set(catalogRows.rows.map((row) => row.canonical)) : null;
    const identity = await client.query<{
      symbol: string;
      name: string;
      catalog_fa: string | null;
      fa_name: string | null;
    }>(`
      SELECT a.symbol,
             a.name,
             NULLIF(btrim(nc.fa_name), '') AS catalog_fa,
             fa.fa_name
      FROM v3.asset a
      LEFT JOIN v3.nobitex_content nc ON nc.canonical = a.symbol
      LEFT JOIN LATERAL (
        SELECT fa_name
        FROM v3.exchange_asset_name
        WHERE asset_id = a.id AND fa_name IS NOT NULL AND btrim(fa_name) <> ''
        ORDER BY CASE origin WHEN 'manual' THEN 0 WHEN 'exchange' THEN 1 ELSE 2 END, exchange_id
        LIMIT 1
      ) fa ON true
      WHERE a.symbol = ANY($1::text[])
    `, [symbols]);
    const logos = await client.query<{ symbol: string; png: boolean; svg: boolean }>(`
      SELECT a.symbol,
             bool_or(l.variant = 'png' AND l.logo_file_id IS NOT NULL) AS png,
             bool_or(l.variant = 'svg' AND l.logo_file_id IS NOT NULL) AS svg
      FROM v3.logo l
      JOIN v3.asset a ON a.id = l.asset_id
      WHERE a.symbol = ANY($1::text[])
      GROUP BY a.symbol
    `, [symbols]);
    const convertOnly = await client.query<{ symbol: string }>(`
      SELECT DISTINCT upper(payload->>'canonical') AS symbol
      FROM v3.review_item
      WHERE status = 'open'
        AND kind = 'convert_only'
        AND upper(payload->>'canonical') = ANY($1::text[])
    `, [symbols]);
    const identityBySymbol = new Map(identity.rows.map((row) => [row.symbol, row]));
    const logoBySymbol = new Map(logos.rows.map((row) => [row.symbol, row]));
    const convertOnlySymbols = new Set(convertOnly.rows.map((row) => row.symbol));
    const delistings = await client.query<{ symbol: string }>(`
      SELECT DISTINCT a.symbol
      FROM v3.listing l
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      JOIN v3.asset a ON a.id = t.asset_id
      WHERE l.status = 'active' AND l.delist_announcement_id IS NOT NULL
        AND a.symbol = ANY($1::text[])
      UNION
      SELECT DISTINCT a.symbol
      FROM v3.announcement an
      JOIN v3.announcement_asset aa ON aa.announcement_id = an.id
      JOIN v3.asset a ON a.id = aa.asset_id
      WHERE an.category = 'delisting' AND a.symbol = ANY($1::text[])
    `, [symbols]);
    const delistedSymbols = new Set(delistings.rows.map((row) => row.symbol));
    const liquidity = await client.query<{ symbol: string; liquidity: string | null }>(`
      SELECT a.symbol, MAX(latest.liquidity_usd)::text AS liquidity
      FROM (
        SELECT DISTINCT ON (asset_contract_id, data_source_id)
               asset_contract_id, liquidity_usd
        FROM v3.dex_check
        WHERE liquidity_usd IS NOT NULL
        ORDER BY asset_contract_id, data_source_id, checked_at DESC
      ) latest
      JOIN v3.asset_contract ac ON ac.id = latest.asset_contract_id
      JOIN v3.asset a ON a.id = ac.asset_id
      WHERE a.symbol = ANY($1::text[])
      GROUP BY a.symbol
    `, [symbols]);
    const reviews = await client.query<{ symbol: string }>(`
      SELECT DISTINCT upper(COALESCE(payload->>'canonical', payload->>'symbol')) AS symbol
      FROM v3.review_item
      WHERE status = 'open'
        AND upper(COALESCE(payload->>'canonical', payload->>'symbol')) = ANY($1::text[])
    `, [symbols]);
    const liquidityBySymbol = new Map(
      liquidity.rows.map((row) => [row.symbol, row.liquidity == null ? null : Number(row.liquidity)]),
    );
    const reviewSymbols = new Set(reviews.rows.map((row) => row.symbol));

    const momentum = summary ? await loadBoardMomentum(symbols, client) : {};
    const tokens = new Map<string, TokenRow>();
    for (const row of grouped.rows) {
      let token = tokens.get(row.token);
      if (!token) {
        const about = identityBySymbol.get(row.token);
        const logo = logoBySymbol.get(row.token);
        const logoPart: LogoPart | null = logo?.png ? "png" : logo?.svg ? "svg" : null;
        token = {
          token: row.token,
          bases: [],
          newest: null,
          totalVolumeUsd: 0,
          volumeKnown: false,
          cells: {},
          networks: summary ? (networks.get(row.token) ?? []) : presentNetworks(networks.get(row.token) ?? []),
          ...(summary ? { momentum: momentum[row.token] ?? null } : {}),
          nobitexListed: nobitexCatalog ? nobitexCatalog.has(row.token) : null,
          name: about?.name ?? null,
          faName: persianName(about?.catalog_fa) ?? persianName(about?.fa_name),
          logoPart,
          nobitexConvertOnly: convertOnlySymbols.has(row.token),
          delistingAnnounced: delistedSymbols.has(row.token),
          dexLiquidityUsd: liquidityBySymbol.has(row.token) ? liquidityBySymbol.get(row.token) : null,
          openReview: reviewSymbols.has(row.token),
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
      if (cell.volumeUsd != null) {
        token.totalVolumeUsd += cell.volumeUsd;
        token.volumeKnown = true;
      }
      if (cell.listingDate && (!token.newest || cell.listingDate > token.newest)) {
        token.newest = cell.listingDate;
      }
    }

    let run: BoardResponse["run"] = null;
    const latest = runResult.rows[0];
    if (latest) {
      const results = await client.query<{ detail: string | null }>(
        `SELECT detail FROM v3.run_source WHERE run_id = $1 ORDER BY data_source_id`,
        [latest.id],
      );
      const parsed = results.rows.flatMap((row) => parseRunDetail(row.detail));
      run = {
        kind: latest.kind,
        finishedAt: latest.finished_at ? latest.finished_at.toISOString() : null,
        ok: parsed.filter((row) => row.status === "ok").length,
        failed: parsed.filter((row) => row.status === "fail").length,
        results: parsed,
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
