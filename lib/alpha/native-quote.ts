/** Native quote currency symbol per desk chain id (tokens.csv `quote` column). */
export const NATIVE_QUOTE_BY_CHAIN: Record<string, string> = {
  ethereum: "ETH",
  base: "ETH",
  arbitrum: "ETH",
  optimism: "ETH",
  bsc: "BNB",
  solana: "SOL",
  tron: "TRX",
  polygon: "POL",
  avalanche: "AVAX",
  linea: "ETH",
  sonic: "S",
  hyperevm: "HYPE",
};

export function nativeQuoteForChain(chainId: string): string | null {
  return NATIVE_QUOTE_BY_CHAIN[chainId] ?? null;
}
