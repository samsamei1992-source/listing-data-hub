import { nativeQuoteForChain } from "./native-quote";
import type { BundleContract, BundleTokenInput } from "./bundle";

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
  liquidityTie: "liquidity tie",
  rangoRouteRequired: "Rango route not confirmed on this network",
} as const;

export type RowReason = { chainId: string; network: string; contractAddress?: string; reasons: string[] };

export type PickedNetwork = {
  chainId: string;
  chainName: string;
  contractAddress: string;
  decimals: number;
  liquidityUsd: number;
};

export type TokenReadiness = {
  canonical: string;
  ready: boolean;
  rows: RowReason[];
  picked?: PickedNetwork;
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
  return placeReasons;
}

function isStructuralCandidate(tokenReasons: string[], row: BundleContract, chainAmbiguous: boolean): boolean {
  return chainRowReasons(tokenReasons, row, chainAmbiguous).length === tokenReasons.length;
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
  const contractRows = token.contracts.filter((row) => !isNativeRow(row));

  if (!contractRows.length) {
    rows.push({ chainId: "", network: "", reasons: [...tokenReasons, REASON.missingContracts] });
    return { canonical: symbol, ready: false, rows };
  }

  // A rejected same-ticker contract is evidence to display, not an eligible competitor.
  const rejected = contractRows.filter(row => row.identityError);
  for (const row of rejected) rows.push({ chainId: row.chainId, network: row.chainId, contractAddress: row.contractAddress, reasons: chainRowReasons(tokenReasons, row, false) });
  const byChain = contractsOnChain(contractRows.filter(row => !row.identityError));
  const liquidCandidates: Array<{ row: BundleContract; liquidityUsd: number }> = [];
  let structuralCount = 0;

  for (const [chainId, group] of byChain) {
    const chainAmbiguous = group.length > 1;
    if (chainAmbiguous) {
      for (const row of group) {
        rows.push({ chainId, network: row.chainId, contractAddress: row.contractAddress, reasons: chainRowReasons(tokenReasons, row, true) });
      }
      continue;
    }
    const row = group[0]!;
    const placeReasons = chainRowReasons(tokenReasons, row, false);
    if (!isStructuralCandidate(tokenReasons, row, false)) {
      rows.push({ chainId, network: row.chainId, contractAddress: row.contractAddress, reasons: placeReasons });
      continue;
    }
    structuralCount += 1;
    const liquidity = row.liquidityUsd;
    if (liquidity != null && Number.isFinite(liquidity)) {
      liquidCandidates.push({ row, liquidityUsd: liquidity });
    }
  }

  if (tokenReasons.length) {
    if (!rows.length) rows.push({ chainId: "", network: "", reasons: tokenReasons });
    return { canonical: symbol, ready: false, rows };
  }

  if (liquidCandidates.length === 0) {
    if (structuralCount > 0) {
      rows.push({ chainId: "", network: "", reasons: [REASON.noLiquidityData] });
      return { canonical: symbol, ready: false, rows };
    }
    return { canonical: symbol, ready: false, rows };
  }

  const topLiquidity = Math.max(...liquidCandidates.map((row) => row.liquidityUsd));
  const winners = liquidCandidates.filter((row) => row.liquidityUsd === topLiquidity);
  if (winners.length > 1) {
    rows.push({ chainId: "", network: "", reasons: [REASON.liquidityTie] });
    return { canonical: symbol, ready: false, rows };
  }

  const pickedRow = winners[0]!.row;
  return {
    canonical: symbol,
    ready: true,
    rows: [],
    picked: {
      chainId: pickedRow.chainId,
      chainName: pickedRow.chainName,
      contractAddress: pickedRow.contractAddress.trim(),
      decimals: pickedRow.decimals!,
      liquidityUsd: winners[0]!.liquidityUsd,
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
      return {
        ...token,
        contracts: [
          {
            chainId: picked.chainId,
            chainName: picked.chainName,
            kind: "token" as const,
            contractAddress: picked.contractAddress,
            ambiguous: false,
            decimals: picked.decimals,
            liquidityUsd: picked.liquidityUsd,
            rangoRoute: token.contracts.find((row) => row.chainId === picked.chainId && row.contractAddress.trim() === picked.contractAddress)?.rangoRoute,
            identityError: token.contracts.find((row) => row.chainId === picked.chainId && row.contractAddress.trim() === picked.contractAddress)?.identityError,
          },
        ],
      };
    });
}
