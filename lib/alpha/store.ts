import { ensureDecimals } from "../collector/decimals";
import { getJson } from "../collector/http";
import { getPool } from "../db";
import { contractRowsFromV3, loadSideFromV3 } from "./v3-read";
import { lookupCdn } from "../logos/inventory";
import { getSelection } from "../logos/store";
import { chainProfile, CHECK_BATCH, CHECK_BUDGET_MS, CATALOG_MS, STALE_MS } from "./chains";
import { nameKey, readNames } from "./identity";
import {
  fetchRangoBook,
  checkRangoContract,
  pause,
  quoteKyber,
  readLiquidity,
  readDexscreener,
  tidySourceError,
  type RangoToken,
} from "./markets";
import {
  buildFlags,
  chooseFa,
  parseBitpinCurrencies,
  parseTabdealCurrencies,
  parseWallexCurrencies,
  verdicts,
  type FaHit,
} from "./text";
import { ingestNobitexContent } from "../collector/nobitex-content";
import { resolveFa, withReference } from "./fa-generate";
import type { Checklist, ChecklistRow } from "./types";
import { reviewedAsset } from "./reviewed-assets";
import { needsChecklistCheck, retryableRangoError } from "./check-retry";
import { acquireRangoLease, releaseRangoLease } from "./rango-retry";
import { alphaNetworkSupported, readRangoAssessment, type RangoAssessment } from "./policy";
import { checkTradeTax, readTaxAssessment, type TaxAssessment } from "./trade-tax";

const CHAIN_ORDER = [
  "Ethereum",
  "BSC",
  "Base",
  "Arbitrum",
  "Polygon",
  "Optimism",
  "Avalanche",
  "Solana",
  "Tron",
  "TON",
  "Sui",
  "Aptos",
  "linea",
  "Sonic",
  "hyperevm",
];

type ContractRow = {
  canonical: string;
  chain: string;
  contractAddress: string;
  ambiguous: boolean;
};

type SavedCheck = {
  onchainName: string;
  onchainSymbol: string;
  nameNote: string;
  rangoSupported: string;
  rangoRoute: string;
  rangoError: string;
  rangoQuote?: RangoAssessment | null;
  kyberRoute: string;
  kyberImpact: string;
  kyberDexes: string;
  kyberError: string;
  dexPairs: string;
  dexSource?: string;
  dexPrimary?: Awaited<ReturnType<typeof readLiquidity>>;
  dexTopUrl: string;
  dexTopDex: string;
  dexLiquidity: string;
  dexVolume: string;
  dexCreated: string;
  dexError: string;
  dexCapped: boolean;
  taxCheck?: TaxAssessment | null;
  checkedAt: string;
};

type LogoAsset = { status: string; symbol: string; hasPng: boolean; hasSvg: boolean };

function pairKey(canonical: string, chain: string, address: string): string {
  return `${canonical}|${chain}|${address}`;
}

function logoOf(canonical: string, asset: LogoAsset | undefined): { path: string; status: string } {
  const cdn = lookupCdn(canonical);
  if (cdn) return { path: cdn.pngPath || cdn.svgPath, status: "on_cdn" };
  if (!asset) return { path: "", status: "unchecked" };
  const stem = asset.symbol || canonical.toLowerCase();
  if (asset.status === "found") {
    if (asset.hasPng) return { path: `crypto/${stem}.png`, status: "found" };
    if (asset.hasSvg) return { path: `crypto/${stem}.svg`, status: "found" };
    return { path: "", status: "found" };
  }
  if (asset.status === "missing" || asset.status === "ambiguous") return { path: "", status: asset.status };
  return { path: "", status: "unchecked" };
}

function links(chain: string, address: string, dexPage: string): Pick<ChecklistRow, "explorerUrl" | "dexscreenerUrl" | "rangoUrl" | "kyberUrl"> {
  const profile = chainProfile(chain);
  return {
    explorerUrl: address && profile?.explorer ? profile.explorer(address) : "",
    dexscreenerUrl: dexPage || (profile?.dex && address ? `https://dexscreener.com/${profile.dex}/${encodeURIComponent(address)}` : ""),
    rangoUrl: profile?.rango ? "https://app.rango.exchange" : "",
    kyberUrl: profile?.kyber ? `https://kyberswap.com/swap/${profile.kyber}` : "",
  };
}

async function contractRows(canonicals: string[]): Promise<ContractRow[]> {
  if (!canonicals.length) return [];
  const rows = await contractRowsFromV3(canonicals);
  const rank = (chain: string) => {
    const index = CHAIN_ORDER.indexOf(chain);
    return index === -1 ? 100 : index;
  };
  rows.sort(
    (a, b) =>
      a.canonical.localeCompare(b.canonical) || rank(a.chain) - rank(b.chain) || a.contractAddress.localeCompare(b.contractAddress),
  );
  return rows;
}

