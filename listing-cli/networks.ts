/** Canonical network identities. Never infer a network from an address prefix. */
const ALIASES: Record<string, string> = {
  eth: "ethereum",
  ethereum: "ethereum",
  erc20: "ethereum",
  bsc: "bsc",
  bep20: "bsc",
  "bnb smart chain": "bsc",
  "binance smart chain": "bsc",
  base: "base",
  arb: "arbitrum",
  arbitrum: "arbitrum",
  "arbitrum one": "arbitrum",
  op: "optimism",
  optimism: "optimism",
  matic: "polygon",
  polygon: "polygon",
  avax: "avalanche",
  avalanche: "avalanche",
  "avalanche c-chain": "avalanche",
  linea: "linea",
  sonic: "sonic",
  hyperevm: "hyperevm",
  sol: "solana",
  solana: "solana",
  trx: "tron",
  tron: "tron",
  trc20: "tron",
};

export function canonicalNetwork(value: string): string {
  const key = value.trim().toLowerCase();
  return ALIASES[key] ?? key;
}

export const EVM_NETWORKS = new Set([
  "ethereum",
  "bsc",
  "base",
  "arbitrum",
  "optimism",
  "polygon",
  "avalanche",
  "linea",
  "sonic",
  "hyperevm",
]);

export function supportedNetwork(value: string): boolean {
  const net = canonicalNetwork(value);
  return EVM_NETWORKS.has(net) || net === "solana" || net === "tron";
}
