import { createHash, randomBytes } from "node:crypto";

import { getPool } from "../db";
import { ensureDecimals } from "../collector/decimals";
import { chooseContracts, type LogoContract } from "./contracts";
import { lookupCdn } from "./inventory";
import type { ManifestRow } from "./manifest";
import { resolveLogo, type ResolvedLogo } from "./sources";

import { FETCH_BATCH, PAYLOAD_LIMIT } from "./limits";
import { assetAddressKey, normalizedAssetChain, reviewedAsset } from "../alpha/reviewed-assets";
import { createAssetIdentityResolver, identityLogoUrl, resolveAssetIdentity, verifiedIdentityLogo, type AssetIdentity } from "../alpha/asset-identity";
import { identityKey, loadIdentityEvidence, saveIdentityEvidence, type IdentityEvidence } from "../alpha/identity-store";

export type Selection = {
  id: string;
  name: string;
  canonicals: string[];
};

function cleanCanonicals(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  if (values.length > PAYLOAD_LIMIT) {
    throw new Error(`A selection request can list at most ${PAYLOAD_LIMIT} tokens.`);
  }
  const seen = new Set<string>();
  for (const value of values) {
    const token = String(value ?? "").trim().toUpperCase();
    if (!token || token.length > 32) continue;
    seen.add(token);
  }
  return [...seen];
}

async function knownCanonicals(canonicals: string[]): Promise<string[]> {
  if (!canonicals.length) return [];
  const result = await getPool().query<{ canonical: string }>(
    "SELECT DISTINCT symbol AS canonical FROM v3.asset WHERE symbol = ANY($1::text[])",
    [canonicals],
  );
  const allowed = new Set(result.rows.map((row) => row.canonical));
  return canonicals.filter((token) => allowed.has(token));
}