type StoredCheck = {
  canonical: string;
  chain: string;
  contract_address: string;
  onchain_name: string;
  onchain_symbol: string;
  name_note: string;
  rango_supported: string;
  rango_route: string;
  rango_error: string;
  rango_quote: RangoAssessment | null;
  kyber_route: string;
  kyber_impact: string;
  kyber_dexes: string;
  kyber_error: string;
  dex_pairs: string;
  dex_source: string;
  dex_top_url: string;
  dex_top_dex: string;
  dex_liquidity: string;
  dex_volume: string;
  dex_created: string;
  dex_error: string;
  dex_capped: boolean;
  tax_check: TaxAssessment | null;
  checked_at: Date | null;
};

function orphanToCheck(row: ContractRow, saved: SavedCheck): StoredCheck {
  return {
    canonical: row.canonical,
    chain: row.chain,
    contract_address: row.contractAddress,
    onchain_name: saved.onchainName,
    onchain_symbol: saved.onchainSymbol,
    name_note: saved.nameNote,
    rango_supported: saved.rangoSupported,
    rango_route: saved.rangoRoute,
    rango_error: saved.rangoError,
    rango_quote: saved.rangoQuote ?? null,
    kyber_route: saved.kyberRoute,
    kyber_impact: saved.kyberImpact,
    kyber_dexes: saved.kyberDexes,
    kyber_error: saved.kyberError,
    dex_pairs: saved.dexPairs,
    dex_source: saved.dexSource ?? "dexscreener",
    dex_top_url: saved.dexTopUrl,
    dex_top_dex: saved.dexTopDex,
    dex_liquidity: saved.dexLiquidity,
    dex_volume: saved.dexVolume,
    dex_created: saved.dexCreated,
    dex_error: saved.dexError,
    dex_capped: saved.dexCapped,
    tax_check: saved.taxCheck ?? null,
    checked_at: new Date(saved.checkedAt),
  };
}

async function loadSide(rows: ContractRow[]) {
  const side = await loadSideFromV3(rows);
  const [recheck, orphans] = await Promise.all([readJsonMap("alpha_recheck_after", rows.map((row) => row.canonical)), readJsonMap("alpha_orphan_check", rows.map((row) => pairKey(row.canonical, row.chain, row.contractAddress)))]);
  const checks = new Map(side.checks.rows.map((row) => [pairKey(row.canonical, row.chain, row.contract_address), row]));
  for (const row of rows) {
    const key = pairKey(row.canonical, row.chain, row.contractAddress);
    const stamp = recheck[row.canonical];
    const floor = Date.parse(typeof stamp === "string" ? stamp : "") || 0;
    const current = checks.get(key);
    const quoteBeforeRecheck = floor > 0 && [current?.rango_quote?.prices?.checkedAt, current?.rango_quote?.buy?.checkedAt, current?.rango_quote?.sell?.checkedAt]
      .some(at => at && Date.parse(at) <= floor);
    if (quoteBeforeRecheck || (current?.checked_at && current.checked_at.getTime() <= floor)) checks.delete(key);
    const orphan = asSavedCheck(orphans[key]);
    if (!orphan) continue;
    const checked = Date.parse(orphan.checkedAt);
    if (!Number.isFinite(checked) || checked <= floor) continue;
    const existing = checks.get(key);
    if (existing?.checked_at && existing.checked_at.getTime() > checked) continue;
    checks.set(key, orphanToCheck(row, orphan));
  }
  return { ...side, checks: { rows: [...checks.values()].filter((row) => row.checked_at) } };
}

