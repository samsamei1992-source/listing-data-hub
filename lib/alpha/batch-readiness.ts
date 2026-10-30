import { nativeQuoteForChain } from "./native-quote";
import type { BundleContract, BundleTokenInput } from "./bundle";

export const REASON = {
  missingContract: "missing contract address",
  decimalsUnverified: "decimals not verified",
  missingUcid: "missing ucid",
  ambiguousChain: "more than one contract on the same chain",
  missingLogo: "missing logo",
  missingPersian: "missing Persian name",
  missingPersianSymbol: "missing Persian symbol",
  noNativeQuote: "no native quote for the chain",
  invalidSymbol: "symbol must match ^[a-z0-9_]+$ after lowercasing",
  missingContracts: "no contract rows",
  badLogoPng: "logo PNG invalid or wrong size",
} as const;

export type RowReason = { chainId: string; network: string; reasons: string[] };

export type TokenReadiness = {
  canonical: string;
  ready: boolean;
  rows: RowReason[];
};

export type BatchReadiness = {
  readyCount: number;
  notReadyCount: number;
  tokens: TokenReadiness[];
  notReady: Array<{ canonical: string; rows: RowReason[] }>;
};

const SYMBOL_RE = /^[a-z0-9_]+$/;

function contractsOnChain(contracts: BundleContract[]): Map<string, BundleContract[]> {
  const byChain = new Map<string, BundleContract[]>();
  for (const row of contracts) {
    const list = byChain.get(row.chainId) ?? [];
    list.push(row);
    byChain.set(row.chainId, list);
  }
  return byChain;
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
  const stem = symbol.toLowerCase();
  const rows: RowReason[] = [];
  const tokenReasons: string[] = [];

  if (!SYMBOL_RE.test(stem)) tokenReasons.push(REASON.invalidSymbol);
  if (!token.faName.trim()) tokenReasons.push(REASON.missingPersian);
  if (!token.faSymbol.trim()) tokenReasons.push(REASON.missingPersianSymbol);
  if (token.ucid === null || !Number.isInteger(token.ucid) || token.ucid <= 0) tokenReasons.push(REASON.missingUcid);
  if (!token.png) tokenReasons.push(REASON.missingLogo);

  if (!token.contracts.length) {
    rows.push({ chainId: "", network: "", reasons: [...tokenReasons, REASON.missingContracts] });
    return { canonical: symbol, ready: false, rows };
  }

  const byChain = contractsOnChain(token.contracts);
  for (const [chainId, group] of byChain) {
    if (group.length > 1) {
      for (const row of group) {
        rows.push({
          chainId,
          network: row.chainId,
          reasons: [...tokenReasons, REASON.ambiguousChain],
        });
      }
      continue;
    }
    const row = group[0]!;
    const network = row.chainId;
    const placeReasons = [...tokenReasons];
    const contract = row.kind === "native" ? "" : row.contractAddress.trim();
    if (!contract) placeReasons.push(REASON.missingContract);
    if (row.decimals === null || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 36) {
      placeReasons.push(REASON.decimalsUnverified);
    }
    if (row.ambiguous) placeReasons.push(REASON.ambiguousChain);
    if (!nativeQuoteForChain(row.chainId)) placeReasons.push(REASON.noNativeQuote);
    rows.push({ chainId, network, reasons: placeReasons });
  }

  const ready = rows.every((row) => row.reasons.length === 0);
  return { canonical: symbol, ready, rows };
}

export function readyTokens(readiness: BatchReadiness): Set<string> {
  return new Set(readiness.tokens.filter((row) => row.ready).map((row) => row.canonical));
}
