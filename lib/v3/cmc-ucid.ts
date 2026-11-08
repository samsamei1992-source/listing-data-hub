/** CoinMarketCap ucid backfill for v3.asset (never overwrites an existing ucid). */
import type { Pool } from "pg";

import { getPool } from "../db";
import { cmcMatchesContract } from "../alpha/asset-identity";
import { assetAddressKey, reviewedAsset } from "../alpha/reviewed-assets";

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

const MAP_PAGE_LIMIT = 5000;
const INFO_URL = "https://pro-api.coinmarketcap.com/v2/cryptocurrency/info";
const UCID_FILL_STATE_KEY = "cmc_ucid_fill_state";

export type CmcFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type UcidFillState = {
  mapStart: number;
  assetOffset: number;
  mapComplete: boolean;
};

export type UcidFillSummary = {
  filled: number;
  stillMissing: number;
  done: boolean;
  mapStart: number;
  assetOffset: number;
  mapComplete: boolean;
};

let missingKeyLogged = false;

function resetMissingKeyLogForTests(): void {
  missingKeyLogged = false;
}

export function __testOnlyResetMissingKeyLog(): void {
  resetMissingKeyLogForTests();
}

type MapEntry = { id: number; symbol: string; platform?: { slug?: string; token_address?: string } | null };

type MapIndex = {
  byPlatformAddress: Map<string, number | null>;
  bySymbol: Map<string, number[]>;
};

type AssetNeedingUcid = { asset_id: number; symbol: string };

type AssetContract = { asset_id: number; chain_id: string; address: string };

function mapUrl(start: number): string {
  return `https://pro-api.coinmarketcap.com/v1/cryptocurrency/map?listing_status=active&start=${start}&limit=${MAP_PAGE_LIMIT}`;
}

function mergeMapEntries(index: MapIndex, entries: MapEntry[]): void {
  for (const entry of entries) {
    const sym = entry.symbol.trim().toUpperCase();
    const list = index.bySymbol.get(sym) ?? [];
    list.push(entry.id);
    index.bySymbol.set(sym, list);
    const platform = entry.platform;
    if (platform?.slug && platform.token_address) {
      const key = `${platform.slug.toLowerCase()}\0${assetAddressKey(platform.token_address)}`;
      const previous = index.byPlatformAddress.get(key);
      index.byPlatformAddress.set(key, previous === undefined || previous === entry.id ? entry.id : null);
    }
  }
}