export async function createSelection(input: { name?: string; canonicals?: unknown }): Promise<Selection> {
  const canonicals = await knownCanonicals(cleanCanonicals(input.canonicals));
  const id = randomBytes(6).toString("hex");
  const name = (input.name ?? "").trim().slice(0, 80);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO v3.alpha_batch (id, name, created_at, updated_at) VALUES ($1, $2, NOW(), NOW())`,
      [id, name],
    );
    if (canonicals.length) {
      await client.query(
        `INSERT INTO v3.alpha_batch_item (alpha_batch_id, asset_id)
         SELECT $1, a.id
         FROM v3.asset a
         WHERE a.symbol = ANY($2::text[])
           AND a.id = (SELECT MIN(other.id) FROM v3.asset other WHERE other.symbol = a.symbol)`,
        [id, canonicals],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { id, name, canonicals };
}

export async function updateSelection(
  id: string,
  input: { name?: string; canonicals?: unknown },
): Promise<Selection | null> {
  const existing = await getSelection(id);
  if (!existing) return null;
  const canonicals = await knownCanonicals(cleanCanonicals(input.canonicals ?? existing.canonicals));
  const name = input.name == null ? existing.name : input.name.trim().slice(0, 80);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE v3.alpha_batch SET name = $2, updated_at = NOW() WHERE id = $1`, [id, name]);
    await client.query(`DELETE FROM v3.alpha_batch_item WHERE alpha_batch_id = $1 AND frozen_at IS NULL`, [id]);
    if (canonicals.length) {
      await client.query(
        `INSERT INTO v3.alpha_batch_item (alpha_batch_id, asset_id)
         SELECT $1, a.id
         FROM v3.asset a
         WHERE a.symbol = ANY($2::text[])
           AND a.id = (SELECT MIN(other.id) FROM v3.asset other WHERE other.symbol = a.symbol)
         ON CONFLICT (alpha_batch_id, asset_id, asset_contract_id) DO NOTHING`,
        [id, canonicals],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { id, name, canonicals };
}

export async function getSelection(id: string): Promise<Selection | null> {
  const pool = getPool();
  const header = await pool.query<{ id: string; name: string }>(
    "SELECT id, name FROM v3.alpha_batch WHERE id = $1",
    [id],
  );
  const row = header.rows[0];
  if (!row) return null;
  const tokens = await pool.query<{ canonical: string }>(
    `SELECT a.symbol AS canonical
     FROM v3.alpha_batch_item i
     JOIN v3.asset a ON a.id = i.asset_id
     WHERE i.alpha_batch_id = $1
     ORDER BY a.symbol`,
    [id],
  );
  return { id: row.id, name: row.name, canonicals: tokens.rows.map((item) => item.canonical) };
}

async function contractsFor(canonicals: string[]): Promise<Map<string, LogoContract[]>> {
  const map = new Map<string, LogoContract[]>();
  if (!canonicals.length) return map;
  const result = await getPool().query<{
    canonical: string;
    chain: string;
    contract_address: string;
    ambiguous: boolean;
    ucid: number | null;
    binance_alpha: boolean;
  }>(
    `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
            (ac.status = 'ambiguous') AS ambiguous, a.ucid,
            EXISTS (SELECT 1 FROM v3.asset_contract_source cs JOIN v3.data_source ds ON ds.id = cs.data_source_id
                    WHERE cs.asset_contract_id = ac.id AND ds.code = 'binance-alpha') AS binance_alpha
     FROM v3.asset_contract ac
     JOIN v3.asset a ON a.id = ac.asset_id
     JOIN v3.chain c ON c.id = ac.chain_id
     WHERE a.symbol = ANY($1::text[])`,
    [canonicals],
  );
  for (const row of result.rows) {
    const list = map.get(row.canonical) ?? [];
    list.push({
      chain: row.chain,
      contractAddress: row.contract_address,
      ambiguous: row.ambiguous,
      ucid: row.ucid,
      binanceAlpha: row.binance_alpha,
    });
    map.set(row.canonical, list);
  }
  return map;
}

export type LogoStatus = Omit<ManifestRow, "status"> & {
  canonical: string;
  status: ManifestRow["status"] | "unchecked";
};

export function verifiedLogoIdentity(canonical: string, contracts: LogoContract[], evidence: IdentityEvidence[]): AssetIdentity | null {
  const saved = new Map(evidence.map(row => [identityKey(row), row]));
  const preferred = contracts.filter(row => row.binanceAlpha || reviewedAsset(canonical, row.chain, row.contractAddress));
  const rows = preferred.length ? preferred : contracts;
  const identities: Array<AssetIdentity | undefined> = rows.map(row => {
    const reviewed = reviewedAsset(canonical, row.chain, row.contractAddress);
    return reviewed ? { ...reviewed, sourceUrl: `https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=${reviewed.ucid}` }
      : saved.get(identityKey({ symbol: canonical, chain: row.chain, address: row.contractAddress }));
  });
  if (preferred.length && identities.some(row => !row)) return null;
  const unique = new Map(identities.filter((row): row is AssetIdentity => !!row).map(row => [row.ucid, row]));
  if (unique.size !== 1) return null;
  const identity = [...unique.values()][0]!;
  const contract = contracts.find(row => normalizedAssetChain(row.chain) === normalizedAssetChain(identity.chain) && assetAddressKey(row.contractAddress) === assetAddressKey(identity.address));
  return { ...identity, chain: contract?.chain ?? identity.chain };
}

async function resolveLogoIdentity(canonical: string, contracts: LogoContract[], deadline: number): Promise<AssetIdentity | null> {
  const inputs = contracts.map(row => ({ symbol: canonical, chain: row.chain, address: row.contractAddress }));
  const evidence = await loadIdentityEvidence(inputs);
  const existing = verifiedLogoIdentity(canonical, contracts, evidence);
  if (existing) return existing;
  const preferred = contracts.filter(row => row.binanceAlpha || reviewedAsset(canonical, row.chain, row.contractAddress));
  const resolve = createAssetIdentityResolver(fetch, deadline);
  const fresh: IdentityEvidence[] = [];
  for (const row of preferred.length ? preferred : contracts) {
    if (!row.contractAddress || Date.now() >= deadline) continue;
    const identity = await resolve({ symbol: canonical, chain: row.chain, address: row.contractAddress, ucid: row.ucid ?? null });
    if (identity) fresh.push({ ...identity, verifiedAt: new Date().toISOString() });
  }
  await saveIdentityEvidence(fresh);
  return verifiedLogoIdentity(canonical, contracts, [...evidence, ...fresh]);
}

function statusFromResolved(row: ResolvedLogo): LogoStatus {
  return {
    canonical: row.canonical,
    symbol: row.symbol,
    name: row.name,
    pngPath: row.pngPath,
    svgPath: row.svgPath,
    sourceUrl: row.sourceUrl,
    status: row.status,
    contractAddress: row.contractAddress,
    chain: row.chain,
    decimals: "",
  };
}

async function decimalsFor(pairs: { chain: string; address: string }[]): Promise<Map<string, string>> {
  const usable = pairs.filter((pair) => pair.chain && pair.address);
  const map = new Map<string, string>();
  if (!usable.length) return map;
  const result = await getPool().query<{ chain: string; contract_address: string; decimals: number | null }>(
    `SELECT ch.name AS chain, c.address AS contract_address, c.decimals
     FROM v3.asset_contract c
     JOIN v3.chain ch ON ch.id = c.chain_id
     WHERE c.verified_at IS NOT NULL
       AND c.decimals IS NOT NULL
       AND (ch.name, c.address) IN (
         SELECT chain, contract_address FROM UNNEST($1::text[], $2::text[]) AS u(chain, contract_address)
       )`,
    [usable.map((pair) => pair.chain), usable.map((pair) => pair.address)],
  );
  for (const row of result.rows) {
    if (row.decimals == null) continue;
    map.set(`${row.chain}|${row.contract_address}`, String(row.decimals));
  }
  return map;
}

async function attachDecimals(rows: LogoStatus[]): Promise<void> {
  const map = await decimalsFor(rows.map((row) => ({ chain: row.chain, address: row.contractAddress })));
  for (const row of rows) {
    row.decimals = map.get(`${row.chain}|${row.contractAddress}`) ?? "";
  }
}

export async function logoStatus(canonicals: string[]): Promise<LogoStatus[]> {
  const tokens = cleanCanonicals(canonicals);
  const contracts = await contractsFor(tokens);
  const cached = await storedLogoRows(tokens);
  const byCanonical = new Map(cached.rows.map((row) => [row.canonical, row]));
  const evidence = await loadIdentityEvidence([...contracts].flatMap(([symbol, rows]) => rows.map(row => ({ symbol, chain: row.chain, address: row.contractAddress }))));
  const rows: LogoStatus[] = tokens.map((canonical): LogoStatus => {
    const identity = verifiedLogoIdentity(canonical, contracts.get(canonical) ?? [], evidence);
    if (identity) {
      const current = byCanonical.get(canonical);
      const found = current?.has_png && current.source_url === identityLogoUrl(identity);
      return { canonical, symbol: canonical.toLowerCase(), name: identity.name, pngPath: found ? `crypto/${canonical.toLowerCase()}.png` : "",
        svgPath: "", sourceUrl: identityLogoUrl(identity), status: found ? "found" : "unchecked", contractAddress: identity.address, chain: identity.chain, decimals: "" };
    }
    const choice = chooseContracts(contracts.get(canonical) ?? []);
    const cdn = lookupCdn(canonical);
    if (choice.ambiguous) {
      return {
        canonical,
        symbol: cdn?.symbol ?? canonical.toLowerCase(),
        name: "",
        pngPath: cdn?.pngPath ?? "",
        svgPath: cdn?.svgPath ?? "",
        sourceUrl: "",
        status: "ambiguous",
        contractAddress: "",
        chain: "",
        decimals: "",
      };
    }
    const reviewed = choice.contracts.map(row => reviewedAsset(canonical, row.chain, row.address)).find(Boolean);
    if (reviewed) {
      const matchedContract = choice.contracts.find(row => reviewedAsset(canonical, row.chain, row.address));
      const hit = byCanonical.get(canonical);
      const current = hit?.has_png && hit.source_url === identityLogoUrl(reviewed);
      return { canonical, symbol: canonical.toLowerCase(), name: reviewed.name,
        pngPath: current ? `crypto/${canonical.toLowerCase()}.png` : "", svgPath: "",
        sourceUrl: identityLogoUrl(reviewed), status: current ? "found" : "unchecked",
        contractAddress: reviewed.address, chain: matchedContract?.chain ?? reviewed.chain, decimals: "" };
    }
    if (cdn) {
      const used = choice.contracts[0];
      return {
        canonical,
        symbol: cdn.symbol,
        name: "",
        pngPath: cdn.pngPath,
        svgPath: cdn.svgPath,
        sourceUrl: "",
        status: "on_cdn",
        contractAddress: used?.address ?? "",
        chain: used?.chain ?? "",
        decimals: "",
      };
    }
    const hit = byCanonical.get(canonical);
    if (!hit) {
      return {
        canonical,
        symbol: canonical.toLowerCase(),
        name: "",
        pngPath: "",
        svgPath: "",
        sourceUrl: "",
        status: "unchecked",
        contractAddress: "",
        chain: "",
        decimals: "",
      };
    }
    const status: LogoStatus["status"] =
      hit.status === "found" || hit.status === "missing" || hit.status === "ambiguous" ? hit.status : "missing";
    return {
      canonical,
      symbol: hit.symbol,
      name: hit.name,
      pngPath: hit.has_png ? `crypto/${hit.symbol}.png` : "",
      svgPath: hit.has_svg ? `crypto/${hit.symbol}.svg` : "",
      sourceUrl: hit.source_url,
      status,
      contractAddress: hit.contract_address,
      chain: hit.chain,
      decimals: "",
    };
  });
  await attachDecimals(rows);
  return rows;
}

export async function fetchLogos(canonicals: string[]): Promise<{ results: LogoStatus[]; pending: string[] }> {
  const tokens = cleanCanonicals(canonicals).slice(0, FETCH_BATCH);
  const deadline = Date.now() + 45_000;
  const contracts = await contractsFor(tokens);
  const assets = await getPool().query<{ symbol: string; ucid: number | null }>("SELECT symbol, ucid FROM v3.asset WHERE symbol = ANY($1::text[])", [tokens]);
  const ucids = new Map(assets.rows.map(row => [row.symbol, row.ucid]));
  const pairs: { chain: string; contractAddress: string }[] = [];
  for (const rows of contracts.values()) {
    const choice = chooseContracts(rows);
    if (choice.ambiguous) continue;
    for (const contract of choice.contracts) {
      pairs.push({ chain: contract.chain, contractAddress: contract.address });
    }
  }
  try {
    await ensureDecimals(pairs, Math.min(deadline, Date.now() + 12_000));
  } catch {
    // A decimals miss does not block the logo itself.
  }
  const results: LogoStatus[] = [];
  const pending: string[] = [];
  const queue = [...tokens];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const canonical = queue.shift();
      if (!canonical) return;
      let resolved: Awaited<ReturnType<typeof resolveLogo>>;
      try {
        const identity = await resolveLogoIdentity(canonical, contracts.get(canonical) ?? [], deadline);
        if (!identity && contracts.get(canonical)?.some(row => row.binanceAlpha)) { pending.push(canonical); continue; }
        resolved = identity ? { canonical, symbol: canonical.toLowerCase(), name: identity.name,
          status: "found", png: await verifiedIdentityLogo(identity, fetch, deadline), svg: null,
          sourceUrl: identityLogoUrl(identity), chain: identity.chain, contractAddress: identity.address,
          pngPath: `crypto/${canonical.toLowerCase()}.png`, svgPath: "", decimals: "" }
          : await resolveLogo(canonical, contracts.get(canonical) ?? [], deadline, undefined, ucids.get(canonical) ?? null);
      } catch {
        pending.push(canonical);
        continue;
      }
      if (!resolved) {
        pending.push(canonical);
        continue;
      }
      if (resolved.status === "found" || resolved.status === "missing" || resolved.status === "ambiguous" || resolved.status === "skipped") {
        await saveResolvedLogo(resolved);
      }
      results.push(statusFromResolved(resolved));
    }
  });
  await Promise.all(workers);
  await attachDecimals(results);
  return { results, pending };
}

