import { getPool } from "../db";
import { primeNobitexLexicon } from "../collector/nobitex-content";

export type V3ContractRow = {
  canonical: string;
  chain: string;
  contractAddress: string;
  ambiguous: boolean;
};

type CheckShape = {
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
};

function text(value: unknown): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

function yesNo(value: boolean | null): string {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "";
}

function sameAddress(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.startsWith("0x") || left.startsWith("0X") || right.startsWith("0x") || right.startsWith("0X")) {
    return left.toLowerCase() === right.toLowerCase();
  }
  return false;
}

export async function contractRowsFromV3(canonicals: string[]): Promise<V3ContractRow[]> {
  if (!canonicals.length) return [];
  const result = await getPool().query<{
    canonical: string;
    chain: string;
    contract_address: string;
    ambiguous: boolean;
  }>(
    `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
            bool_or(ac.status = 'ambiguous') AS ambiguous
     FROM v3.asset a
     JOIN v3.asset_contract ac ON ac.asset_id = a.id
     JOIN v3.chain c ON c.id = ac.chain_id
     WHERE a.symbol = ANY($1::text[])
     GROUP BY a.symbol, c.name, ac.address
     ORDER BY a.symbol, c.name, ac.address`,
    [canonicals],
  );
  const seen = new Set(result.rows.map((row) => row.canonical));
  const rows: V3ContractRow[] = result.rows.map((row) => ({
    canonical: row.canonical,
    chain: row.chain,
    contractAddress: row.contract_address,
    ambiguous: row.ambiguous,
  }));
  for (const canonical of canonicals) {
    if (!seen.has(canonical)) rows.push({ canonical, chain: "", contractAddress: "", ambiguous: false });
  }
  return rows;
}

type Fold = CheckShape;

function blankCheck(canonical: string, chain: string, address: string): Fold {
  return {
    canonical,
    chain,
    contract_address: address,
    onchain_name: "",
    onchain_symbol: "",
    name_note: "",
    rango_supported: "",
    rango_route: "",
    rango_error: "",
    kyber_route: "",
    kyber_impact: "",
    kyber_dexes: "",
    kyber_error: "",
    dex_pairs: "",
    dex_top_url: "",
    dex_top_dex: "",
    dex_liquidity: "",
    dex_volume: "",
    dex_created: "",
    dex_error: "",
    dex_capped: false,
    checked_at: null,
  };
}