function assemble(
  rows: ContractRow[],
  side: Awaited<ReturnType<typeof loadSide>>,
): ChecklistRow[] {
  const decimals = new Map(side.decimals.rows.map((row) => [`${row.chain}|${row.contract_address}`, row]));
  const checks = new Map(side.checks.rows.map((row) => [pairKey(row.canonical, row.chain, row.contract_address), row]));
  const logos = new Map(side.logos.rows.map((row) => [row.canonical, {
    status: row.status,
    symbol: row.symbol,
    hasPng: row.has_png,
    hasSvg: row.has_svg,
  } satisfies LogoAsset]));
  const faHits: FaHit[] = side.fa.rows.map((row) => ({
    exchange: row.exchange,
    symbol: row.symbol,
    faName: row.fa_name,
    faSymbol: row.fa_symbol,
    enName: row.en_name,
  }));
  return rows.map((row) => {
    const saved = checks.get(pairKey(row.canonical, row.chain, row.contractAddress));
    const decimal = decimals.get(`${row.chain}|${row.contractAddress}`);
    const live = chooseFa(row.canonical, withReference(row.canonical, faHits));
    let fa = resolveFa({
      canonical: row.canonical,
      onchainName: saved?.onchain_name ?? "",
      liveName: live.faName,
      liveSymbol: live.faSymbol,
      liveSource: live.faSource === "none" ? "" : live.faSource,
      liveEn: live.enName,
    });
    const reviewed = reviewedAsset(row.canonical, row.chain, row.contractAddress);
    if (reviewed) fa = { enName: reviewed.name, faName: reviewed.faName, faSymbol: reviewed.faSymbol, faSource: "reviewed", faSymbolSource: "reviewed" };
    const logo = logoOf(row.canonical, logos.get(row.canonical));
    const checkedAt = saved?.checked_at ? saved.checked_at.toISOString() : "";
    const decimalsText = decimal?.decimals == null ? "" : String(decimal.decimals);
    const flags = buildFlags({
      checked: Boolean(checkedAt),
      ambiguous: row.ambiguous,
      contractAddress: row.contractAddress,
      decimals: decimalsText,
      decimalsNote: decimal?.note ?? "",
      name: saved?.onchain_name ?? "",
      nameNote: saved?.name_note ?? "",
      onchainSymbol: saved?.onchain_symbol ?? "",
      canonical: row.canonical,
      faSource: fa.faName ? fa.faSource : "none",
      catalogLoaded: side.catalogLoaded,
      logoStatus: logo.status,
      rangoError: saved?.rango_error ?? "",
      kyberError: saved?.kyber_error ?? "",
      dexError: saved?.dex_error ?? "",
      dexCapped: saved?.dex_capped ?? false,
      taxError: saved?.tax_check?.error ?? "",
    });
    const base: ChecklistRow = {
      canonical: row.canonical,
      network: row.chain,
      contractAddress: row.contractAddress,
      ambiguous: row.ambiguous,
      decimals: decimalsText,
      name: saved?.onchain_name ?? "",
      onchainSymbol: saved?.onchain_symbol ?? "",
      exchangeName: fa.enName,
      faName: fa.faName,
      faSymbol: fa.faSymbol,
      faSource: fa.faSource,
      faSymbolSource: fa.faSymbolSource,
      logoPath: logo.path,
      logoStatus: logo.status,
      rangoSupported: saved?.rango_supported ?? "",
      rangoRoute: saved?.rango_route ?? "",
      rangoQuote: saved?.rango_quote ?? null,
      kyberRoute: saved?.kyber_route ?? "",
      kyberImpact1k: saved?.kyber_impact ?? "",
      kyberDexes: saved?.kyber_dexes ?? "",
      dexscreenerPairs: saved?.dex_pairs ?? "",
      liquiditySource: saved?.dex_source ?? "dexscreener",
      taxCheck: saved?.tax_check ?? null,
      dexscreenerTopPairUrl: saved?.dex_top_url ?? "",
      dexscreenerLiquidityUsd: saved?.dex_liquidity ?? "",
      dexscreenerVolume24hUsd: saved?.dex_volume ?? "",
      dexscreenerPairCreated: saved?.dex_created ?? "",
      dexscreenerTopDex: saved?.dex_top_dex ?? "",
      flags,
      checkedAt,
      info: "unchecked",
      dex: "unchecked",
      screen: "unchecked",
      ...links(row.chain, row.contractAddress, ""),
    };
    const badge = verdicts(base);
    return { ...base, ...badge };
  });
}

function pendingCount(rows: ChecklistRow[], cycleStartedAt?: number): number {
  const now = Date.now();
  return rows.filter(row => needsChecklistCheck(row, now, cycleStartedAt)).length;
}

export async function loadChecklist(selectionId: string): Promise<Checklist | null> {
  const selection = await getSelection(selectionId);
  if (!selection) return null;
  const contracts = await contractRows(selection.canonicals);
  return checklistForContracts(selection, contracts);
}

/** Read-only audit entry point; selections need not be created just to inspect tokens. */
export async function loadChecklistForTokens(canonicals: string[], name = "Binance Alpha audit"): Promise<Checklist> {
  return checklistForContracts({ id: "", name, canonicals }, await contractRows(canonicals));
}

async function checklistForContracts(selection: NonNullable<Awaited<ReturnType<typeof getSelection>>>, contracts: ContractRow[]): Promise<Checklist> {
  const side = await loadSide(contracts);
  const rows = assemble(contracts, side);
  const catalogError = await metaValue("fa_catalog_error");
  return {
    selectionId: selection.id,
    name: selection.name,
    rows,
    pending: pendingCount(rows),
    total: rows.length,
    catalogLoaded: side.catalogLoaded,
    catalogError: catalogError?.value ?? "",
  };
}

function settingText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return "";
}