type StoredLogo = {
  canonical: string;
  symbol: string;
  status: string;
  name: string;
  source_url: string;
  contract_address: string;
  chain: string;
  has_png: boolean;
  has_svg: boolean;
};

async function storedLogoRows(tokens: string[]): Promise<{ rows: StoredLogo[] }> {
  if (!tokens.length) return { rows: [] };
  return getPool().query<StoredLogo>(
    `SELECT a.symbol AS canonical,
            lower(a.symbol) AS symbol,
            CASE
              WHEN bool_or(l.status = 'ambiguous') THEN 'ambiguous'
              WHEN bool_or(l.status = 'found') THEN 'found'
              WHEN bool_or(l.status = 'missing') THEN 'missing'
              ELSE 'missing'
            END AS status,
            a.name,
            COALESCE(MAX(CASE WHEN l.variant = 'png' THEN f.source_url END), '') AS source_url,
            COALESCE(MAX(CASE WHEN f.source LIKE '%:%' THEN substr(f.source, strpos(f.source, ':') + 1) ELSE '' END), '') AS contract_address,
            COALESCE(MAX(split_part(f.source, ':', 1)), '') AS chain,
            bool_or(l.variant = 'png' AND l.status = 'found' AND (l.logo_file_id IS NOT NULL OR l.on_cdn)) AS has_png,
            bool_or(l.variant = 'svg' AND l.status = 'found' AND (l.logo_file_id IS NOT NULL OR l.on_cdn)) AS has_svg
     FROM v3.logo l
     JOIN v3.asset a ON a.id = l.asset_id
     LEFT JOIN v3.logo_file f ON f.id = l.logo_file_id
     WHERE a.symbol = ANY($1::text[])
     GROUP BY a.symbol, a.name`,
    [tokens],
  );
}

