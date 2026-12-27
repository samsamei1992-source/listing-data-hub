import { nativeQuoteForChain } from "./native-quote";
import type { BundleContract, BundleTokenInput } from "./bundle";
import { alphaNetworkSupported, rangoAssessmentReasons, worstImpact, totalQuoteFees, type RangoAssessment } from "./policy";
import { compare, decimalText } from "./quote-math";
import { taxAssessmentReasons } from "./trade-tax";

export const REASON = {
  missingContract: "missing contract address",
  decimalsUnverified: "decimals not verified",
  missingUcid: "ucid not found on CoinMarketCap",
  ambiguousChain: "more than one contract on the same chain",
  missingLogo: "missing logo",
  missingPersian: "missing Persian name",
  missingPersianSymbol: "missing Persian symbol",
  noNativeQuote: "no native quote for the chain",
  invalidSymbol: "symbol must match ^[a-z0-9_]+$ after lowercasing",
  missingContracts: "no contract rows",
  badLogoPng: "logo PNG invalid or wrong size",
  noLiquidityData: "no liquidity data, run checks",
  noDexscreenerLiquidity: "no DexScreener liquidity pool data",
  liquidityTie: "liquidity tie",
  rangoRouteRequired: "Rango route not confirmed on this network",
  unsupportedAlphaNetwork: "network is not supported by Nobitex Alpha",
  taxCheckRequired: "trade tax check required",
  honeypot: "honeypot detected",
} as const;

export type RowReason = { chainId: string; network: string; contractAddress?: string; reasons: string[] };

export type PickedNetwork = {
  chainId: string;
  chainName: string;
  contractAddress: string;
  decimals: number;
  liquidityUsd: number;
  volume24hUsd: number | null;
  worstImpactPct: string;
  rangoQuote: RangoAssessment;
};

export type NetworkOption = {
  chainId: string;
  chainName: string;
  contractAddress: string;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  rangoQuote: RangoAssessment | null;
  eligible: boolean;
  reasons: string[];
};

export type TokenReadiness = {
  canonical: string;
  ready: boolean;
  rows: RowReason[];
  picked?: PickedNetwork;
  alternatives: NetworkOption[];
};

export type BatchReadiness = {
  readyCount: number;
  notReadyCount: number;
  tokens: TokenReadiness[];
  notReady: Array<{ canonical: string; rows: RowReason[] }>;
};

const SYMBOL_RE = /^[a-z0-9_]+$/;

function isNativeRow(row: BundleContract): boolean {
  return row.kind === "native" || !row.contractAddress.trim();
}

function contractsOnChain(contracts: BundleContract[]): Map<string, BundleContract[]> {
  const byChain = new Map<string, BundleContract[]>();
  for (const row of contracts) {
    const list = byChain.get(row.chainId) ?? [];
    list.push(row);
    byChain.set(row.chainId, list);
  }
  return byChain;
}

function tokenLevelReasons(token: BundleTokenInput): string[] {
  const symbol = token.canonical.trim();
  const stem = symbol.toLowerCase();
  const reasons: string[] = [];
  const conflictingIdentity = token.contracts.some(row => row.identityError === "Conflicting contract identities for this ticker");
  if (!SYMBOL_RE.test(stem)) reasons.push(REASON.invalidSymbol);
  if (!token.faName.trim()) reasons.push(REASON.missingPersian);
  if (!token.faSymbol.trim()) reasons.push(REASON.missingPersianSymbol);
  if (!conflictingIdentity && (token.ucid === null || !Number.isInteger(token.ucid) || token.ucid <= 0)) reasons.push(REASON.missingUcid);
  if (!conflictingIdentity && !token.png) reasons.push(REASON.missingLogo);
  return reasons;
}

function chainRowReasons(tokenReasons: string[], row: BundleContract, chainAmbiguous: boolean): string[] {
  const placeReasons = [...tokenReasons];
  if (!alphaNetworkSupported(row.chainId)) placeReasons.push(REASON.unsupportedAlphaNetwork);
  if (row.identityError) placeReasons.push(row.identityError);
  if (chainAmbiguous) {
    placeReasons.push(REASON.ambiguousChain);
    return placeReasons;
  }
  const contract = row.contractAddress.trim();
  if (!contract) placeReasons.push(REASON.missingContract);
  if (row.decimals === null || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 36) {
    placeReasons.push(REASON.decimalsUnverified);
  }
  if (row.ambiguous) placeReasons.push(REASON.ambiguousChain);
  if (!nativeQuoteForChain(row.chainId)) placeReasons.push(REASON.noNativeQuote);
  if (row.rangoRoute !== "yes") placeReasons.push(row.rangoError ? `${REASON.rangoRouteRequired}: ${row.rangoError}` : REASON.rangoRouteRequired);
  placeReasons.push(...rangoAssessmentReasons(row.chainId, row.contractAddress, row.rangoQuote));
  if (row.liquiditySource !== "dexscreener" || row.liquidityUsd == null || !Number.isFinite(row.liquidityUsd) || row.liquidityUsd <= 0) {
    placeReasons.push(REASON.noDexscreenerLiquidity);
  }
  placeReasons.push(...taxAssessmentReasons(row.chainId, row.contractAddress, row.taxCheck));
  return placeReasons;
}