async function metaValue(key: string): Promise<{ value: string; at: number } | null> {
  const result = await getPool().query<{ value: unknown; updated_at: Date }>(
    "SELECT value, updated_at FROM v3.app_setting WHERE key = $1",
    [key],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { value: settingText(row.value), at: row.updated_at.getTime() };
}

async function setMeta(key: string, value: string): Promise<void> {
  await getPool().query(
    `INSERT INTO v3.app_setting (key, value, updated_at) VALUES ($1, to_jsonb($2::text), NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [key, value],
  );
}

async function readJsonMap(key: string, requestedKeys: string[]): Promise<Record<string, unknown>> {
  if (!requestedKeys.length) return {};
  const result = await getPool().query<{ value: unknown }>(
    `SELECT COALESCE(jsonb_object_agg(wanted.key, setting.value -> wanted.key)
              FILTER (WHERE setting.value ? wanted.key), '{}'::jsonb) AS value
     FROM v3.app_setting setting CROSS JOIN unnest($2::text[]) AS wanted(key)
     WHERE setting.key = $1 AND jsonb_typeof(setting.value) = 'object'`,
    [key, [...new Set(requestedKeys)]],
  );
  const value = result.rows[0]?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

async function mergeJsonMap(key: string, patch: Record<string, unknown>): Promise<void> {
  await getPool().query(
    `INSERT INTO v3.app_setting (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE
     SET value = CASE
           WHEN jsonb_typeof(v3.app_setting.value) = 'object' THEN v3.app_setting.value || EXCLUDED.value
           ELSE EXCLUDED.value
         END,
         updated_at = NOW()`,
    [key, JSON.stringify(patch)],
  );
}

function asSavedCheck(value: unknown): SavedCheck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Partial<SavedCheck>;
  if (typeof row.checkedAt !== "string") return null;
  return {
    onchainName: row.onchainName ?? "",
    onchainSymbol: row.onchainSymbol ?? "",
    nameNote: row.nameNote ?? "",
    rangoSupported: row.rangoSupported ?? "",
    rangoRoute: row.rangoRoute ?? "",
    rangoError: row.rangoError ?? "",
    rangoQuote: readRangoAssessment(row.rangoQuote),
    kyberRoute: row.kyberRoute ?? "",
    kyberImpact: row.kyberImpact ?? "",
    kyberDexes: row.kyberDexes ?? "",
    kyberError: row.kyberError ?? "",
    dexPairs: row.dexPairs ?? "",
    dexSource: row.dexSource === "geckoterminal" ? "geckoterminal" : "dexscreener",
    dexPrimary: row.dexPrimary,
    dexTopUrl: row.dexTopUrl ?? "",
    dexTopDex: row.dexTopDex ?? "",
    dexLiquidity: row.dexLiquidity ?? "",
    dexVolume: row.dexVolume ?? "",
    dexCreated: row.dexCreated ?? "",
    dexError: row.dexError ?? "",
    dexCapped: row.dexCapped === true,
    taxCheck: readTaxAssessment(row.taxCheck),
    checkedAt: row.checkedAt,
  };
}

async function replaceCatalog(exchange: string, hits: FaHit[]): Promise<void> {
  const unique = new Map<string, FaHit>();
  for (const hit of hits) unique.set(hit.symbol.toUpperCase(), hit);
  const rows = [...unique.values()];
  if (!rows.length) return;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `WITH incoming AS (
         SELECT upper(symbol) AS symbol, fa_name, fa_symbol, en_name
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS t(symbol, fa_name, fa_symbol, en_name)
       ),
       resolved AS (
         SELECT DISTINCT ON (a.id) a.id AS asset_id, i.fa_name, i.fa_symbol, i.en_name
         FROM incoming i
         JOIN v3.asset a ON a.symbol = i.symbol
         ORDER BY a.id
       ),
       removed AS (
         DELETE FROM v3.exchange_asset_name n
         USING v3.exchange e
         WHERE n.exchange_id = e.id
           AND e.code = $1
           AND n.origin = 'exchange'
           AND NOT EXISTS (SELECT 1 FROM resolved r WHERE r.asset_id = n.asset_id)
       )
       INSERT INTO v3.exchange_asset_name (exchange_id, asset_id, en_name, fa_name, fa_symbol, origin, updated_at)
       SELECT e.id, r.asset_id, NULLIF(r.en_name, ''), NULLIF(r.fa_name, ''), NULLIF(r.fa_symbol, ''), 'exchange', NOW()
       FROM resolved r
       JOIN v3.exchange e ON e.code = $1
       ON CONFLICT (exchange_id, asset_id) DO UPDATE SET
         en_name = EXCLUDED.en_name,
         fa_name = EXCLUDED.fa_name,
         fa_symbol = EXCLUDED.fa_symbol,
         origin = 'exchange',
         updated_at = NOW()
       WHERE v3.exchange_asset_name.origin IS DISTINCT FROM 'manual'`,
      [
        exchange,
        rows.map((hit) => hit.symbol),
        rows.map((hit) => hit.faName),
        rows.map((hit) => hit.faSymbol),
        rows.map((hit) => hit.enName),
      ],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function refreshCatalogs(deadline: number): Promise<void> {
  const age = await getPool().query<{ at: Date | null }>(
    `SELECT MAX(n.updated_at) AS at
     FROM v3.exchange_asset_name n
     JOIN v3.exchange e ON e.id = n.exchange_id
     WHERE e.code = ANY($1::text[]) AND n.origin = 'exchange'`,
    [["wallex", "bitpin", "tabdeal"]],
  );
  const at = age.rows[0]?.at?.getTime() ?? 0;
  if (at && Date.now() - at < CATALOG_MS) return;
  const recent = await metaValue("fa_catalog_error");
  if (!at && recent && Date.now() - recent.at < 10 * 60 * 1000) return;
  const sources: { exchange: string; url: string; parse: (payload: unknown) => FaHit[] }[] = [
    { exchange: "wallex", url: "https://api.wallex.ir/v1/currencies", parse: parseWallexCurrencies },
    { exchange: "bitpin", url: "https://api.bitpin.ir/v4/mkt/currencies/", parse: parseBitpinCurrencies },
    { exchange: "tabdeal", url: "https://api-web.tabdeal.org/treasury/currencies/static/", parse: parseTabdealCurrencies },
  ];
  const errors: string[] = [];
  if (Date.now() <= deadline) {
    try {
      const rows = await ingestNobitexContent();
      if (!rows.length) errors.push("nobitex: empty catalog");
    } catch (error) {
      errors.push(`nobitex: ${error instanceof Error ? error.message : "failed"}`.slice(0, 160));
    }
  }
  for (const source of sources) {
    if (Date.now() > deadline) break;
    try {
      const hits = source.parse(await getJson(source.url, undefined, 15_000));
      if (hits.length) await replaceCatalog(source.exchange, hits);
      else errors.push(`${source.exchange}: empty catalog`);
    } catch (error) {
      errors.push(`${source.exchange}: ${error instanceof Error ? error.message : "failed"}`.slice(0, 160));
    }
  }
  await setMeta("fa_catalog_error", errors.join(" | ").slice(0, 400));
}

export async function loadRangoForContracts(rows: Pick<ContractRow, "chain" | "contractAddress">[]): Promise<RangoToken[]> {
  const blockchains = [...new Set(rows.map((row) => chainProfile(row.chain)?.rango).filter((chain): chain is string => !!chain))];
  if (!blockchains.length) return [];
  const addresses = [...new Set([...rows.map((row) => row.contractAddress), ...rows.map(row => chainProfile(row.chain)?.usdt).filter((address): address is string => !!address)])];
  const result = await getPool().query<{ blockchain: string; address: string; symbol: string }>(
    `SELECT blockchain, address, symbol FROM v3.rango_token
     WHERE blockchain = ANY($1::text[])
       AND (address = ANY($2::text[]) OR address = '' OR upper(symbol) = 'USDT'
            OR (left(address, 2) = '0x' AND lower(address) = ANY($3::text[])))`,
    [blockchains, addresses, addresses.filter((address) => address.startsWith("0x")).map((address) => address.toLowerCase())],
  );
  return result.rows;
}

async function saveRango(tokens: RangoToken[]): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM v3.rango_token");
    for (let index = 0; index < tokens.length; index += 500) {
      const slice = tokens.slice(index, index + 500);
      await client.query(
        `INSERT INTO v3.rango_token (blockchain, address, symbol, fetched_at)
         SELECT blockchain, address, symbol, NOW()
         FROM UNNEST($1::text[], $2::text[], $3::text[]) AS t(blockchain, address, symbol)
         ON CONFLICT (blockchain, address) DO UPDATE SET symbol = EXCLUDED.symbol, fetched_at = EXCLUDED.fetched_at`,
        [slice.map((row) => row.blockchain), slice.map((row) => row.address), slice.map((row) => row.symbol)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function refreshRango(rows: ContractRow[], deadline: number, force = false): Promise<{ tokens: RangoToken[]; available: boolean; error: string; retryAfterMs?: number }> {
  const age = await getPool().query<{ at: Date | null; available: boolean }>("SELECT MAX(fetched_at) AS at, COUNT(*) > 0 AS available FROM v3.rango_token");
  const available = age.rows[0]?.available ?? false;
  const at = age.rows[0]?.at?.getTime() ?? 0;
  if (!force && at && Date.now() - at < STALE_MS) return { tokens: await loadRangoForContracts(rows), available, error: "" };
  const recent = await metaValue("rango_meta_error");
  if (!force && recent?.value && !retryableRangoError(recent.value) && Date.now() - recent.at < 10 * 60 * 1000) {
    return { tokens: await loadRangoForContracts(rows), available, error: recent.value };
  }
  if (Date.now() > deadline - 8_000) return { tokens: await loadRangoForContracts(rows), available, error: "skipped rango meta to stay inside the batch" };
  const book = await fetchRangoBook(deadline - 3000);
  if (book.tokens.length) {
    await saveRango(book.tokens);
    await setMeta("rango_meta_error", "");
    return { tokens: await loadRangoForContracts(rows), available: true, error: "" };
  }
  await setMeta("rango_meta_error", book.error || "rango meta was empty");
  return { tokens: await loadRangoForContracts(rows), available, error: book.error || "rango meta was empty", retryAfterMs: book.retryAfterMs };
}

function finite(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nonNegative(value: string): number | null {
  const number = finite(value);
  return number != null && number >= 0 ? number : null;
}

function yesNoFlag(value: string): boolean | null {
  if (value === "yes") return true;
  if (value === "no") return false;
  return null;
}

function createdAt(value: string): Date | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Postgres cannot infer parameter types in an INSERT…SELECT select list; every placeholder must be cast. */
export const insertDexCheckSql = `
  INSERT INTO v3.dex_check (
     asset_contract_id, data_source_id, checked_at, has_market, route_found, price_impact_1k_pct,
     pair_count, liquidity_usd, volume_24h_usd, top_pair_url, top_dex, dex_names, pair_created_at,
     results_capped, error, run_id, quote_details
   )
   SELECT $1::bigint, s.id, NOW(), $3::boolean, $4::boolean, $5::numeric, $6::int, $7::numeric, $8::numeric,
          $9::text, $10::text,
          CASE WHEN $11::text = '' THEN NULL ELSE string_to_array($11::text, '|') END,
          $12::timestamptz, $13::boolean, NULLIF($14::text, ''), $2::bigint, $16::jsonb
   FROM v3.data_source s
   WHERE s.code = $15::text
`;

export const removeOrphanCheckKeySql = `
  UPDATE v3.app_setting
  SET value = value - $1::text, updated_at = NOW()
  WHERE key = 'alpha_orphan_check' AND jsonb_typeof(value) = 'object'
`;

/** Highest $n in sql; throws when any $1..$n is missing (Postgres then cannot type skipped slots). */
export function sqlBindCount(sql: string): number {
  const indices = new Set<number>();
  for (const match of sql.matchAll(/\$(\d+)/g)) {
    indices.add(Number(match[1]));
  }
  if (!indices.size) return 0;
  const max = Math.max(...indices);
  for (let i = 1; i <= max; i++) {
    if (!indices.has(i)) {
      throw new Error(`SQL uses $${max} but never references $${i}`);
    }
  }
  return max;
}

async function insertDex(
  client: import("pg").PoolClient,
  contractId: string,
  runId: string,
  code: string,
  row: {
    hasMarket: boolean | null;
    routeFound: boolean | null;
    impact: number | null;
    pairCount: number | null;
    liquidity: number | null;
    volume: number | null;
    topUrl: string | null;
    topDex: string | null;
    dexNames: string | null;
    createdAt: Date | null;
    capped: boolean;
    error: string | null;
    quoteDetails?: RangoAssessment | TaxAssessment | null;
  },
): Promise<void> {
  await client.query(
    insertDexCheckSql,
    [
      contractId,
      runId,
      row.hasMarket,
      row.routeFound,
      row.impact,
      row.pairCount,
      row.liquidity,
      row.volume,
      row.topUrl,
      row.topDex,
      row.dexNames ?? "",
      row.createdAt,
      row.capped,
      row.error ?? "",
      code,
      row.quoteDetails ? JSON.stringify(row.quoteDetails) : null,
    ],
  );
}

async function saveProviderReading(contractId: string, code: string, reading: Parameters<typeof insertDex>[4]): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const run = await client.query<{ id: string }>(
      `INSERT INTO v3.run (job, status, started_at, finished_at) VALUES ('dex_checks', $1::v3.run_status, NOW(), NOW()) RETURNING id::text`,
      [reading.error ? "partial" : "ok"],
    );
    await insertDex(client, contractId, run.rows[0]!.id, code, reading);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

const EMPTY_READING = { hasMarket: null, routeFound: null, impact: null, pairCount: null, liquidity: null,
  volume: null, topUrl: null, topDex: null, dexNames: null, createdAt: null, capped: false, error: null };

export async function saveRangoReading(contractId: string, reading: { supported: string; route: string; error: string; quote?: RangoAssessment | null }): Promise<void> {
  await saveProviderReading(contractId, "rango", { ...EMPTY_READING,
    hasMarket: yesNoFlag(reading.supported), routeFound: yesNoFlag(reading.route), error: reading.error || null,
    quoteDetails: reading.quote ?? null });
}

export async function saveDexscreenerReading(contractId: string, reading: Awaited<ReturnType<typeof readLiquidity>>): Promise<void> {
  if (reading.primary) await saveDexscreenerReading(contractId, reading.primary);
  const pairs = finite(reading.pairs);
  await saveProviderReading(contractId, reading.source ?? "dexscreener", { ...EMPTY_READING,
    hasMarket: pairs == null ? null : pairs > 0, pairCount: pairs, liquidity: nonNegative(reading.liquidity),
    volume: nonNegative(reading.volume), topUrl: reading.topUrl || null, topDex: reading.topDex || null,
    createdAt: createdAt(reading.created), capped: reading.capped, error: reading.error || null });
}

async function saveCheck(row: ContractRow, saved: SavedCheck): Promise<void> {
  const key = pairKey(row.canonical, row.chain, row.contractAddress);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const contract = await client.query<{ id: string }>(
      `SELECT ac.id::text
       FROM v3.asset_contract ac
       JOIN v3.asset a ON a.id = ac.asset_id
       JOIN v3.chain c ON c.id = ac.chain_id
       WHERE a.symbol = $1::text
         AND c.name = $2::text
         AND (
           ($3::text = '' AND ac.address IS NULL)
           OR ac.address = $3::text
           OR (left(ac.address, 2) = '0x' AND lower(ac.address) = lower($3::text))
         )
       ORDER BY ac.id
       LIMIT 1`,
      [row.canonical, row.chain, row.contractAddress],
    );
    const contractId = contract.rows[0]?.id;
    if (!contractId) {
      await client.query(
        `INSERT INTO v3.app_setting (key, value, updated_at)
         VALUES ('alpha_orphan_check', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
         SET value = CASE
               WHEN jsonb_typeof(v3.app_setting.value) = 'object' THEN v3.app_setting.value || EXCLUDED.value
               ELSE EXCLUDED.value
             END,
             updated_at = NOW()`,
        [JSON.stringify({ [key]: saved })],
      );
      await client.query("COMMIT");
      return;
    }
    const run = await client.query<{ id: string }>(
      `INSERT INTO v3.run (job, status, started_at, finished_at)
       VALUES ('dex_checks', 'ok', NOW(), NOW())
       RETURNING id::text`,
    );
    const runId = run.rows[0]?.id;
    if (!runId) throw new Error("dex check run did not return an id");
    const pairs = finite(saved.dexPairs);
    const pairCount = pairs != null && Number.isInteger(pairs) && pairs >= 0 ? pairs : null;
    await insertDex(client, contractId, runId, "rango", {
      hasMarket: yesNoFlag(saved.rangoSupported),
      routeFound: yesNoFlag(saved.rangoRoute),
      impact: null,
      pairCount: null,
      liquidity: null,
      volume: null,
      topUrl: null,
      topDex: null,
      dexNames: null,
      createdAt: null,
      capped: false,
      error: saved.rangoError || null,
      quoteDetails: saved.rangoQuote ?? null,
    });
    await insertDex(client, contractId, runId, "kyberswap", {
      hasMarket: null,
      routeFound: yesNoFlag(saved.kyberRoute),
      impact: finite(saved.kyberImpact),
      pairCount: null,
      liquidity: null,
      volume: null,
      topUrl: null,
      topDex: null,
      dexNames: saved.kyberDexes.split("|").map((part) => part.trim()).filter(Boolean).join("|") || null,
      createdAt: null,
      capped: false,
      error: saved.kyberError || null,
    });
    if (saved.dexPrimary) {
      const primary = saved.dexPrimary;
      const count = finite(primary.pairs);
      await insertDex(client, contractId, runId, "dexscreener", { ...EMPTY_READING,
        hasMarket: count == null ? null : count > 0, pairCount: count, liquidity: nonNegative(primary.liquidity),
        volume: nonNegative(primary.volume), topUrl: primary.topUrl || null, topDex: primary.topDex || null,
        createdAt: createdAt(primary.created), capped: primary.capped, error: primary.error || null });
    }
    await insertDex(client, contractId, runId, saved.dexSource === "geckoterminal" ? "geckoterminal" : "dexscreener", {
      hasMarket: pairCount == null ? null : pairCount > 0,
      routeFound: null,
      impact: null,
      pairCount,
      liquidity: nonNegative(saved.dexLiquidity),
      volume: nonNegative(saved.dexVolume),
      topUrl: saved.dexTopUrl || null,
      topDex: saved.dexTopDex || null,
      dexNames: null,
      createdAt: createdAt(saved.dexCreated),
      capped: saved.dexCapped,
      error: saved.dexError || null,
    });
    if (saved.taxCheck) {
      await insertDex(client, contractId, runId, "honeypot", { ...EMPTY_READING,
        error: saved.taxCheck.error || null, quoteDetails: saved.taxCheck });
    }
    await client.query(
      `UPDATE v3.asset_contract
       SET onchain_name = COALESCE(NULLIF($2::text, ''), onchain_name),
           onchain_symbol = COALESCE(NULLIF($3::text, ''), onchain_symbol),
           status_note = CASE WHEN $4::text = '' THEN status_note ELSE $4::text END,
           updated_at = NOW()
       WHERE id = $1::bigint`,
      [contractId, saved.onchainName, saved.onchainSymbol, saved.nameNote],
    );
    await client.query(removeOrphanCheckKeySql, [key]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function runChecklistBatch(selectionId: string, reset: boolean, cycleStartedAt?: number): Promise<(Checklist & { checkedNow: number }) | null> {
  const selection = await getSelection(selectionId);
  if (!selection) return null;
  const deadline = Date.now() + CHECK_BUDGET_MS;
  if (reset) {
    const stamp = new Date().toISOString();
    const patch: Record<string, string> = {};
    for (const canonical of selection.canonicals) patch[canonical] = stamp;
    await mergeJsonMap("alpha_recheck_after", patch);
  }
  const contracts = await contractRows(selection.canonicals);
  const current = await checklistForContracts(selection, contracts);
  const byKey = new Map(current.rows.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
  // Fresh failed attempts remain pending; rate limits must not count as completed checks.
  const todo = contracts.filter(row => {
    if (!alphaNetworkSupported(row.chain)) return false;
    const checked = byKey.get(pairKey(row.canonical, row.chain, row.contractAddress));
    return !checked || needsChecklistCheck(checked, Date.now(), cycleStartedAt);
  }).slice(0, CHECK_BATCH);
  if (!todo.length || Date.now() > deadline - 5_000) {
    return { ...current, pending: pendingCount(current.rows, cycleStartedAt), checkedNow: 0 };
  }
  const reserved = await acquireRangoLease();
  if (!reserved.lease) return { ...current, checkedNow: 0, retryAfterMs: reserved.retryAfterMs,
    retryReason: "Waiting for Rango's shared request allowance" };
  const lease = reserved.lease;
  let retryError = "", retryAfterMs: number | undefined;
  let checkedNow = 0;
  try {
    await refreshCatalogs(deadline);
    // Skip Rango catalog reads and refreshes when there are no pending contracts.
    const rango = await refreshRango(todo, deadline, reset);
    try {
      await ensureDecimals(
        todo.map((row) => ({ chain: row.chain, contractAddress: row.contractAddress })),
        Math.min(deadline - 20_000, Date.now() + 8_000),
      );
    } catch {
      // A decimals miss does not block the other checks.
    }
    const [names, readings] = await Promise.all([
      readNames(todo.map(row => ({ chain: row.chain, address: row.contractAddress }))),
      Promise.all(todo.map(async row => [pairKey(row.canonical, row.chain, row.contractAddress), await readDexscreener(row.chain, row.contractAddress)] as const)),
    ]);
    const dex = new Map(readings);
    for (const row of todo) {
      if (Date.now() > deadline - 3_000) break;
      const decimal = await getPool().query<{ decimals: number | null }>(
        `SELECT ac.decimals
         FROM v3.asset_contract ac
         JOIN v3.chain c ON c.id = ac.chain_id
         WHERE c.name = $1::text
           AND ac.verified_at IS NOT NULL
           AND (
             ($2::text = '' AND ac.address IS NULL)
             OR ac.address = $2::text
             OR (left(ac.address, 2) = '0x' AND lower(ac.address) = lower($2::text))
           )
         ORDER BY ac.id
         LIMIT 1`,
        [row.chain, row.contractAddress],
      );
      let rangoSupported = "";
      let rangoRoute = "";
      let rangoError = "";
      let rangoQuote: RangoAssessment | null = null;
      if (!row.contractAddress && !row.chain) {
        rangoError = "no contract";
      } else if (!rango.available || retryableRangoError(rango.error)) {
        rangoError = tidySourceError(rango.error || "rango meta has no tokens");
        retryAfterMs = rango.retryAfterMs;
      } else {
        if (Date.now() < deadline - 4_000) {
          const previous = byKey.get(pairKey(row.canonical, row.chain, row.contractAddress))?.rangoQuote;
          const quoted = await checkRangoContract(row.chain, row.contractAddress, row.canonical, rango, deadline - 3000, decimal.rows[0]?.decimals ?? null, previous);
          rangoSupported = quoted.supported;
          rangoRoute = quoted.route;
          rangoError = quoted.error;
          rangoQuote = quoted.quote ?? null;
          if (retryableRangoError(quoted.error)) {
            retryError = quoted.error;
            retryAfterMs = quoted.retryAfterMs;
          } else await pause(1500);
        } else rangoError = "skipped rango quote to stay inside the batch";
      }
      if (retryableRangoError(rangoError)) retryError = rangoError;
      const previous = byKey.get(pairKey(row.canonical, row.chain, row.contractAddress));
      const [kyber, taxCheck] = await Promise.all([
        quoteKyber(row.chain, row.contractAddress, decimal.rows[0]?.decimals ?? null, deadline),
        checkTradeTax(row.chain, row.contractAddress, previous?.taxCheck, deadline),
      ]);
      let screen = dex.get(pairKey(row.canonical, row.chain, row.contractAddress));
      if (rangoRoute === "yes" && !screen?.liquidity && Date.now() < deadline - 8000) {
        screen = await readLiquidity(row.chain, row.contractAddress, screen);
      }
      const named = names.get(nameKey(row.chain, row.contractAddress)) ?? { name: "", symbol: "", note: "" };
      await saveCheck(row, {
        onchainName: named.name,
        onchainSymbol: named.symbol,
        nameNote: named.note,
        rangoSupported,
        rangoRoute,
        rangoError,
        rangoQuote,
        kyberRoute: kyber.route,
        kyberImpact: kyber.impact,
        kyberDexes: kyber.dexes,
        kyberError: kyber.error,
        dexPairs: screen?.pairs ?? "",
        dexSource: screen?.source ?? "dexscreener",
        dexPrimary: screen?.primary,
        dexTopUrl: screen?.topUrl ?? "",
        dexTopDex: screen?.topDex ?? "",
        dexLiquidity: screen?.liquidity ?? "",
        dexVolume: screen?.volume ?? "",
        dexCreated: screen?.created ?? "",
        dexError: screen?.error ?? "",
        dexCapped: screen?.capped ?? false,
        taxCheck,
        checkedAt: new Date().toISOString(),
      });
      checkedNow += 1;
      // Do not overwrite the remaining rows with the same provider outage.
      if (retryError) break;
    }
  } finally {
    const cooldown = await releaseRangoLease(lease, retryError, retryAfterMs);
    retryAfterMs = cooldown || undefined;
  }
  // Only this small batch can have changed. Keep the other checklist rows
  // from this request instead of downloading the full selection again.
  const refreshed = assemble(todo, await loadSide(todo));
  const refreshedByKey = new Map(refreshed.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
  const rows = current.rows.map((row) => refreshedByKey.get(pairKey(row.canonical, row.network, row.contractAddress)) ?? row);
  return { ...current, rows, pending: pendingCount(rows, cycleStartedAt), checkedNow,
    ...(retryAfterMs ? { retryAfterMs, retryReason: "Rango is temporarily unavailable; checks will retry" } : {}) };
}
