import { ensureDecimals } from "../collector/decimals";
import { getJson } from "../collector/http";
import { getPool } from "../db";
import { readSchema } from "../read-schema";
import { contractRowsFromV3, loadSideFromV3 } from "./v3-read";
import { lookupCdn } from "../logos/inventory";
import { getSelection } from "../logos/store";
import { chainProfile, CHECK_BATCH, CHECK_BUDGET_MS, CATALOG_MS, STALE_MS } from "./chains";
import { nameKey, readNames } from "./identity";
import {
  fetchRangoBook,
  findRangoToken,
  pause,
  quoteKyber,
  quoteRango,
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
import { ingestNobitexContent, primeNobitexLexicon } from "../collector/nobitex-content";
import { resolveFa, withReference } from "./fa-generate";
import type { Checklist, ChecklistRow } from "./types";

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
  kyberRoute: string;
  kyberImpact: string;
  kyberDexes: string;
  kyberError: string;
  dexPairs: string;
  dexTopUrl: string;
  dexTopDex: string;
  dexLiquidity: string;
  dexVolume: string;
  dexCreated: string;
  dexError: string;
  dexCapped: boolean;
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
  if ((await readSchema()) === "v3") {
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
  const result = await getPool().query<{
    canonical: string;
    chain: string;
    contract_address: string;
    ambiguous: boolean;
  }>(
    `SELECT canonical, chain, contract_address, bool_or(ambiguous) AS ambiguous
     FROM token_contracts
     WHERE canonical = ANY($1::text[])
     GROUP BY canonical, chain, contract_address`,
    [canonicals],
  );
  const seen = new Set(result.rows.map((row) => row.canonical));
  const rows: ContractRow[] = result.rows.map((row) => ({
    canonical: row.canonical,
    chain: row.chain,
    contractAddress: row.contract_address,
    ambiguous: row.ambiguous,
  }));
  for (const canonical of canonicals) {
    if (!seen.has(canonical)) rows.push({ canonical, chain: "", contractAddress: "", ambiguous: false });
  }
  const rank = (chain: string) => {
    const index = CHAIN_ORDER.indexOf(chain);
    return index === -1 ? 100 : index;
  };
  rows.sort((a, b) => a.canonical.localeCompare(b.canonical) || rank(a.chain) - rank(b.chain) || a.contractAddress.localeCompare(b.contractAddress));
  return rows;
}

async function loadSide(rows: ContractRow[]) {
  if ((await readSchema()) === "v3") return loadSideFromV3(rows);
  const pool = getPool();
  const canonicals = [...new Set(rows.map((row) => row.canonical))];
  const [decimals, checks, logos, fa, catalogCount] = await Promise.all([
    pool.query<{ chain: string; contract_address: string; decimals: number | null; note: string }>(
      `SELECT chain, contract_address, decimals, note
       FROM contract_decimals
       WHERE checked_at IS NOT NULL
         AND (chain, contract_address) IN (
           SELECT chain, contract_address FROM UNNEST($1::text[], $2::text[]) AS u(chain, contract_address)
         )`,
      [rows.map((row) => row.chain), rows.map((row) => row.contractAddress)],
    ),
    pool.query<{
      canonical: string;
      chain: string;
      contract_address: string;
      onchain_name: string;
      onchain_symbol: string;
      name_note: string;
      rango_supported: string;
      rango_route: string;
      rango_error: string;
      kyber_route: string;
      kyber_impact: string;
      kyber_dexes: string;
      kyber_error: string;
      dex_pairs: string;
      dex_top_url: string;
      dex_top_dex: string;
      dex_liquidity: string;
      dex_volume: string;
      dex_created: string;
      dex_error: string;
      dex_capped: boolean;
      checked_at: Date | null;
    }>(
      `SELECT * FROM alpha_checks
       WHERE (canonical, chain, contract_address) IN (
         SELECT canonical, chain, contract_address
         FROM UNNEST($1::text[], $2::text[], $3::text[]) AS u(canonical, chain, contract_address)
       )`,
      [rows.map((row) => row.canonical), rows.map((row) => row.chain), rows.map((row) => row.contractAddress)],
    ),
    pool.query<{ canonical: string; status: string; symbol: string; has_png: boolean; has_svg: boolean }>(
      `SELECT canonical, status, symbol, png IS NOT NULL AS has_png, svg IS NOT NULL AND svg <> '' AS has_svg
       FROM logo_assets WHERE canonical = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ exchange: string; symbol: string; fa_name: string; fa_symbol: string; en_name: string }>(
      `SELECT exchange, symbol, fa_name, fa_symbol, en_name FROM fa_catalog WHERE upper(symbol) = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM fa_catalog"),
  ]);
  try {
    await primeNobitexLexicon();
  } catch {
    // The generator still has the reference file when the content table is not there yet.
  }
  return { decimals, checks, logos, fa, catalogLoaded: Number(catalogCount.rows[0]?.n ?? 0) > 0 };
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
    const fa = resolveFa({
      canonical: row.canonical,
      onchainName: saved?.onchain_name ?? "",
      liveName: live.faName,
      liveSymbol: live.faSymbol,
      liveSource: live.faSource === "none" ? "" : live.faSource,
      liveEn: live.enName,
    });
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
      kyberRoute: saved?.kyber_route ?? "",
      kyberImpact1k: saved?.kyber_impact ?? "",
      kyberDexes: saved?.kyber_dexes ?? "",
      dexscreenerPairs: saved?.dex_pairs ?? "",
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

function pendingCount(rows: ChecklistRow[]): number {
  const cutoff = Date.now() - STALE_MS;
  return rows.filter((row) => !row.checkedAt || Date.parse(row.checkedAt) < cutoff).length;
}

export async function loadChecklist(selectionId: string): Promise<Checklist | null> {
  const selection = await getSelection(selectionId);
  if (!selection) return null;
  const contracts = await contractRows(selection.canonicals);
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

async function metaValue(key: string): Promise<{ value: string; at: number } | null> {
  const result = await getPool().query<{ value: string; updated_at: Date }>(
    "SELECT value, updated_at FROM meta WHERE key = $1",
    [key],
  );
  const row = result.rows[0];
  return row ? { value: row.value, at: row.updated_at.getTime() } : null;
}

async function setMeta(key: string, value: string): Promise<void> {
  await getPool().query(
    `INSERT INTO meta (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [key, value],
  );
}

async function replaceCatalog(exchange: string, hits: FaHit[]): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM fa_catalog WHERE exchange = $1", [exchange]);
    const unique = new Map<string, FaHit>();
    for (const hit of hits) unique.set(hit.symbol.toUpperCase(), hit);
    const rows = [...unique.values()];
    if (rows.length) {
      await client.query(
        `INSERT INTO fa_catalog (exchange, symbol, fa_name, fa_symbol, en_name, checked_at)
         SELECT $1, symbol, fa_name, fa_symbol, en_name, NOW()
         FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS t(symbol, fa_name, fa_symbol, en_name)`,
        [exchange, rows.map((hit) => hit.symbol), rows.map((hit) => hit.faName), rows.map((hit) => hit.faSymbol), rows.map((hit) => hit.enName)],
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

async function refreshCatalogs(deadline: number): Promise<void> {
  const age = await getPool().query<{ at: Date | null }>("SELECT MAX(checked_at) AS at FROM fa_catalog");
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

async function loadRango(): Promise<RangoToken[]> {
  const result = await getPool().query<{ blockchain: string; address: string; symbol: string }>(
    "SELECT blockchain, address, symbol FROM rango_tokens",
  );
  return result.rows;
}

async function saveRango(tokens: RangoToken[]): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM rango_tokens");
    for (let index = 0; index < tokens.length; index += 500) {
      const slice = tokens.slice(index, index + 500);
      await client.query(
        `INSERT INTO rango_tokens (blockchain, address, symbol, fetched_at)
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

async function refreshRango(deadline: number): Promise<{ tokens: RangoToken[]; error: string }> {
  const age = await getPool().query<{ at: Date | null }>("SELECT MAX(fetched_at) AS at FROM rango_tokens");
  const at = age.rows[0]?.at?.getTime() ?? 0;
  if (at && Date.now() - at < STALE_MS) return { tokens: await loadRango(), error: "" };
  const recent = await metaValue("rango_meta_error");
  if (recent && Date.now() - recent.at < 10 * 60 * 1000) {
    return { tokens: await loadRango(), error: recent.value };
  }
  if (Date.now() > deadline - 8_000) return { tokens: await loadRango(), error: "skipped rango meta to stay inside the batch" };
  const book = await fetchRangoBook();
  if (book.tokens.length) {
    await saveRango(book.tokens);
    await setMeta("rango_meta_error", "");
    return { tokens: book.tokens, error: "" };
  }
  await setMeta("rango_meta_error", book.error || "rango meta was empty");
  return { tokens: await loadRango(), error: book.error || "rango meta was empty" };
}

async function saveCheck(row: ContractRow, saved: SavedCheck): Promise<void> {
  await getPool().query(
    `INSERT INTO alpha_checks (
       canonical, chain, contract_address, onchain_name, onchain_symbol, name_note,
       rango_supported, rango_route, rango_error, kyber_route, kyber_impact, kyber_dexes, kyber_error,
       dex_pairs, dex_top_url, dex_top_dex, dex_liquidity, dex_volume, dex_created, dex_error, dex_capped, checked_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()
     )
     ON CONFLICT (canonical, chain, contract_address) DO UPDATE SET
       onchain_name = EXCLUDED.onchain_name,
       onchain_symbol = EXCLUDED.onchain_symbol,
       name_note = EXCLUDED.name_note,
       rango_supported = EXCLUDED.rango_supported,
       rango_route = EXCLUDED.rango_route,
       rango_error = EXCLUDED.rango_error,
       kyber_route = EXCLUDED.kyber_route,
       kyber_impact = EXCLUDED.kyber_impact,
       kyber_dexes = EXCLUDED.kyber_dexes,
       kyber_error = EXCLUDED.kyber_error,
       dex_pairs = EXCLUDED.dex_pairs,
       dex_top_url = EXCLUDED.dex_top_url,
       dex_top_dex = EXCLUDED.dex_top_dex,
       dex_liquidity = EXCLUDED.dex_liquidity,
       dex_volume = EXCLUDED.dex_volume,
       dex_created = EXCLUDED.dex_created,
       dex_error = EXCLUDED.dex_error,
       dex_capped = EXCLUDED.dex_capped,
       checked_at = EXCLUDED.checked_at`,
    [
      row.canonical,
      row.chain,
      row.contractAddress,
      saved.onchainName,
      saved.onchainSymbol,
      saved.nameNote,
      saved.rangoSupported,
      saved.rangoRoute,
      saved.rangoError,
      saved.kyberRoute,
      saved.kyberImpact,
      saved.kyberDexes,
      saved.kyberError,
      saved.dexPairs,
      saved.dexTopUrl,
      saved.dexTopDex,
      saved.dexLiquidity,
      saved.dexVolume,
      saved.dexCreated,
      saved.dexError,
      saved.dexCapped,
    ],
  );
}

function stale(checkedAt: string): boolean {
  if (!checkedAt) return true;
  return Date.parse(checkedAt) < Date.now() - STALE_MS;
}

export async function runChecklistBatch(selectionId: string, reset: boolean): Promise<(Checklist & { checkedNow: number }) | null> {
  const selection = await getSelection(selectionId);
  if (!selection) return null;
  const deadline = Date.now() + CHECK_BUDGET_MS;
  if (reset) {
    await getPool().query(
      `UPDATE alpha_checks SET checked_at = NULL
       WHERE canonical = ANY($1::text[])`,
      [selection.canonicals],
    );
  }
  await refreshCatalogs(deadline);
  const rango = await refreshRango(deadline);
  const current = await loadChecklist(selectionId);
  if (!current) return null;
  const contracts = await contractRows(selection.canonicals);
  const byKey = new Map(current.rows.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
  const todo = contracts.filter((row) => stale(byKey.get(pairKey(row.canonical, row.chain, row.contractAddress))?.checkedAt ?? "")).slice(0, CHECK_BATCH);
  if (!todo.length || Date.now() > deadline - 5_000) {
    return { ...current, checkedNow: 0 };
  }
  try {
    await ensureDecimals(
      todo.map((row) => ({ chain: row.chain, contractAddress: row.contractAddress })),
      Math.min(deadline - 20_000, Date.now() + 8_000),
    );
  } catch {
    // A decimals miss does not block the other checks.
  }
  const names = await readNames(todo.map((row) => ({ chain: row.chain, address: row.contractAddress })));
  const dex = new Map<string, Awaited<ReturnType<typeof readDexscreener>>>();
  await Promise.all(
    todo.map(async (row) => {
      dex.set(pairKey(row.canonical, row.chain, row.contractAddress), await readDexscreener(row.chain, row.contractAddress));
    }),
  );
  let checkedNow = 0;
  for (const row of todo) {
    if (Date.now() > deadline - 3_000) break;
    const profile = chainProfile(row.chain);
    let rangoSupported = "";
    let rangoRoute = "";
    let rangoError = "";
    if (!row.contractAddress && !row.chain) {
      rangoError = "no contract";
    } else if (!profile?.rango) {
      rangoError = "no rango blockchain id for this chain";
    } else if (!rango.tokens.length) {
      rangoError = tidySourceError(rango.error || "rango meta has no tokens");
    } else {
      const token = findRangoToken(rango.tokens, profile.rango, row.contractAddress);
      if (!token) {
        rangoSupported = "no";
        rangoRoute = "";
        rangoError = "";
      } else {
        rangoSupported = "yes";
        const usdt = rango.tokens.find((item) => item.blockchain === profile.rango && item.symbol.toUpperCase() === "USDT" && item.address);
        const native = rango.tokens.find((item) => item.blockchain === profile.rango && !item.address);
        const destination =
          usdt && !sameToken(token, usdt) ? usdt : native && !sameToken(token, native) ? native : null;
        if (!destination) {
          rangoRoute = "";
          rangoError = "rango meta has no USDT or native on this chain";
        } else if (Date.now() < deadline - 4_000) {
          const quoted = await quoteRango(token, destination);
          rangoRoute = quoted.route;
          rangoError = quoted.error;
          await pause(200);
        } else {
          rangoError = "skipped rango quote to stay inside the batch";
        }
      }
    }
    const decimal = await getPool().query<{ decimals: number | null }>(
      `SELECT decimals FROM contract_decimals
       WHERE chain = $1 AND contract_address = $2 AND checked_at IS NOT NULL`,
      [row.chain, row.contractAddress],
    );
    const kyber = await quoteKyber(row.chain, row.contractAddress, decimal.rows[0]?.decimals ?? null, deadline);
    const screen = dex.get(pairKey(row.canonical, row.chain, row.contractAddress));
    const named = names.get(nameKey(row.chain, row.contractAddress)) ?? { name: "", symbol: "", note: "" };
    await saveCheck(row, {
      onchainName: named.name,
      onchainSymbol: named.symbol,
      nameNote: named.note,
      rangoSupported,
      rangoRoute,
      rangoError,
      kyberRoute: kyber.route,
      kyberImpact: kyber.impact,
      kyberDexes: kyber.dexes,
      kyberError: kyber.error,
      dexPairs: screen?.pairs ?? "",
      dexTopUrl: screen?.topUrl ?? "",
      dexTopDex: screen?.topDex ?? "",
      dexLiquidity: screen?.liquidity ?? "",
      dexVolume: screen?.volume ?? "",
      dexCreated: screen?.created ?? "",
      dexError: screen?.error ?? "",
      dexCapped: screen?.capped ?? false,
      checkedAt: new Date().toISOString(),
    });
    checkedNow += 1;
  }
  const done = await loadChecklist(selectionId);
  return done ? { ...done, checkedNow } : null;
}

function sameToken(left: RangoToken, right: RangoToken): boolean {
  if (left.address || right.address) {
    return left.address.toLowerCase() === right.address.toLowerCase();
  }
  return left.symbol.toUpperCase() === right.symbol.toUpperCase();
}