async function fetchMapPage(fetchImpl: CmcFetch, apiKey: string, start: number): Promise<MapEntry[]> {
  const response = await fetchImpl(mapUrl(start), {
    headers: { "X-CMC_PRO_API_KEY": apiKey, Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`CMC map HTTP ${response.status}`);
  const body = (await response.json()) as { data?: MapEntry[] };
  return body.data ?? [];
}

async function fetchInfoByAddress(
  fetchImpl: CmcFetch,
  apiKey: string,
  platform: string,
  address: string,
  chain: string,
): Promise<number | null> {
  const url = `${INFO_URL}?address=${encodeURIComponent(address)}&platform=${encodeURIComponent(platform)}`;
  const response = await fetchImpl(url, { headers: { "X-CMC_PRO_API_KEY": apiKey, Accept: "application/json" } });
  if (response.status === 400) return null;
  if (!response.ok) throw new Error(`CMC info HTTP ${response.status}`);
  const body = (await response.json()) as { data?: Record<string, { id?: number }> };
  const ids = Object.values(body.data ?? {});
  const matching = ids.filter(value => cmcMatchesContract(value, chain, address));
  if (matching.length !== 1) return null;
  const id = matching[0]?.id;
  return typeof id === "number" && id > 0 ? id : null;
}

async function loadState(pool: Pool): Promise<UcidFillState> {
  const result = await pool.query<{ value: unknown }>(
    "SELECT value FROM v3.app_setting WHERE key = $1::text",
    [UCID_FILL_STATE_KEY],
  );
  const raw = result.rows[0]?.value;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const row = raw as Record<string, unknown>;
    return {
      mapStart: typeof row.mapStart === "number" && row.mapStart >= 1 ? row.mapStart : 1,
      assetOffset: typeof row.assetOffset === "number" && row.assetOffset >= 0 ? row.assetOffset : 0,
      mapComplete: row.mapComplete === true,
    };
  }
  return { mapStart: 1, assetOffset: 0, mapComplete: false };
}

async function saveState(pool: Pool, state: UcidFillState): Promise<void> {
  await pool.query(
    `INSERT INTO v3.app_setting (key, value, updated_at)
     VALUES ($1::text, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [UCID_FILL_STATE_KEY, JSON.stringify(state)],
  );
}

async function countMissingUcid(pool: Pool): Promise<number> {
  const result = await pool.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM v3.asset WHERE ucid IS NULL");
  return Number(result.rows[0]?.n ?? 0);
}

async function loadAssetsNeedingUcid(pool: Pool, offset: number, limit: number): Promise<AssetNeedingUcid[]> {
  const result = await pool.query<AssetNeedingUcid>(
    `SELECT a.id AS asset_id, a.symbol
     FROM v3.asset a
     WHERE a.ucid IS NULL
     ORDER BY a.id
     OFFSET $1::int LIMIT $2::int`,
    [offset, limit],
  );
  return result.rows;
}

async function loadContractsForAssets(pool: Pool, assetIds: number[]): Promise<Map<number, AssetContract[]>> {
  if (!assetIds.length) return new Map();
  const result = await pool.query<AssetContract>(
    `SELECT ac.asset_id, ac.chain_id, ac.address
     FROM v3.asset_contract ac
     WHERE ac.asset_id = ANY($1::bigint[]) AND ac.address IS NOT NULL
     ORDER BY ac.asset_id, ac.chain_id, ac.address`,
    [assetIds],
  );
  const grouped = new Map<number, AssetContract[]>();
  for (const row of result.rows) {
    const list = grouped.get(row.asset_id) ?? [];
    list.push(row);
    grouped.set(row.asset_id, list);
  }
  return grouped;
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

async function resolveUcid(
  asset: AssetNeedingUcid,
  contracts: AssetContract[],
  index: MapIndex,
  mapComplete: boolean,
  fetchImpl: CmcFetch,
  apiKey: string,
): Promise<number | null> {
  const verified = new Set<number>();
  for (const row of contracts) {
    const address = row.address?.trim();
    if (!address) continue;
    const reviewed = reviewedAsset(asset.symbol, row.chain_id, address);
    if (reviewed) { verified.add(reviewed.ucid); continue; }
    const platform = CMC_PLATFORM_BY_CHAIN[row.chain_id];
    if (!platform) continue;
    const fromMap = index.byPlatformAddress.get(`${platform}\0${assetAddressKey(address)}`);
    if (fromMap) { verified.add(fromMap); continue; }
    try {
      const fromInfo = await fetchInfoByAddress(fetchImpl, apiKey, platform, address, row.chain_id);
      if (fromInfo !== null) verified.add(fromInfo);
    } catch { /* A failed contract lookup cannot justify a ticker fallback. */ }
  }
  if (verified.size === 1) return [...verified][0]!;
  if (verified.size > 1 || contracts.some(row => row.address?.trim())) return null;
  if (!mapComplete) return null;
  const matches = index.bySymbol.get(asset.symbol.trim().toUpperCase()) ?? [];
  if (matches.length === 1) return matches[0] ?? null;
  return null;
}

/** One resumable cron step (fits within maxDuration). */
export async function runUcidFillStep(options?: {
  pool?: Pool;
  fetchImpl?: CmcFetch;
  deadlineMs?: number;
  assetBatchSize?: number;
}): Promise<UcidFillSummary> {
  const pool = options?.pool ?? getPool();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const deadline = options?.deadlineMs ?? Date.now() + 55_000;
  const assetBatchSize = options?.assetBatchSize ?? 40;
  const apiKey = process.env.CMC_API_KEY?.trim();
  if (!apiKey) {
    if (!missingKeyLogged) {
      missingKeyLogged = true;
      console.log("[cmc] CMC_API_KEY is unset; skipping ucid backfill");
    }
    const stillMissing = await countMissingUcid(pool);
    return { filled: 0, stillMissing, done: stillMissing === 0, mapStart: 1, assetOffset: 0, mapComplete: false };
  }

  const state = await loadState(pool);
  const index: MapIndex = { byPlatformAddress: new Map(), bySymbol: new Map() };
  let filled = 0;

  if (!state.mapComplete && state.mapStart > 1) {
    for (let backfillStart = 1; backfillStart < state.mapStart && Date.now() < deadline - 5_000; backfillStart += MAP_PAGE_LIMIT) {
      const backfill = await fetchMapPage(fetchImpl, apiKey, backfillStart);
      mergeMapEntries(index, backfill);
      if (backfill.length < MAP_PAGE_LIMIT) {
        state.mapComplete = true;
        state.mapStart = 1;
        break;
      }
    }
  }

  while (Date.now() < deadline - 3_000 && !state.mapComplete) {
    const page = await fetchMapPage(fetchImpl, apiKey, state.mapStart);
    if (!page.length) {
      state.mapComplete = true;
      state.mapStart = 1;
      break;
    }
    mergeMapEntries(index, page);
    if (page.length < MAP_PAGE_LIMIT) {
      state.mapComplete = true;
      state.mapStart = 1;
      break;
    }
    state.mapStart += page.length;
  }

  while (Date.now() < deadline - 2_000) {
    const assets = await loadAssetsNeedingUcid(pool, state.assetOffset, assetBatchSize);
    if (!assets.length) break;
    const contractsByAsset = await loadContractsForAssets(
      pool,
      assets.map((row) => row.asset_id),
    );
    const updates: Array<{ assetId: number; ucid: number }> = [];
    for (const asset of assets) {
      const ucid = await resolveUcid(
        asset,
        contractsByAsset.get(asset.asset_id) ?? [],
        index,
        state.mapComplete,
        fetchImpl,
        apiKey,
      );
      if (ucid !== null) updates.push({ assetId: asset.asset_id, ucid });
    }
    filled += await applyUcids(pool, updates);
    state.assetOffset += assets.length;
    if (assets.length < assetBatchSize) state.assetOffset = 0;
    if (assets.length < assetBatchSize) break;
  }

  const stillMissing = await countMissingUcid(pool);
  const done = stillMissing === 0 && state.assetOffset === 0 && state.mapComplete;
  await saveState(pool, state);
  return {
    filled,
    stillMissing,
    done,
    mapStart: state.mapStart,
    assetOffset: state.assetOffset,
    mapComplete: state.mapComplete,
  };
}

/** Immediate fill for a small set of symbols (e.g. after contract insert). Uses one map pass when time allows. */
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

  const index: MapIndex = { byPlatformAddress: new Map(), bySymbol: new Map() };
  let start = 1;
  for (;;) {
    const page = await fetchMapPage(fetchImpl, apiKey, start);
    if (!page.length) break;
    mergeMapEntries(index, page);
    if (page.length < MAP_PAGE_LIMIT) break;
    start += page.length;
  }

  let rows = await loadAssetsNeedingUcid(pool, 0, 10_000);
  if (options?.symbols?.length) {
    const allow = new Set(options.symbols);
    rows = rows.filter((row) => allow.has(row.symbol));
  }
  if (!rows.length) return 0;

  const contractsByAsset = await loadContractsForAssets(
    pool,
    rows.map((row) => row.asset_id),
  );
  const updates: Array<{ assetId: number; ucid: number }> = [];
  for (const asset of rows) {
    const ucid = await resolveUcid(asset, contractsByAsset.get(asset.asset_id) ?? [], index, true, fetchImpl, apiKey);
    if (ucid !== null) updates.push({ assetId: asset.asset_id, ucid });
  }
  return applyUcids(pool, updates);
}