export async function loadSideFromV3(rows: V3ContractRow[]) {
  const pool = getPool();
  const canonicals = [...new Set(rows.map((row) => row.canonical))];
  const chains = rows.map((row) => row.chain);
  const addresses = rows.map((row) => row.contractAddress);

  const [decimals, dex, names, logos, fa, catalogCount, publicChecks, publicLogos] = await Promise.all([
    pool.query<{ chain: string; contract_address: string; decimals: number | null; note: string }>(
      `SELECT c.name AS chain, COALESCE(ac.address, '') AS contract_address, ac.decimals,
              COALESCE(ac.status_note, '') AS note
       FROM v3.asset_contract ac
       JOIN v3.chain c ON c.id = ac.chain_id
       WHERE ac.verified_at IS NOT NULL
         AND (c.name, COALESCE(ac.address, '')) IN (
           SELECT chain, contract_address FROM UNNEST($1::text[], $2::text[]) AS u(chain, contract_address)
         )`,
      [chains, addresses],
    ),
    pool.query<{
      canonical: string;
      chain: string;
      address: string;
      source: string;
      checked_at: Date | null;
      has_market: boolean | null;
      route_found: boolean | null;
      price_impact_1k_pct: string | null;
      pair_count: number | null;
      liquidity_usd: string | null;
      volume_24h_usd: string | null;
      top_pair_url: string | null;
      top_dex: string | null;
      dex_names: string[] | null;
      pair_created_at: Date | null;
      results_capped: boolean;
      error: string | null;
    }>(
      `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS address,
              ds.code AS source, d.checked_at, d.has_market, d.route_found, d.price_impact_1k_pct,
              d.pair_count, d.liquidity_usd, d.volume_24h_usd, d.top_pair_url, d.top_dex, d.dex_names,
              d.pair_created_at, d.results_capped, d.error
       FROM v3.dex_check_latest d
       JOIN v3.asset_contract ac ON ac.id = d.asset_contract_id
       JOIN v3.asset a ON a.id = ac.asset_id
       JOIN v3.chain c ON c.id = ac.chain_id
       JOIN v3.data_source ds ON ds.id = d.data_source_id
       WHERE a.symbol = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ canonical: string; chain: string; address: string; onchain_name: string | null; onchain_symbol: string | null; status_note: string | null }>(
      `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS address,
              ac.onchain_name, ac.onchain_symbol, ac.status_note
       FROM v3.asset_contract ac
       JOIN v3.asset a ON a.id = ac.asset_id
       JOIN v3.chain c ON c.id = ac.chain_id
       WHERE a.symbol = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ canonical: string; status: string; has_png: boolean; has_svg: boolean }>(
      `SELECT a.symbol AS canonical,
              CASE
                WHEN bool_or(l.status = 'ambiguous') THEN 'ambiguous'
                WHEN bool_or(l.status = 'found') THEN 'found'
                WHEN bool_or(l.status = 'missing') THEN 'missing'
                ELSE 'missing'
              END AS status,
              bool_or(l.variant = 'png' AND l.status = 'found' AND (l.logo_file_id IS NOT NULL OR l.on_cdn)) AS has_png,
              bool_or(l.variant = 'svg' AND l.status = 'found' AND (l.logo_file_id IS NOT NULL OR l.on_cdn)) AS has_svg
       FROM v3.logo l
       JOIN v3.asset a ON a.id = l.asset_id
       WHERE a.symbol = ANY($1::text[])
       GROUP BY a.symbol`,
      [canonicals],
    ),
    pool.query<{ exchange: string; symbol: string; fa_name: string; fa_symbol: string; en_name: string }>(
      `SELECT lower(e.name) AS exchange, a.symbol, COALESCE(n.fa_name, '') AS fa_name,
              COALESCE(n.fa_symbol, '') AS fa_symbol, COALESCE(n.en_name, '') AS en_name
       FROM v3.exchange_asset_name n
       JOIN v3.exchange e ON e.id = n.exchange_id
       JOIN v3.asset a ON a.id = n.asset_id
       WHERE a.symbol = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM v3.exchange_asset_name WHERE btrim(COALESCE(fa_name, '')) <> ''`,
    ),
    pool.query<CheckShape>(
      `SELECT canonical, chain, contract_address, onchain_name, onchain_symbol, name_note,
              rango_supported, rango_route, rango_error, kyber_route, kyber_impact, kyber_dexes, kyber_error,
              dex_pairs, dex_top_url, dex_top_dex, dex_liquidity, dex_volume, dex_created, dex_error, dex_capped, checked_at
       FROM alpha_checks
       WHERE canonical = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<{ canonical: string; status: string; symbol: string; has_png: boolean; has_svg: boolean }>(
      `SELECT canonical, status, symbol, png IS NOT NULL AS has_png, svg IS NOT NULL AND svg <> '' AS has_svg
       FROM logo_assets WHERE canonical = ANY($1::text[])`,
      [canonicals],
    ),
  ]);

  try {
    await primeNobitexLexicon();
  } catch {
    // The generator still has the reference file when the content table is not there yet.
  }

  const byKey = new Map<string, Fold>();
  const keyOf = (canonical: string, chain: string, address: string) => `${canonical}|${chain}|${address}`;
  for (const row of rows) {
    if (!row.chain && !row.contractAddress) continue;
    byKey.set(keyOf(row.canonical, row.chain, row.contractAddress), blankCheck(row.canonical, row.chain, row.contractAddress));
  }
  for (const row of names.rows) {
    const hit = [...byKey.values()].find(
      (item) => item.canonical === row.canonical && item.chain === row.chain && sameAddress(item.contract_address, row.address),
    );
    if (!hit) continue;
    hit.onchain_name = row.onchain_name ?? "";
    hit.onchain_symbol = row.onchain_symbol ?? "";
    hit.name_note = row.status_note ?? "";
  }
  for (const row of dex.rows) {
    const hit = [...byKey.values()].find(
      (item) => item.canonical === row.canonical && item.chain === row.chain && sameAddress(item.contract_address, row.address),
    );
    if (!hit) continue;
    if (row.checked_at && (!hit.checked_at || row.checked_at > hit.checked_at)) hit.checked_at = row.checked_at;
    if (row.source === "rango") {
      hit.rango_supported = yesNo(row.has_market);
      hit.rango_route = yesNo(row.route_found);
      hit.rango_error = row.error ?? "";
    } else if (row.source === "kyberswap") {
      hit.kyber_route = yesNo(row.route_found);
      hit.kyber_impact = text(row.price_impact_1k_pct);
      hit.kyber_dexes = (row.dex_names ?? []).join("|");
      hit.kyber_error = row.error ?? "";
    } else if (row.source === "dexscreener") {
      hit.dex_pairs = row.pair_count == null ? "" : String(row.pair_count);
      hit.dex_top_url = row.top_pair_url ?? "";
      hit.dex_top_dex = row.top_dex ?? "";
      hit.dex_liquidity = text(row.liquidity_usd);
      hit.dex_volume = text(row.volume_24h_usd);
      hit.dex_created = row.pair_created_at ? row.pair_created_at.toISOString().slice(0, 10) : "";
      hit.dex_error = row.error ?? "";
      hit.dex_capped = row.results_capped;
    }
  }

  for (const fresh of publicChecks.rows) {
    const hit = [...byKey.values()].find(
      (item) =>
        item.canonical === fresh.canonical &&
        item.chain === fresh.chain &&
        sameAddress(item.contract_address, fresh.contract_address),
    );
    if (!hit) continue;
    if (!fresh.checked_at) {
      Object.assign(hit, blankCheck(hit.canonical, hit.chain, hit.contract_address));
      continue;
    }
    if (!hit.checked_at || fresh.checked_at > hit.checked_at) {
      const canonical = hit.canonical;
      const chain = hit.chain;
      const address = hit.contract_address;
      Object.assign(hit, fresh);
      hit.canonical = canonical;
      hit.chain = chain;
      hit.contract_address = address;
    }
  }

  const logoByCanonical = new Map(logos.rows.map((row) => [row.canonical, row]));
  for (const row of publicLogos.rows) {
    if (logoByCanonical.has(row.canonical)) continue;
    logoByCanonical.set(row.canonical, { canonical: row.canonical, status: row.status, has_png: row.has_png, has_svg: row.has_svg });
  }

  return {
    decimals,
    checks: { rows: [...byKey.values()].filter((row) => row.checked_at) },
    logos: {
      rows: [...logoByCanonical.values()].map((row) => ({
        canonical: row.canonical,
        status: row.status,
        symbol: row.canonical.toLowerCase(),
        has_png: row.has_png,
        has_svg: row.has_svg,
      })),
    },
    fa,
    catalogLoaded: Number(catalogCount.rows[0]?.n ?? 0) > 0,
  };
}
