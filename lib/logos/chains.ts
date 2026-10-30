/** Trust Wallet `blockchains/<folder>` names. Lookup is case-insensitive. */
export const TW_CHAIN: Record<string, string> = {
  Ethereum: "ethereum",
  BSC: "smartchain",
  Base: "base",
  Arbitrum: "arbitrum",
  Optimism: "optimism",
  Polygon: "polygon",
  Avalanche: "avalanchec",
  Solana: "solana",
  Tron: "tron",
  TON: "ton",
  Sui: "sui",
  Bitcoin: "bitcoin",
  Scroll: "scroll",
  zkSync: "zksync",
  Starknet: "starknet",
  Aptos: "aptos",
  Sonic: "sonic",
  mantle: "mantle",
  hyperevm: "hyperevm",
  Robinhood: "robinhood",
  linea: "linea",
  blast: "blast",
  fantom: "fantom",
  gnosis: "xdai",
};

/** CoinGecko platform ids. */
export const CG_PLATFORM: Record<string, string> = {
  Ethereum: "ethereum",
  BSC: "binance-smart-chain",
  Base: "base",
  Arbitrum: "arbitrum-one",
  Optimism: "optimistic-ethereum",
  Polygon: "polygon-pos",
  Avalanche: "avalanche",
  Solana: "solana",
  Tron: "tron",
  TON: "the-open-network",
  Sui: "sui",
  Sonic: "sonic",
  mantle: "mantle",
  hyperevm: "hyperevm",
  Robinhood: "robinhood",
  linea: "linea",
  blast: "blast",
  fantom: "fantom",
  gnosis: "xdai",
  Scroll: "scroll",
  zkSync: "zksync",
  Aptos: "aptos",
  Starknet: "starknet",
};

/** DexScreener and GeckoTerminal network slugs. */
export const DEX_CHAIN: Record<string, string> = {
  Ethereum: "ethereum",
  BSC: "bsc",
  Base: "base",
  Arbitrum: "arbitrum",
  Optimism: "optimism",
  Polygon: "polygon",
  Avalanche: "avalanche",
  Solana: "solana",
  Tron: "tron",
  TON: "ton",
  Sui: "sui",
  Sonic: "sonic",
  mantle: "mantle",
  hyperevm: "hyperevm",
  Robinhood: "robinhood",
};

export function chainSlug(table: Record<string, string>, name: string): string | null {
  if (table[name]) return table[name];
  const hit = Object.entries(table).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return hit?.[1] ?? null;
}