export async function saveResolvedLogo(resolved: {
  canonical: string;
  status: string;
  png: Buffer | null;
  svg: string | null;
  sourceUrl: string;
  chain: string;
  contractAddress: string;
}): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const asset = await client.query<{ id: string }>(
      "SELECT id::text FROM v3.asset WHERE symbol = $1 ORDER BY id LIMIT 1",
      [resolved.canonical],
    );
    const assetId = asset.rows[0]?.id;
    if (!assetId) {
      await client.query("COMMIT");
      return;
    }
    for (const variant of ["png", "svg"] as const) {
      const content = variant === "png" ? resolved.png : resolved.svg ? Buffer.from(resolved.svg) : null;
      let fileId: string | null = null;
      if (content && content.length) {
        const sha = createHash("sha256").update(content).digest("hex");
        const file = await client.query<{ id: string }>(
          `INSERT INTO v3.logo_file (asset_id, variant, sha256, content, source_url, source, width_px, height_px, fetched_at)
           VALUES ($1, $2::v3.logo_variant, $3, $4, $5, $6, $7, $8, NOW())
           ON CONFLICT (asset_id, variant, sha256) DO UPDATE SET
             source_url = EXCLUDED.source_url,
             width_px = COALESCE(EXCLUDED.width_px, v3.logo_file.width_px),
             height_px = COALESCE(EXCLUDED.height_px, v3.logo_file.height_px)
           RETURNING id::text`,
          [
            assetId,
            variant,
            sha,
            content,
            resolved.sourceUrl,
            `${resolved.chain}:${resolved.contractAddress}`,
            variant === "png" ? 256 : null,
            variant === "png" ? 256 : null,
          ],
        );
        fileId = file.rows[0]?.id ?? null;
      }
      const storedStatus =
        resolved.status === "found" ? (fileId ? "found" : null)
        : resolved.status === "ambiguous" ? "ambiguous"
        : resolved.status === "skipped" ? "skipped"
        : resolved.status === "missing" ? "missing"
        : null;
      if (!storedStatus) continue;
      if (resolved.status === "found" && !fileId) continue;
      const cdnPath = variant === "png" && fileId ? `crypto/${resolved.canonical.toLowerCase()}.png` : variant === "svg" && fileId ? `crypto/${resolved.canonical.toLowerCase()}.svg` : null;
      await client.query(
        `INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, cdn_path, checked_at)
         VALUES ($1, $2::v3.logo_variant, $3::v3.logo_status, $4, $5, NOW())
         ON CONFLICT (asset_id, variant) DO UPDATE SET
           status = EXCLUDED.status,
           logo_file_id = COALESCE(EXCLUDED.logo_file_id, v3.logo.logo_file_id),
           cdn_path = COALESCE(v3.logo.cdn_path, EXCLUDED.cdn_path),
           checked_at = NOW()
         WHERE NOT (v3.logo.status = 'found' AND v3.logo.logo_file_id IS NOT NULL AND EXCLUDED.status <> 'found')`,
        [assetId, variant, storedStatus, fileId, cdnPath],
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

export async function logoAsset(canonical: string, part: "png" | "svg"): Promise<{ body: Buffer; type: string } | null> {
  const token = cleanCanonicals([canonical])[0];
  if (!token) return null;
  const candidates = (await contractsFor([token])).get(token) ?? [];
  const identity = await resolveLogoIdentity(token, candidates, Date.now() + 15_000);
  if (identity) {
    if (part === "svg") return null;
    return { body: await verifiedIdentityLogo(identity), type: "image/png" };
  }
  if (candidates.some(row => row.binanceAlpha)) return null;
  const contracts = chooseContracts(candidates);
  if (contracts.ambiguous) return null;
  const reviewed = contracts.contracts.map(row => reviewedAsset(token, row.chain, row.address)).find(Boolean);
  if (reviewed && !contracts.ambiguous) {
    if (part === "svg") return null; // An old SVG may belong to a different asset.
    const body = await verifiedIdentityLogo({ ...reviewed, sourceUrl: identityLogoUrl(reviewed) });
    return { body, type: "image/png" };
  }
  if (contracts.contracts.length) {
    if (contracts.ambiguous || part === "svg") return null;
    const assets = await getPool().query<{ ucid: number | null }>("SELECT ucid FROM v3.asset WHERE symbol = $1", [token]);
    const ids = new Set(assets.rows.map(row => row.ucid).filter((id): id is number => id !== null));
    if (ids.size !== 1) return null;
    const deadline = Date.now() + 15_000;
    for (const contract of contracts.contracts) {
      const identity = await resolveAssetIdentity({ symbol: token, chain: contract.chain, address: contract.address, ucid: [...ids][0]! }, fetch, deadline);
      if (identity) return { body: await verifiedIdentityLogo(identity, fetch, deadline), type: "image/png" };
    }
    return null;
  }
  const file = await getPool().query<{ content: Buffer | null }>(
    `SELECT f.content
     FROM v3.logo l
     JOIN v3.logo_file f ON f.id = l.logo_file_id
     JOIN v3.asset a ON a.id = l.asset_id
     WHERE a.symbol = $1 AND l.variant = $2::v3.logo_variant
     LIMIT 1`,
    [token, part],
  );
  const body = file.rows[0]?.content;
  if (!body) return null;
  return { body, type: part === "png" ? "image/png" : "image/svg+xml" };
}