/** Shared gate for the checklist summary and the batch ZIP export. */
export function assessBatchReadiness(tokens: BundleTokenInput[]): BatchReadiness {
  const assessed: TokenReadiness[] = tokens.map((token) => assessToken(token));
  const readyCount = assessed.filter((row) => row.ready).length;
  const notReady = assessed
    .filter((row) => !row.ready)
    .map((row) => ({ canonical: row.canonical, rows: row.rows.filter((r) => r.reasons.length) }));
  return {
    readyCount,
    notReadyCount: assessed.length - readyCount,
    tokens: assessed,
    notReady,
  };
}

function assessToken(token: BundleTokenInput): TokenReadiness {
  const symbol = token.canonical.trim();
  const tokenReasons = tokenLevelReasons(token);
  const rows: RowReason[] = [];
  const alternatives: NetworkOption[] = [];
  const contractRows = token.contracts.filter((row) => !isNativeRow(row));

  if (!contractRows.length) {
    rows.push({ chainId: "", network: "", reasons: [...tokenReasons, REASON.missingContracts] });
    return { canonical: symbol, ready: false, rows, alternatives };
  }

  // A rejected same-ticker contract is evidence to display, not an eligible competitor.
  const rejected = contractRows.filter(row => row.identityError);
  const recordOption = (row: BundleContract, reasons: string[]) => {
    rows.push({ chainId: row.chainId, network: row.chainId, contractAddress: row.contractAddress, reasons });
    alternatives.push({ chainId: row.chainId, chainName: row.chainName, contractAddress: row.contractAddress,
      liquidityUsd: row.liquidityUsd != null && Number.isFinite(row.liquidityUsd) ? row.liquidityUsd : null,
      volume24hUsd: row.volume24hUsd != null && Number.isFinite(row.volume24hUsd) ? row.volume24hUsd : null,
      rangoQuote: row.rangoQuote ?? null, eligible: reasons.length === 0, reasons });
  };
  for (const row of rejected) recordOption(row, chainRowReasons(tokenReasons, row, false));
  const byChain = contractsOnChain(contractRows.filter(row => !row.identityError));
  const liquidCandidates: Array<{ row: BundleContract; liquidityUsd: number }> = [];

  for (const group of byChain.values()) {
    const chainAmbiguous = group.length > 1;
    if (chainAmbiguous) {
      for (const row of group) {
        recordOption(row, chainRowReasons(tokenReasons, row, true));
      }
      continue;
    }
    const row = group[0]!;
    const placeReasons = chainRowReasons(tokenReasons, row, false);
    recordOption(row, placeReasons);
    if (placeReasons.length) continue;
    const liquidity = row.liquidityUsd;
    if (liquidity != null && Number.isFinite(liquidity)) {
      liquidCandidates.push({ row, liquidityUsd: liquidity });
    }
  }

  if (tokenReasons.length) {
    if (!rows.length) rows.push({ chainId: "", network: "", reasons: tokenReasons });
    return { canonical: symbol, ready: false, rows, alternatives };
  }

  if (liquidCandidates.length === 0) {
    return { canonical: symbol, ready: false, rows, alternatives };
  }

  liquidCandidates.sort((a, b) => {
    const impact = compare(worstImpact(a.row.rangoQuote)!, worstImpact(b.row.rangoQuote)!);
    if (impact) return impact;
    if (a.liquidityUsd !== b.liquidityUsd) return b.liquidityUsd - a.liquidityUsd;
    const aFees = totalQuoteFees(a.row.rangoQuote), bFees = totalQuoteFees(b.row.rangoQuote);
    if (aFees !== null && bFees !== null && aFees !== bFees) return aFees - bFees;
    const volume = (b.row.volume24hUsd ?? 0) - (a.row.volume24hUsd ?? 0);
    return volume || a.row.chainId.localeCompare(b.row.chainId) || a.row.contractAddress.localeCompare(b.row.contractAddress);
  });
  const winner = liquidCandidates[0]!, pickedRow = winner.row;
  return {
    canonical: symbol,
    ready: true,
    rows,
    alternatives,
    picked: {
      chainId: pickedRow.chainId,
      chainName: pickedRow.chainName,
      contractAddress: pickedRow.contractAddress.trim(),
      decimals: pickedRow.decimals!,
      liquidityUsd: winner.liquidityUsd,
      volume24hUsd: pickedRow.volume24hUsd ?? null,
      worstImpactPct: decimalText(worstImpact(pickedRow.rangoQuote)!),
      rangoQuote: pickedRow.rangoQuote!,
    },
  };
}

export function readyTokens(readiness: BatchReadiness): Set<string> {
  return new Set(readiness.tokens.filter((row) => row.ready).map((row) => row.canonical));
}

/** Trim each ready token to the picked export network only. */
export function inputsForExport(inputs: BundleTokenInput[], readiness: BatchReadiness): BundleTokenInput[] {
  const pickedBySymbol = new Map(
    readiness.tokens.filter((row) => row.ready && row.picked).map((row) => [row.canonical, row.picked!]),
  );
  return inputs
    .filter((token) => pickedBySymbol.has(token.canonical))
    .map((token) => {
      const picked = pickedBySymbol.get(token.canonical)!;
      const contract = token.contracts.find(row => row.chainId === picked.chainId && row.contractAddress.trim() === picked.contractAddress)!;
      return {
        ...token,
        contracts: [
          {
            ...contract,
            contractAddress: picked.contractAddress,
            ambiguous: false,
            decimals: picked.decimals,
            liquidityUsd: picked.liquidityUsd,
          },
        ],
      };
    });
}
