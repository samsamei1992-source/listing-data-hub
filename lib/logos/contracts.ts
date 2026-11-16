export type LogoContract = {
  chain: string;
  contractAddress: string;
  ambiguous: boolean;
  binanceAlpha?: boolean;
  ucid?: number | null;
};

export type ContractChoice = {
  ambiguous: boolean;
  contracts: { chain: string; address: string }[];
};

const CHAIN_ORDER = [
  "Ethereum",
  "BSC",
  "Base",
  "Arbitrum",
  "Polygon",
  "Optimism",
  "Avalanche",
  "Solana",
  "Tron",
  "TON",
  "Sui",
  "Bitcoin",
];

/**
 * Pick contracts that agree. Two addresses on one chain, or a row already
 * flagged ambiguous with nothing left to trust, means we do not guess.
 */
export function chooseContracts(rows: LogoContract[]): ContractChoice {
  const flagged = rows.some((row) => row.ambiguous);
  const usable = rows.filter((row) => row.contractAddress && !row.ambiguous);
  const byChain = new Map<string, Set<string>>();
  for (const row of usable) {
    const set = byChain.get(row.chain) ?? new Set<string>();
    set.add(assetAddressKey(row.contractAddress));
    byChain.set(row.chain, set);
  }
  for (const addresses of byChain.values()) {
    if (addresses.size > 1) return { ambiguous: true, contracts: [] };
  }
  if (usable.length === 0 && flagged) return { ambiguous: true, contracts: [] };

  const seen = new Set<string>();
  const contracts: { chain: string; address: string }[] = [];
  const ordered = [...usable].sort((a, b) => {
    const ai = CHAIN_ORDER.indexOf(a.chain);
    const bi = CHAIN_ORDER.indexOf(b.chain);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  for (const row of ordered) {
    const key = `${row.chain}|${assetAddressKey(row.contractAddress)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    contracts.push({ chain: row.chain, address: row.contractAddress });
  }
  return { ambiguous: false, contracts };
}
import { assetAddressKey } from "../alpha/reviewed-assets";
