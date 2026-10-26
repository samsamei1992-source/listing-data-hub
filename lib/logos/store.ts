import { randomBytes } from "node:crypto";

import { getPool } from "../db";
import { chooseContracts, type LogoContract } from "./contracts";
import { lookupCdn } from "./inventory";
import type { ManifestRow } from "./manifest";
import { toManifestCsv } from "./manifest";
import { resolveLogo, type ResolvedLogo } from "./sources";
import { zipSync, strToU8 } from "fflate";

import { FETCH_BATCH, SELECTION_LIMIT } from "./limits";

export type Selection = {
  id: string;
  name: string;
  canonicals: string[];
};

function cleanCanonicals(values: unknown, limit = SELECTION_LIMIT): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  for (const value of values) {
    const token = String(value ?? "").trim().toUpperCase();
    if (!token || token.length > 32) continue;
    seen.add(token);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

async function knownCanonicals(canonicals: string[]): Promise<string[]> {
  if (!canonicals.length) return [];
  const result = await getPool().query<{ canonical: string }>(
    "SELECT DISTINCT canonical FROM instruments WHERE canonical = ANY($1::text[])",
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
      `INSERT INTO selections (id, name, created_at, updated_at) VALUES ($1, $2, NOW(), NOW())`,
      [id, name],
    );
    for (const canonical of canonicals) {
      await client.query(
        `INSERT INTO selection_tokens (selection_id, canonical) VALUES ($1, $2)`,
        [id, canonical],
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
    await client.query(`UPDATE selections SET name = $2, updated_at = NOW() WHERE id = $1`, [id, name]);
    await client.query(`DELETE FROM selection_tokens WHERE selection_id = $1`, [id]);
    for (const canonical of canonicals) {
      await client.query(
        `INSERT INTO selection_tokens (selection_id, canonical) VALUES ($1, $2)`,
        [id, canonical],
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
    "SELECT id, name FROM selections WHERE id = $1",
    [id],
  );
  const row = header.rows[0];
  if (!row) return null;
  const tokens = await pool.query<{ canonical: string }>(
    "SELECT canonical FROM selection_tokens WHERE selection_id = $1 ORDER BY canonical",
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
    `SELECT canonical, chain, contract_address, ambiguous
     FROM token_contracts
     WHERE canonical = ANY($1::text[])`,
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

export async function logoStatus(canonicals: string[]): Promise<LogoStatus[]> {
  const tokens = cleanCanonicals(canonicals, 200);
  const contracts = await contractsFor(tokens);
  const cached = await getPool().query<{
    canonical: string;
    symbol: string;
    status: string;
    name: string;
    source_url: string;
    contract_address: string;
    chain: string;
    has_png: boolean;
    has_svg: boolean;
  }>(
    `SELECT canonical, symbol, status, name, source_url, contract_address, chain,
            png IS NOT NULL AS has_png, svg IS NOT NULL AND svg <> '' AS has_svg
     FROM logo_assets WHERE canonical = ANY($1::text[])`,
    [tokens],
  );
  const byCanonical = new Map(cached.rows.map((row) => [row.canonical, row]));
  return tokens.map((canonical) => {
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
    const status = hit.status === "found" || hit.status === "missing" || hit.status === "ambiguous" ? hit.status : "missing";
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
}

export async function fetchLogos(canonicals: string[]): Promise<{ results: LogoStatus[]; pending: string[] }> {
  const tokens = cleanCanonicals(canonicals).slice(0, FETCH_BATCH);
  const deadline = Date.now() + 45_000;
  const contracts = await contractsFor(tokens);
  const results: LogoStatus[] = [];
  const pending: string[] = [];
  const queue = [...tokens];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const canonical = queue.shift();
      if (!canonical) return;
      let resolved: Awaited<ReturnType<typeof resolveLogo>>;
      try {
        resolved = await resolveLogo(canonical, contracts.get(canonical) ?? [], deadline);
      } catch {
        pending.push(canonical);
        continue;
      }
      if (!resolved) {
        pending.push(canonical);
        continue;
      }
      if (resolved.status === "found" || resolved.status === "missing") {
        await getPool().query(
          `INSERT INTO logo_assets (
             canonical, symbol, status, name, png, svg, source_url, contract_address, chain, fetched_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
           ON CONFLICT (canonical) DO UPDATE SET
             symbol = EXCLUDED.symbol,
             status = EXCLUDED.status,
             name = EXCLUDED.name,
             png = EXCLUDED.png,
             svg = EXCLUDED.svg,
             source_url = EXCLUDED.source_url,
             contract_address = EXCLUDED.contract_address,
             chain = EXCLUDED.chain,
             fetched_at = EXCLUDED.fetched_at`,
          [
            resolved.canonical,
            resolved.symbol,
            resolved.status,
            resolved.name,
            resolved.png,
            resolved.svg,
            resolved.sourceUrl,
            resolved.contractAddress,
            resolved.chain,
          ],
        );
      }
      results.push(statusFromResolved(resolved));
    }
  });
  await Promise.all(workers);
  return { results, pending };
}

export async function exportSelection(id: string): Promise<{ zip: Buffer; filename: string } | { pending: string[] } | null> {
  const selection = await getSelection(id);
  if (!selection) return null;
  const statuses = await logoStatus(selection.canonicals);
  const waiting = statuses.filter((row) => row.status === "unchecked").map((row) => row.canonical);
  if (waiting.length) return { pending: waiting };
  const ready = statuses.filter(
    (row): row is (typeof statuses)[number] & { status: ManifestRow["status"] } => row.status !== "unchecked",
  );

  const files = await getPool().query<{ canonical: string; png: Buffer | null; svg: string | null }>(
    `SELECT canonical, png, svg FROM logo_assets WHERE canonical = ANY($1::text[])`,
    [selection.canonicals],
  );
  const byCanonical = new Map(files.rows.map((row) => [row.canonical, row]));
  const manifest: ManifestRow[] = ready.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    pngPath: row.pngPath,
    svgPath: row.svgPath,
    sourceUrl: row.sourceUrl,
    status: row.status,
    contractAddress: row.contractAddress,
    chain: row.chain,
    decimals: "",
  }));
  const entries: Record<string, Uint8Array> = {
    "logos.csv": strToU8(toManifestCsv(manifest)),
  };
  for (const row of ready) {
    if (row.status !== "found") continue;
    const file = byCanonical.get(row.canonical);
    if (row.pngPath && file?.png) entries[row.pngPath] = new Uint8Array(file.png);
    if (row.svgPath && file?.svg) entries[row.svgPath] = strToU8(file.svg);
  }
  const zipped = zipSync(entries, { level: 6 });
  return { zip: Buffer.from(zipped), filename: `crypto-logos-${selection.id}.zip` };
}
