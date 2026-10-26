const CHAIN_ALIASES: Record<string, string> = {
  "1": "Ethereum",
  eth: "Ethereum",
  ethereum: "Ethereum",
  erc20: "Ethereum",
  "56": "BSC",
  bsc: "BSC",
  bep20: "BSC",
  bnb: "BSC",
  "bnbsmartchain": "BSC",
  "binance-smart-chain": "BSC",
  "8453": "Base",
  base: "Base",
  baseevm: "Base",
  "42161": "Arbitrum",
  arbitrum: "Arbitrum",
  arbitrumone: "Arbitrum",
  arbevm: "Arbitrum",
  arb: "Arbitrum",
  "arbitrum-one": "Arbitrum",
  ct_501: "Solana",
  sol: "Solana",
  solana: "Solana",
  ct_195: "Tron",
  trx: "Tron",
  trc20: "Tron",
  tron: "Tron",
  "137": "Polygon",
  matic: "Polygon",
  polygon: "Polygon",
  "polygon-pos": "Polygon",
  "10": "Optimism",
  optimism: "Optimism",
  op: "Optimism",
  "optimistic-ethereum": "Optimism",
  "43114": "Avalanche",
  avax: "Avalanche",
  "avaxc-chain": "Avalanche",
  avaxc: "Avalanche",
  avalanche: "Avalanche",
  ton: "TON",
  "the-open-network": "TON",
  btc: "Bitcoin",
  bitcoin: "Bitcoin",
  sui: "Sui",
  ct_784: "Sui",
  "146": "Sonic",
  sonic: "Sonic",
  scroll: "Scroll",
  zksyncera: "zkSync",
  zksync: "zkSync",
  starknet: "Starknet",
  aptos: "Aptos",
};

/** Map an exchange chain id or label onto one display name. */
export function normalizeChain(raw: string): string {
  const compact = raw.trim().toLowerCase().replace(/[\s_]+/g, "");
  if (!compact) return "";
  const aliased = CHAIN_ALIASES[compact] ?? CHAIN_ALIASES[raw.trim().toLowerCase()];
  if (aliased) return aliased;
  if (/^ct_\d+$/i.test(raw.trim()) || /^\d+$/.test(raw.trim())) return `chain:${raw.trim()}`;
  return raw.trim();
}

/** Lowercase EVM addresses so the same contract from two sources collides. */
export function normalizeContract(address: string): string {
  const trimmed = address.trim();
  if (!trimmed || trimmed === "0" || trimmed.toLowerCase() === "null") return "";
  const typeSplit = trimmed.indexOf("::");
  if ((trimmed.startsWith("0x") || trimmed.startsWith("0X")) && typeSplit > 2) {
    return `0x${trimmed.slice(2, typeSplit).toLowerCase()}${trimmed.slice(typeSplit)}`;
  }
  if (trimmed.startsWith("0x") || trimmed.startsWith("0X")) return `0x${trimmed.slice(2).toLowerCase()}`;
  return trimmed;
}

const NATIVE: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  BNB: "BSC",
  SOL: "Solana",
  TRX: "Tron",
  TON: "TON",
  AVAX: "Avalanche",
  POL: "Polygon",
  MATIC: "Polygon",
};

export function isNativeAsset(canonical: string, chain: string): boolean {
  return NATIVE[canonical] === chain;
}
