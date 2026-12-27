export type ChainProfile = {
  dex?: string;
  kyber?: string;
  rango?: string;
  usdt?: string;
  explorer?: (address: string) => string;
};

function scan(host: string): (address: string) => string {
  return (address) => (address ? `https://${host}/token/${address}` : "");
}

const PROFILES: Record<string, ChainProfile> = {
  Ethereum: {
    dex: "ethereum",
    kyber: "ethereum",
    rango: "ETH",
    usdt: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    explorer: scan("etherscan.io"),
  },
  BSC: {
    dex: "bsc",
    kyber: "bsc",
    rango: "BSC",
    usdt: "0x55d398326f99059ff775485246999027b3197955",
    explorer: scan("bscscan.com"),
  },
  Base: {
    dex: "base",
    kyber: "base",
    rango: "BASE",
    usdt: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    explorer: scan("basescan.org"),
  },
  Arbitrum: {
    dex: "arbitrum",
    kyber: "arbitrum",
    rango: "ARBITRUM",
    usdt: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9",
    explorer: scan("arbiscan.io"),
  },
  Polygon: {
    dex: "polygon",
    kyber: "polygon",
    rango: "POLYGON",
    usdt: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f",
    explorer: scan("polygonscan.com"),
  },
  Optimism: {
    dex: "optimism",
    kyber: "optimism",
    rango: "OPTIMISM",
    usdt: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58",
    explorer: scan("optimistic.etherscan.io"),
  },
  Avalanche: {
    dex: "avalanche",
    kyber: "avalanche",
    rango: "AVAX_CCHAIN",
    usdt: "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7",
    explorer: scan("snowscan.xyz"),
  },
  linea: {
    dex: "linea",
    kyber: "linea",
    rango: "LINEA",
    usdt: "0xa219439258ca9da29e9cc4ce5596924745e12b93",
    explorer: scan("lineascan.build"),
  },
  Sonic: {
    dex: "sonic",
    kyber: "sonic",
    rango: "SONIC",
    explorer: scan("sonicscan.org"),
  },
  hyperevm: {
    dex: "hyperevm",
    kyber: "hyperevm",
    rango: "HYPEREVM",
    explorer: scan("hyperevmscan.io"),
  },
  Solana: {
    dex: "solana",
    rango: "SOLANA",
    explorer: (address) => (address ? `https://solscan.io/token/${address}` : ""),
  },
  Tron: {
    dex: "tron",
    rango: "TRON",
    explorer: (address) => (address ? `https://tronscan.org/#/token20/${address}` : ""),
  },
  TON: {
    dex: "ton",
    rango: "TON",
    explorer: (address) => (address ? `https://tonviewer.com/${encodeURIComponent(address)}` : ""),
  },
  Sui: {
    dex: "sui",
    rango: "SUI",
    explorer: (address) => (address ? `https://suiscan.xyz/mainnet/coin/${encodeURIComponent(address)}` : ""),
  },
  Aptos: {
    dex: "aptos",
    rango: "APTOS",
    explorer: (address) =>
      address ? `https://explorer.aptoslabs.com/coin/${encodeURIComponent(address)}?network=mainnet` : "",
  },
  Scroll: { dex: "scroll", rango: "SCROLL", explorer: scan("scrollscan.com") },
  zkSync: { dex: "zksync", rango: "ZKSYNC", explorer: scan("era.zksync.network") },
  fantom: { dex: "fantom", rango: "FANTOM", explorer: scan("ftmscan.com") },
  blast: { dex: "blast", rango: "BLAST", explorer: scan("blastscan.io") },
  mantle: { dex: "mantle", rango: "MANTLE", explorer: scan("mantlescan.xyz") },
  gnosis: { dex: "gnosis", rango: "GNOSIS", explorer: scan("gnosisscan.io") },
  xdai: { dex: "gnosis", rango: "GNOSIS", explorer: scan("gnosisscan.io") },
};

const BY_NAME = new Map<string, ChainProfile>();
for (const [name, profile] of Object.entries(PROFILES)) {
  BY_NAME.set(name, profile);
  BY_NAME.set(name.toLowerCase(), profile);
}

export function chainProfile(chain: string): ChainProfile | null {
  return BY_NAME.get(chain) ?? BY_NAME.get(chain.toLowerCase()) ?? null;
}

export function isEvmAddress(address: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}

export function rangoApiKey(): string {
  // Public client key used by app.rango.exchange. An override is optional.
  return process.env.RANGO_API_KEY?.trim() || "4a624ab5-16ff-4f96-90b7-ab00ddfc342c";
}
export const RANGO_API_BASE = process.env.RANGO_API_BASE || "https://api-edge.rango.exchange";

export const CHECK_BATCH = 4;
// Leave time for readiness assembly within the route's 60-second limit.
export const CHECK_BUDGET_MS = 30_000;
export const STALE_MS = 3 * 24 * 60 * 60 * 1000;
export const CATALOG_MS = 24 * 60 * 60 * 1000;
