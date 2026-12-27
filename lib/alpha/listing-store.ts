import { getPool } from "../db";
import { resolveFa } from "./fa-generate";
import { verdicts } from "./text";
import { createAssetIdentityResolver, verifiedIdentityLogo, type AssetIdentity } from "./asset-identity";
import { assetAddressKey, reviewedAsset } from "./reviewed-assets";
import { identityKey, loadIdentityEvidence, saveIdentityEvidence, validIdentityEvidence, type IdentityEvidence } from "./identity-store";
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
  verifiedIdentities: IdentityEvidence[];
};

export type ContractSql = {
  contract_id?: string;
  canonical: string;
  chain_id: string;
  chain_name: string;
  kind: "native" | "token";
  contract_address: string;
  ambiguous: boolean;
  decimals: number | null;
  ucid: number | null;
  liquidity_usd: string | null;
  binance_alpha?: boolean;
};

function pairKey(canonical: string, chain: string, address: string): string {
  return `${canonical}\n${chain}\n${address}`;
}

function checklistIndex(rows: ChecklistRow[]): Map<string, ChecklistRow> {
  return new Map(rows.map((row) => [pairKey(row.canonical, row.network, row.contractAddress), row]));
}

/** Reads the selection and assembles batch inputs plus a shared readiness summary. */
export async function loadBatchContext(selectionId: string, providedChecklist?: Checklist): Promise<BatchContext | null> {
  const checklist = providedChecklist ?? await loadChecklist(selectionId);
  if (!checklist) return null;
  const canonicals = [...new Set(checklist.rows.map((row) => row.canonical))];
  const records = await loadBatchRecords(canonicals);
  const evidence = await loadIdentityEvidence(records.map(row => ({ symbol: row.canonical, chain: row.chain_id, address: row.contract_address })));
  const context = await buildBatchContext(selectionId, checklist, records, fetch, { evidence });
  await saveIdentityEvidence(context.verifiedIdentities.filter(identity => !evidence.some(saved => identityKey(saved) === identityKey(identity))));
  return context;
}

