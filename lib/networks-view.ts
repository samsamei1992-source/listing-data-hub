import type { TokenNetwork } from "./types";

/**
 * Exchange rows stay clean when every exchange agrees on one contract.
 * Extra CoinGecko tickers stay flagged. A CoinGecko row that matches the
 * agreed contract is confirmation, not a collision.
 */
export function presentNetworks(rows: TokenNetwork[]): TokenNetwork[] {
  const exchangeAddresses = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.source === "coingecko" || !row.contractAddress) continue;
    const set = exchangeAddresses.get(row.chain) ?? new Set<string>();
    set.add(row.contractAddress.toLowerCase());
    exchangeAddresses.set(row.chain, set);
  }

  return rows.map((row) => {
    const exchanges = exchangeAddresses.get(row.chain);
    const exchangeConflict = (exchanges?.size ?? 0) > 1;
    if (row.source !== "coingecko") {
      if (!row.contractAddress) return { ...row, ambiguous: false };
      return { ...row, ambiguous: exchangeConflict };
    }
    if (exchangeConflict) return { ...row, ambiguous: true };
    const matched = !!row.contractAddress && (exchanges?.has(row.contractAddress.toLowerCase()) ?? false);
    if (matched) return { ...row, ambiguous: false };
    return row;
  });
}
