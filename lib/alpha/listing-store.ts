import { getPool } from "../db";
import type { ChecklistRow } from "./types";
import { loadChecklist } from "./store";
import { assessBatchReadiness, type BatchReadiness } from "./batch-readiness";
import type { BundleContract, BundleTokenInput } from "./bundle";

export type BatchContext = {
  selectionId: string;
  name: string;
  inputs: BundleTokenInput[];
  readiness: BatchReadiness;
};

type ContractSql = {
  canonical: string;
  chain_id: string;
  chain_name: string;
  kind: "native" | "token";
  contract_address: string;
  ambiguous: boolean;
  decimals: number | null;
  ucid: number | null;
  liquidity_usd: string | null;
};

type LogoSql = { canonical: string; variant: "png" | "svg"; content: Buffer };

function pairKey(canonical: string, chain: string, address: string): string {
  return `${canonical}\n${chain}\n${address}`;
}

function asBuffer(content: Buffer | Uint8Array): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content);
}

function checklistIndex(rows: ChecklistRow[]): Map<string, ChecklistRow> {
  return new Map(rows.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
}

/** Reads the selection and assembles batch inputs plus a shared readiness summary. */
export async function loadBatchContext(selectionId: string): Promise<BatchContext | null> {
  const checklist = await loadChecklist(selectionId);
  if (!checklist) return null;
  const canonicals = [...new Set(checklist.rows.map((row) => row.canonical))];
  const pool = getPool();
  const [contracts, logos] = await Promise.all([
    pool.query<ContractSql>(
      `SELECT a.symbol AS canonical, a.ucid, c.id AS chain_id, c.name AS chain_name, ac.kind,
              COALESCE(ac.address, '') AS contract_address,
              (ac.status = 'ambiguous') AS ambiguous,
              CASE WHEN ac.verified_at IS NOT NULL THEN ac.decimals ELSE NULL END AS decimals,
              dex.liquidity_usd::text AS liquidity_usd
       FROM v3.asset a
       JOIN v3.asset_contract ac ON ac.asset_id = a.id
       JOIN v3.chain c ON c.id = ac.chain_id
       LEFT JOIN LATERAL (
         SELECT d.liquidity_usd
         FROM v3.dex_check_latest d
         JOIN v3.data_source ds ON ds.id = d.data_source_id AND ds.code = 'dexscreener'
         WHERE d.asset_contract_id = ac.id
         LIMIT 1
       ) dex ON TRUE
       WHERE a.symbol = ANY($1::text[])`,
      [canonicals],
    ),
    pool.query<LogoSql>(
      `SELECT a.symbol AS canonical, l.variant, f.content
       FROM v3.logo l
       JOIN v3.logo_file f ON f.id = l.logo_file_id
       JOIN v3.asset a ON a.id = l.asset_id
       WHERE a.symbol = ANY($1::text[]) AND l.variant IN ('png', 'svg') AND f.content IS NOT NULL`,
      [canonicals],
    ),
  ]);

  const checks = checklistIndex(checklist.rows);
  const png = new Map<string, Buffer>();
  const svg = new Map<string, Buffer>();
  for (const row of logos.rows) {
    const body = asBuffer(row.content);
    if (row.variant === "png" && !png.has(row.canonical)) png.set(row.canonical, body);
    if (row.variant === "svg" && !svg.has(row.canonical)) svg.set(row.canonical, body);
  }

  const grouped = new Map<string, BundleContract[]>();
  const ucidBySymbol = new Map<string, number | null>();
  for (const row of contracts.rows) {
    ucidBySymbol.set(row.canonical, row.ucid === null || row.ucid === undefined ? null : Number(row.ucid));
    const check = checks.get(pairKey(row.canonical, row.chain_name, row.contract_address));
    const liquidityRaw = row.liquidity_usd?.trim();
    const liquidityParsed = liquidityRaw ? Number(liquidityRaw) : NaN;
    const contract: BundleContract = {
      chainId: row.chain_id,
      chainName: row.chain_name,
      kind: row.kind,
      contractAddress: row.contract_address,
      ambiguous: Boolean(row.ambiguous) || Boolean(check?.ambiguous),
      decimals: row.decimals === null || row.decimals === undefined ? null : Number(row.decimals),
      liquidityUsd: Number.isFinite(liquidityParsed) ? liquidityParsed : null,
      rangoRoute: check?.checkedAt ? check.rangoRoute : "",
    };
    const list = grouped.get(row.canonical) ?? [];
    list.push(contract);
    grouped.set(row.canonical, list);
  }

  const fa = new Map<string, { exchangeName: string; faName: string; faSymbol: string }>();
  for (const row of checklist.rows) {
    if (!fa.has(row.canonical)) {
      fa.set(row.canonical, { exchangeName: row.exchangeName, faName: row.faName, faSymbol: row.faSymbol });
    }
  }

  const inputs: BundleTokenInput[] = canonicals.map((canonical) => {
    const meta = fa.get(canonical);
    return {
      canonical,
      exchangeName: meta?.exchangeName || canonical,
      faName: meta?.faName ?? "",
      faSymbol: meta?.faSymbol ?? "",
      ucid: ucidBySymbol.get(canonical) ?? null,
      png: png.get(canonical) ?? null,
      svg: svg.get(canonical) ?? null,
      contracts: grouped.get(canonical) ?? [],
    };
  });

  const readiness = assessBatchReadiness(inputs);
  return { selectionId, name: checklist.name, inputs, readiness };
}
