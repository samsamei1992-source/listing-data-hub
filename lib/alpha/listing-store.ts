import { getPool } from "../db";
import { resolveFa } from "./fa-generate";
import { verdicts } from "./text";
import { resolveAssetIdentity, verifiedIdentityLogo, type AssetIdentity } from "./asset-identity";
import type { Checklist, ChecklistRow } from "./types";
import { loadChecklist } from "./store";
import { assessBatchReadiness, type BatchReadiness } from "./batch-readiness";
import type { BundleContract, BundleTokenInput } from "./bundle";

export type BatchContext = {
  selectionId: string;
  name: string;
  inputs: BundleTokenInput[];
  readiness: BatchReadiness;
  checklistRows: ChecklistRow[];
};

export type ContractSql = {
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

function pairKey(canonical: string, chain: string, address: string): string {
  return `${canonical}\n${chain}\n${address}`;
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
  const contracts = await pool.query<ContractSql>(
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
    );
  return buildBatchContext(selectionId, checklist, contracts.rows);
}

/** Shared export/checklist assembly, with an injectable transport for regression tests. */
export async function buildBatchContext(
  selectionId: string, checklist: Checklist, records: ContractSql[], fetchImpl: typeof fetch = fetch,
): Promise<BatchContext> {
  const canonicals = [...new Set(checklist.rows.map(row => row.canonical))];
  const contracts = { rows: records };
  const checks = checklistIndex(checklist.rows);
  const identities = new Map<string, AssetIdentity>();
  const png = new Map<number, Buffer>();
  const deadline = Date.now() + 20_000;
  const queue = [...contracts.rows];
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    while (queue.length && Date.now() < deadline) {
      const row = queue.shift()!;
      if (row.kind === "native" || !row.contract_address) continue;
      const identity = await resolveAssetIdentity({
        symbol: row.canonical, chain: row.chain_id, address: row.contract_address, ucid: row.ucid,
      }, fetchImpl, deadline);
      if (!identity) continue;
      identities.set(pairKey(row.canonical, row.chain_id, row.contract_address), identity);
      try { png.set(identity.ucid, await verifiedIdentityLogo(identity, fetchImpl, deadline)); }
      catch { /* Fail closed: don't export an old ticker-matched PNG or SVG. */ }
    }
  }));
  const identitiesBySymbol = new Map<string, Map<number, AssetIdentity>>();
  for (const identity of identities.values()) {
    const byId = identitiesBySymbol.get(identity.symbol) ?? new Map<number, AssetIdentity>();
    byId.set(identity.ucid, identity);
    identitiesBySymbol.set(identity.symbol, byId);
  }
  const grouped = new Map<string, BundleContract[]>();
  for (const row of contracts.rows) {
    const identity = identities.get(pairKey(row.canonical, row.chain_id, row.contract_address));
    const conflicting = (identitiesBySymbol.get(row.canonical)?.size ?? 0) > 1;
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
      identityError: conflicting ? "Conflicting contract identities for this ticker" : identity ? "" : "CoinMarketCap identity not verified for this contract/network",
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
    const byId = identitiesBySymbol.get(canonical);
    const identity = byId?.size === 1 ? [...byId.values()][0] : undefined;
    const labels = resolveFa({
      canonical, onchainName: "", liveName: meta?.faName ?? "", liveSymbol: meta?.faSymbol ?? "",
      liveSource: "catalog", liveEn: meta?.exchangeName ?? "", verifiedName: identity?.name,
    });
    return {
      canonical,
      exchangeName: identity?.name || meta?.exchangeName || canonical,
      faName: identity?.faName ?? labels.faName,
      faSymbol: identity?.faSymbol ?? labels.faSymbol,
      ucid: identity?.ucid ?? null,
      png: identity ? png.get(identity.ucid) ?? null : null,
      svg: null,
      contracts: grouped.get(canonical) ?? [],
    };
  });

  const readiness = assessBatchReadiness(inputs);
  const checklistRows = checklist.rows.map(row => {
    const identity = identities.get(pairKey(row.canonical, contracts.rows.find(c => c.chain_name === row.network)?.chain_id ?? row.network, row.contractAddress));
    if (!identity) return row;
    const token = inputs.find(input => input.canonical === row.canonical);
    const generatedLabels = resolveFa({ canonical: row.canonical, onchainName: row.name ?? "",
      liveName: row.faName ?? "", liveSymbol: row.faSymbol ?? "", liveSource: row.faSource ?? "",
      liveEn: row.exchangeName ?? "", verifiedName: identity.name });
    const hasLogo = png.has(identity.ucid);
    const flagParts = (row.flags ?? "").split(";").filter(Boolean).filter(flag =>
      !["logo_missing", "logo_unchecked", "logo_ambiguous", "fa_missing"].includes(flag));
    if (!hasLogo) flagParts.push("logo_missing");
    const updated = { ...row, exchangeName: identity.name,
      faName: identity.faName ?? token?.faName ?? row.faName,
      faSymbol: identity.faSymbol ?? token?.faSymbol ?? row.faSymbol,
      faSource: identity.faName ? "reviewed" : generatedLabels.faSource,
      faSymbolSource: identity.faSymbol ? "reviewed" : generatedLabels.faSymbolSource,
      logoStatus: hasLogo ? "found" : "missing",
      logoPath: hasLogo ? `crypto/${row.canonical.toLowerCase()}.png` : "",
      flags: flagParts.join(";"),
    };
    if (!updated.faName) updated.flags = [...flagParts, "fa_missing"].join(";");
    return { ...updated, ...verdicts(updated) };
  });
  return { selectionId, name: checklist.name, inputs, readiness, checklistRows };
}
