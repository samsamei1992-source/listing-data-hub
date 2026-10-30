import { createHash, randomBytes } from "node:crypto";

import { getPool } from "../db";
import { ensureDecimals } from "../collector/decimals";
import { chooseContracts, type LogoContract } from "./contracts";
import { lookupCdn } from "./inventory";
import type { ManifestRow } from "./manifest";
import { toManifestCsv } from "./manifest";
import { LogoRetry } from "./policy";
import { loadLogoCatalogs, resolveLogo, type ResolvedLogo } from "./sources";

import { FETCH_BATCH, PAYLOAD_LIMIT } from "./limits";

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
  }>(
    `SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS contract_address,
            (ac.status = 'ambiguous') AS ambiguous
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
    });
    map.set(row.canonical, list);
  }
  return map;
}

export type LogoStatus = Omit<ManifestRow, "status"> & {
  canonical: string;
  status: ManifestRow["status"] | "unchecked";
};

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
  const rows: LogoStatus[] = tokens.map((canonical): LogoStatus => {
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
  let catalogs;
  try {
    catalogs = await loadLogoCatalogs();
  } catch (error) {
    if (error instanceof LogoRetry) return { results: [], pending: tokens };
    throw error;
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
        resolved = await resolveLogo(canonical, contracts.get(canonical) ?? [], deadline, catalogs);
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

export type LogoPackage = {
  filename: string;
  csv: string;
  files: { canonical: string; pngPath: string; svgPath: string }[];
};

export async function exportSelection(id: string, options?: { includeCdn?: boolean }): Promise<LogoPackage | { pending: string[] } | null> {
  const selection = await getSelection(id);
  if (!selection) return null;
  const statuses = await logoStatus(selection.canonicals);
  const waiting = statuses.filter((row) => row.status === "unchecked").map((row) => row.canonical);
  if (waiting.length) return { pending: waiting };
  const ready = statuses.filter(
    (row): row is (typeof statuses)[number] & { status: ManifestRow["status"] } => row.status !== "unchecked",
  );
  const manifest: ManifestRow[] = ready.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    pngPath: row.pngPath,
    svgPath: row.svgPath,
    sourceUrl: row.sourceUrl,
    status: row.status,
    contractAddress: row.contractAddress,
    chain: row.chain,
    decimals: row.decimals,
  }));
  const files = ready
    .filter((row) => {
      if (!(row.pngPath || row.svgPath)) return false;
      if (row.status === "found") return true;
      return Boolean(options?.includeCdn && row.status === "on_cdn");
    })
    .map((row) => ({ canonical: row.canonical, pngPath: row.pngPath, svgPath: row.svgPath }));
  return { filename: `crypto-logos-${selection.id}.zip`, csv: toManifestCsv(manifest), files };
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
            COALESCE(MAX(f.source_url), '') AS source_url,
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

async function saveResolvedLogo(resolved: {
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