export async function loadBatchRecords(canonicals: string[]): Promise<ContractSql[]> {
  const pool = getPool();
  const contracts = await pool.query<ContractSql>(
      `SELECT ac.id::text AS contract_id, a.symbol AS canonical, a.ucid, c.id AS chain_id, c.name AS chain_name, ac.kind,
              COALESCE(ac.address, '') AS contract_address,
              (ac.status = 'ambiguous') AS ambiguous,
              CASE WHEN ac.verified_at IS NOT NULL THEN ac.decimals ELSE NULL END AS decimals,
              dex.liquidity_usd::text AS liquidity_usd,
              EXISTS (SELECT 1 FROM v3.asset_contract_source cs
                      JOIN v3.data_source ds ON ds.id = cs.data_source_id
                      WHERE cs.asset_contract_id = ac.id AND ds.code = 'binance-alpha') AS binance_alpha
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
  return contracts.rows;
}

/** Shared export/checklist assembly, with an injectable transport for regression tests. */
export async function buildBatchContext(
  selectionId: string, checklist: Checklist, records: ContractSql[], fetchImpl: typeof fetch = fetch,
  options: { evidence?: IdentityEvidence[]; budgetMs?: number } = {},
): Promise<BatchContext> {
  const canonicals = [...new Set(checklist.rows.map(row => row.canonical))];
  const contracts = { rows: records };
  const checks = checklistIndex(checklist.rows);
  const identities = new Map<string, AssetIdentity>();
  const verifiedIdentities: IdentityEvidence[] = [];
  const saved = new Map((options.evidence ?? []).map(row => [identityKey(row), row]));
  const png = new Map<number, Buffer>();
  const deadline = Date.now() + (options.budgetMs ?? 20_000);
  const resolveIdentity = createAssetIdentityResolver(fetchImpl, deadline);
  const bySymbol = new Map<string, ContractSql[]>();
  for (const row of records) {
    const group = bySymbol.get(row.canonical) ?? [];
    group.push(row);
    bySymbol.set(row.canonical, group);
  }
  const queue = [...bySymbol.values()];
  const artwork = new Map<number, Promise<Buffer>>();
  await Promise.all(Array.from({ length: Math.min(12, queue.length) }, async () => {
    while (queue.length && Date.now() < deadline) {
      const group = queue.shift()!;
      const anchors = group.filter(row => row.binance_alpha || reviewedAsset(row.canonical, row.chain_id, row.contract_address));
      const verify = async (row: ContractSql, expected?: number) => {
        if (row.kind === "native" || !row.contract_address) return;
        const input = { symbol: row.canonical, chain: row.chain_id, address: row.contract_address,
          ucid: expected ?? row.ucid, discover: expected === undefined };
        const cached = saved.get(identityKey(input));
        const identity = !reviewedAsset(input.symbol, input.chain, input.address) && cached && validIdentityEvidence(cached, input) && (expected === undefined || expected === cached.ucid)
          ? cached : await resolveIdentity(input);
        if (identity) {
          identities.set(pairKey(row.canonical, row.chain_id, row.contract_address), identity);
          verifiedIdentities.push({ ...identity, verifiedAt: identity === cached ? cached.verifiedAt : new Date().toISOString() });
        }
      };
      await Promise.all(anchors.map(row => verify(row)));
      const anchorIds = new Set(anchors.map(row => identities.get(pairKey(row.canonical, row.chain_id, row.contract_address))?.ucid).filter((id): id is number => id != null));
      const expected = anchorIds.size === 1 ? [...anchorIds][0] : undefined;
      await Promise.all(group.filter(row => !anchors.includes(row)).map(row => verify(row, expected)));
      // Unrelated ticker matches must not override a Binance/reviewed contract identity.
      if (anchorIds.size) {
        for (const row of group) {
          const key = pairKey(row.canonical, row.chain_id, row.contract_address), identity = identities.get(key);
          if (identity && !anchorIds.has(identity.ucid)) identities.delete(key);
        }
      }
      const verified = group.map(row => identities.get(pairKey(row.canonical, row.chain_id, row.contract_address))).filter((value): value is AssetIdentity => !!value);
      for (const identity of verified) {
        let pending = artwork.get(identity.ucid);
        if (!pending) { pending = verifiedIdentityLogo(identity, fetchImpl, deadline); artwork.set(identity.ucid, pending); }
        try { png.set(identity.ucid, await pending); }
        catch { /* Fail closed: don't export an old ticker-matched PNG or SVG. */ }
      }
    }
  }));
  const identitiesBySymbol = new Map<string, Map<number, AssetIdentity>>();
  for (const identity of identities.values()) {
    const byId = identitiesBySymbol.get(identity.symbol) ?? new Map<number, AssetIdentity>();
    byId.set(identity.ucid, identity);
    identitiesBySymbol.set(identity.symbol, byId);
  }
  const grouped = new Map<string, BundleContract[]>();
  const unresolvedOfficial = new Set([...bySymbol].filter(([, rows]) => {
    const official = rows.filter(row => row.binance_alpha);
    return official.length > 0 && official.some(row => !identities.has(pairKey(row.canonical, row.chain_id, row.contract_address)));
  }).map(([symbol]) => symbol));
  const verifiedOnChain = new Map<string, Set<string>>();
  for (const row of contracts.rows) {
    if (!identities.has(pairKey(row.canonical, row.chain_id, row.contract_address))) continue;
    const key = pairKey(row.canonical, row.chain_id, ""), addresses = verifiedOnChain.get(key) ?? new Set<string>();
    addresses.add(assetAddressKey(row.contract_address));
    verifiedOnChain.set(key, addresses);
  }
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
      ambiguous: identity && !conflicting && verifiedOnChain.get(pairKey(row.canonical, row.chain_id, ""))?.size === 1
        ? false : Boolean(row.ambiguous) || Boolean(check?.ambiguous),
      decimals: row.decimals === null || row.decimals === undefined ? null : Number(row.decimals),
      liquidityUsd: Number.isFinite(liquidityParsed) ? liquidityParsed : null,
      liquiditySource: check?.liquiditySource || (Number.isFinite(liquidityParsed) ? "dexscreener" : ""),
      volume24hUsd: check?.dexscreenerVolume24hUsd?.trim() && Number.isFinite(Number(check.dexscreenerVolume24hUsd))
        ? Number(check.dexscreenerVolume24hUsd) : null,
      taxCheck: check?.taxCheck ?? null,
      rangoRoute: check?.checkedAt ? check.rangoRoute : "",
      rangoQuote: check?.rangoQuote ?? null,
      rangoError: check?.flags.split(";").find(flag => flag.startsWith("rango:"))?.slice(6),
      identityError: unresolvedOfficial.has(row.canonical) ? "Binance Alpha contract identity is not fully verified"
        : conflicting ? "Conflicting contract identities for this ticker" : identity ? "" : "CoinMarketCap identity not verified for this contract/network",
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
    const record = contracts.rows.find(c => c.canonical === row.canonical && c.chain_name === row.network && assetAddressKey(c.contract_address) === assetAddressKey(row.contractAddress));
    const identity = record ? identities.get(pairKey(row.canonical, record.chain_id, record.contract_address)) : undefined;
    if (!identity) {
      const updated = { ...row, flags: [...(row.flags ?? "").split(";").filter(Boolean), "identity_unverified"].join(";") };
      return { ...updated, ...verdicts(updated) };
    }
    const token = inputs.find(input => input.canonical === row.canonical);
    const generatedLabels = resolveFa({ canonical: row.canonical, onchainName: row.name ?? "",
      liveName: row.faName ?? "", liveSymbol: row.faSymbol ?? "", liveSource: row.faSource ?? "",
      liveEn: row.exchangeName ?? "", verifiedName: identity.name });
    const hasLogo = png.has(identity.ucid);
    const resolvedContract = grouped.get(row.canonical)?.find(c => c.chainId === record?.chain_id && assetAddressKey(c.contractAddress) === assetAddressKey(row.contractAddress));
    const flagParts = (row.flags ?? "").split(";").filter(Boolean).filter(flag =>
      !["logo_missing", "logo_unchecked", "logo_ambiguous", "fa_missing"].includes(flag) &&
      !(flag === "ambiguous_contract" && resolvedContract?.ambiguous === false));
    if (!hasLogo) flagParts.push("logo_missing");
    const updated = { ...row, ambiguous: resolvedContract?.ambiguous ?? row.ambiguous, exchangeName: identity.name,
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
  return { selectionId, name: checklist.name, inputs, readiness, checklistRows, verifiedIdentities };
}
