/** CoinMarketCap ucid backfill for v3.asset (never overwrites an existing ucid). */
import type { Pool } from "pg";

import { getPool } from "../db";

/** Desk chain id → CMC platform slug for /v2/cryptocurrency/info contract lookups. */
export const CMC_PLATFORM_BY_CHAIN: Record<string, string> = {
  ethereum: "ethereum",
  bsc: "binance-smart-chain",
  base: "base",
  arbitrum: "arbitrum",
  optimism: "optimism",
  polygon: "polygon-pos",
  avalanche: "avalanche",
  solana: "solana",
  tron: "tron",
};

const MAP_URL = "https://pro-api.coinmarketcap.com/v1/cryptocurrency/map?listing_status=active&limit=5000";
const INFO_URL = "https://pro-api.coinmarketcap.com/v2/cryptocurrency/info";

export type CmcFetch = (url: string, init?: RequestInit) => Promise<Response>;

let missingKeyLogged = false;

function resetMissingKeyLogForTests(): void {
  missingKeyLogged = false;
}

export function __testOnlyResetMissingKeyLog(): void {
  resetMissingKeyLogForTests();
}

type MapEntry = { id: number; symbol: string; platform?: { slug?: string; token_address?: string } | null };

function indexMap(entries: MapEntry[]): {
  byPlatformAddress: Map<string, number>;
  bySymbol: Map<string, number[]>;
} {
  const byPlatformAddress = new Map<string, number>();
  const bySymbol = new Map<string, number[]>();
  for (const entry of entries) {
    const sym = entry.symbol.trim().toUpperCase();
    const list = bySymbol.get(sym) ?? [];
    list.push(entry.id);
    bySymbol.set(sym, list);
    const platform = entry.platform;
    if (platform?.slug && platform.token_address) {
      const key = `${platform.slug.toLowerCase()}\0${platform.token_address.toLowerCase()}`;
      if (!byPlatformAddress.has(key)) byPlatformAddress.set(key, entry.id);
    }
  }
  return { byPlatformAddress, bySymbol };
}

async function fetchMap(fetchImpl: CmcFetch, apiKey: string): Promise<MapEntry[]> {
  const response = await fetchImpl(MAP_URL, { headers: { "X-CMC_PRO_API_KEY": apiKey, Accept: "application/json" } });
  if (!response.ok) throw new Error(`CMC map HTTP ${response.status}`);
  const body = (await response.json()) as { data?: MapEntry[] };
  return body.data ?? [];
}

async function fetchInfoByAddress(
  fetchImpl: CmcFetch,
  apiKey: string,
  platform: string,
  address: string,
): Promise<number | null> {
  const url = `${INFO_URL}?address=${encodeURIComponent(address)}&platform=${encodeURIComponent(platform)}`;
  const response = await fetchImpl(url, { headers: { "X-CMC_PRO_API_KEY": apiKey, Accept: "application/json" } });
  if (response.status === 400) return null;
  if (!response.ok) throw new Error(`CMC info HTTP ${response.status}`);
  const body = (await response.json()) as { data?: Record<string, { id?: number }> };
  const ids = Object.values(body.data ?? {});
  if (ids.length !== 1) return null;
  const id = ids[0]?.id;
  return typeof id === "number" && id > 0 ? id : null;
}

type AssetNeedingUcid = {
  asset_id: number;
  symbol: string;
  chain_id: string | null;
  address: string | null;
};

async function loadAssetsNeedingUcid(pool: Pool): Promise<AssetNeedingUcid[]> {
  const result = await pool.query<AssetNeedingUcid>(`
    SELECT a.id AS asset_id, a.symbol,
           (SELECT ac.chain_id FROM v3.asset_contract ac WHERE ac.asset_id = a.id AND ac.address IS NOT NULL ORDER BY ac.chain_id LIMIT 1) AS chain_id,
           (SELECT ac.address FROM v3.asset_contract ac WHERE ac.asset_id = a.id AND ac.address IS NOT NULL ORDER BY ac.chain_id LIMIT 1) AS address
    FROM v3.asset a
    WHERE a.ucid IS NULL
    ORDER BY a.id
  `);
  return result.rows;
}

async function applyUcids(pool: Pool, pairs: Array<{ assetId: number; ucid: number }>): Promise<number> {
  if (!pairs.length) return 0;
  const result = await pool.query(
    `UPDATE v3.asset AS a SET ucid = row.ucid, updated_at = NOW()
     FROM unnest($1::bigint[], $2::int[]) AS row(asset_id, ucid)
     WHERE a.id = row.asset_id AND a.ucid IS NULL`,
    [pairs.map((row) => row.assetId), pairs.map((row) => row.ucid)],
  );
  return result.rowCount ?? 0;
}

/** Fill missing ucids using CMC map + per-contract info. Skipped when CMC_API_KEY is unset. */
export async function fillMissingUcids(options?: { pool?: Pool; fetchImpl?: CmcFetch; symbols?: string[] }): Promise<number> {
  const pool = options?.pool ?? getPool();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const apiKey = process.env.CMC_API_KEY?.trim();
  if (!apiKey) {
    if (!missingKeyLogged) {
      missingKeyLogged = true;
      console.log("[cmc] CMC_API_KEY is unset; skipping ucid backfill");
    }
    return 0;
  }

  let rows = await loadAssetsNeedingUcid(pool);
  if (options?.symbols?.length) {
    const allow = new Set(options.symbols);
    rows = rows.filter((row) => allow.has(row.symbol));
  }
  if (!rows.length) return 0;

  const mapEntries = await fetchMap(fetchImpl, apiKey);
  const { byPlatformAddress, bySymbol } = indexMap(mapEntries);
  const updates: Array<{ assetId: number; ucid: number }> = [];

  for (const row of rows) {
    let ucid: number | null = null;
    const platform = row.chain_id ? CMC_PLATFORM_BY_CHAIN[row.chain_id] : undefined;
    const address = row.address?.trim();
    if (platform && address) {
      ucid = byPlatformAddress.get(`${platform}\0${address.toLowerCase()}`) ?? null;
      if (ucid === null) {
        try {
          ucid = await fetchInfoByAddress(fetchImpl, apiKey, platform, address);
        } catch {
          ucid = null;
        }
      }
    }
    if (ucid === null) {
      const matches = bySymbol.get(row.symbol.trim().toUpperCase()) ?? [];
      if (matches.length === 1) ucid = matches[0] ?? null;
    }
    if (ucid !== null) updates.push({ assetId: row.asset_id, ucid });
  }

  return applyUcids(pool, updates);
}
