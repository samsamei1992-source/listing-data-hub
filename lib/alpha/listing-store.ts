import { getPool } from "../db";
import type { ChecklistRow } from "./types";
import { loadChecklist } from "./store";
import {
  emptyListingForm,
  emptyTokenForm,
  parseChainMap,
  parseListingForm,
  preferredChainId,
  type BundleContract,
  type BundleTokenInput,
  type ChainMap,
  type ListingForm,
} from "./bundle";

const CHAIN_MAP_KEY = "listing_chain_map";

export type ListingChain = { id: string; name: string; used: boolean };

export type ListingContext = {
  selectionId: string;
  name: string;
  chainMap: ChainMap;
  chains: ListingChain[];
  form: ListingForm;
  inputs: BundleTokenInput[];
};

function formKey(selectionId: string): string {
  return `listing_bundle:${selectionId}`;
}

async function readSetting(key: string): Promise<unknown> {
  const result = await getPool().query<{ value: unknown }>("SELECT value FROM v3.app_setting WHERE key = $1", [key]);
  return result.rows[0]?.value ?? null;
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  await getPool().query(
    `INSERT INTO v3.app_setting (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)],
  );
}

export async function loadChainMap(): Promise<ChainMap> {
  return parseChainMap(await readSetting(CHAIN_MAP_KEY));
}

/** Merges the posted chains into the global map. Chains omitted from the patch stay as they are. */
export async function saveChainMap(patch: ChainMap): Promise<ChainMap> {
  const current = await loadChainMap();
  const next: ChainMap = { ...current };
  for (const [id, entry] of Object.entries(patch)) {
    const chainId = id.trim();
    if (!chainId) continue;
    next[chainId] = { adminSymbol: entry.adminSymbol.trim(), alphaNetwork: entry.alphaNetwork.trim() };
  }
  await writeSetting(CHAIN_MAP_KEY, next);
  return next;
}

export async function saveListingForm(selectionId: string, form: ListingForm): Promise<void> {
  await writeSetting(formKey(selectionId), form);
}

type ContractSql = {
  canonical: string;
  chain_id: string;
  chain_name: string;
  kind: "native" | "token";
  contract_address: string;
  ambiguous: boolean;
  decimals: number | null;
};

type LogoSql = { canonical: string; variant: "png" | "svg"; content: Buffer; source_url: string | null };

function pairKey(canonical: string, chain: string, address: string): string {
  return `${canonical}\n${chain}\n${address}`;
}

function asBuffer(content: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content);
}

function checklistIndex(rows: ChecklistRow[]): Map<string, ChecklistRow> {
  return new Map(rows.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
}

/** Reads the selection, the global chain map, and the saved per-selection form. */
export async function loadListingContext(selectionId: string): Promise<ListingContext | null> {
  const checklist = await loadChecklist(selectionId);
  if (!checklist) return null;
  const canonicals = [...new Set(checklist.rows.map((row) => row.canonical))];
  const pool = getPool();
  const [contracts, logos, chains, chainMap, storedForm] = await Promise.all([
    pool.query<ContractSql>(
      `SELECT a.symbol AS canonical, c.id AS chain_id, c.name AS chain_name, ac.kind,
              COALESCE(ac.address, '') AS contract_address,
              (ac.status = 'ambiguous') AS ambiguous,
              CASE WHEN ac.verified_at IS NOT NULL THEN ac.decimals ELSE NULL END AS decimals
       FROM v3.asset a
       JOIN v3.asset_contract ac ON ac.asset_id = a.id
       JOIN v3.chain c ON c.id = ac.chain_id
       WHERE a.symbol = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<LogoSql>(
      `SELECT a.symbol AS canonical, l.variant, f.content, f.source_url
       FROM v3.logo l
       JOIN v3.logo_file f ON f.id = l.logo_file_id
       JOIN v3.asset a ON a.id = l.asset_id
       WHERE a.symbol = ANY($1::text[]) AND l.variant IN ('png', 'svg') AND f.content IS NOT NULL`,
      [canonicals],
    ),
    pool.query<{ id: string; name: string }>("SELECT id, name FROM v3.chain ORDER BY name"),
    loadChainMap(),
    readSetting(formKey(selectionId)),
  ]);

  const checks = checklistIndex(checklist.rows);
  const png = new Map<string, Buffer>();
  const svg = new Map<string, Buffer>();
  const sourceUrl = new Map<string, string>();
  for (const row of logos.rows) {
    const body = asBuffer(row.content);
    if (row.variant === "png" && !png.has(row.canonical)) png.set(row.canonical, body);
    if (row.variant === "svg" && !svg.has(row.canonical)) svg.set(row.canonical, body);
    if (row.source_url && !sourceUrl.has(row.canonical)) sourceUrl.set(row.canonical, row.source_url);
  }

  const grouped = new Map<string, BundleContract[]>();
  for (const row of contracts.rows) {
    const check = checks.get(pairKey(row.canonical, row.chain_name, row.contract_address));
    const contract: BundleContract = {
      chainId: row.chain_id,
      chainName: row.chain_name,
      kind: row.kind,
      contractAddress: row.contract_address,
      ambiguous: Boolean(row.ambiguous) || Boolean(check?.ambiguous),
      decimals: row.decimals === null || row.decimals === undefined ? null : Number(row.decimals),
      flags: check?.flags ?? "",
      checkedAt: check?.checkedAt ?? "",
      onchainName: check?.name ?? "",
      onchainSymbol: check?.onchainSymbol ?? "",
      rangoSupported: check?.rangoSupported ?? "",
      rangoRoute: check?.rangoRoute ?? "",
      kyberRoute: check?.kyberRoute ?? "",
      kyberImpact1k: check?.kyberImpact1k ?? "",
      kyberDexes: check?.kyberDexes ?? "",
      dexscreenerPairs: check?.dexscreenerPairs ?? "",
      dexscreenerTopPairUrl: check?.dexscreenerTopPairUrl ?? "",
      dexscreenerLiquidityUsd: check?.dexscreenerLiquidityUsd ?? "",
      dexscreenerVolume24hUsd: check?.dexscreenerVolume24hUsd ?? "",
      dexscreenerPairCreated: check?.dexscreenerPairCreated ?? "",
      logoSourceUrl: sourceUrl.get(row.canonical) ?? "",
    };
    const list = grouped.get(row.canonical) ?? [];
    list.push(contract);
    grouped.set(row.canonical, list);
  }

  const fa = new Map<string, { exchangeName: string; faName: string; faSymbol: string }>();
  for (const row of checklist.rows) {
    if (!fa.has(row.canonical)) fa.set(row.canonical, { exchangeName: row.exchangeName, faName: row.faName, faSymbol: row.faSymbol });
  }

  const form = parseListingForm(storedForm) ?? emptyListingForm();
  const used = new Set<string>();
  const inputs: BundleTokenInput[] = canonicals.map((canonical) => {
    const meta = fa.get(canonical);
    const tokenContracts = grouped.get(canonical) ?? [];
    for (const row of tokenContracts) used.add(row.chainId);
    const saved = form.tokens[canonical];
    const chainId = saved?.defaultChainId || preferredChainId(tokenContracts);
    form.tokens[canonical] = { ...emptyTokenForm(chainId), ...saved, defaultChainId: chainId, svgText: saved?.svgText ?? "" };
    return {
      canonical,
      exchangeName: meta?.exchangeName || canonical,
      faName: meta?.faName ?? "",
      faSymbol: meta?.faSymbol ?? "",
      png: png.get(canonical) ?? null,
      svg: svg.get(canonical) ?? null,
      contracts: tokenContracts,
    };
  });

  return {
    selectionId,
    name: checklist.name,
    chainMap,
    chains: chains.rows.map((row) => ({ id: row.id, name: row.name, used: used.has(row.id) })),
    form,
    inputs,
  };
}
