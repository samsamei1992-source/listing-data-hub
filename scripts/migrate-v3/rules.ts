import { chainProfile } from "../../lib/alpha/chains";
import { ANNOUNCEMENT_SOURCES } from "../../lib/announcements/sources";
import { COLUMNS, EXCHANGES, type Column } from "../../lib/columns";
import { marketUrl } from "../../lib/links";
import { ADDED_CHAINS, EXTRA_DISPLAYS } from "./chain-seed";

/** Prefix factors from lib/collector/aliases.ts. Explicit aliases that are not one prefix are not guessed. */
const PREFIXES: Array<{ re: RegExp; factor: number }> = [
  { re: /^1000000([A-Z][A-Z0-9]{1,})$/, factor: 1_000_000 },
  { re: /^1000([A-Z][A-Z0-9]{1,})$/, factor: 1000 },
  { re: /^1M_([A-Z][A-Z0-9]{1,})$/, factor: 1_000_000 },
  { re: /^1K_([A-Z][A-Z0-9]{1,})$/, factor: 1000 },
  { re: /^1B_([A-Z][A-Z0-9]{1,})$/, factor: 1_000_000_000 },
  { re: /^100K_([A-Z][A-Z0-9]{1,})$/, factor: 100_000 },
  { re: /^1M([A-Z][A-Z0-9]{2,})$/, factor: 1_000_000 },
  { re: /^1B([A-Z][A-Z0-9]{2,})$/, factor: 1_000_000_000 },
];

/** LBank writes BTT's 1000-contract as 1000BTTC. The prefix rule would leave the C on. */
const EXPLICIT_MULTIPLIER: Array<{ base: string; canonical: string; factor: number }> = [
  { base: "1000BTTC", canonical: "BTT", factor: 1000 },
];

export function multiplierFor(base: string, canonical: string): number | null {
  if (base === canonical) return 1;
  const explicit = EXPLICIT_MULTIPLIER.find((row) => row.base === base && row.canonical === canonical);
  if (explicit) return explicit.factor;
  for (const { re, factor } of PREFIXES) {
    const match = re.exec(base);
    if (match?.[1] === canonical) return factor;
  }
  return null;
}

/** Gate placeholder such as invalid-EWJ-8700335-380, including a CJK symbol or a short invalid-BIT. Not an address and not provenance. */
const PLACEHOLDER_ADDRESS = /^invalid-/i;
const PLACEHOLDER_NUMBERED = /^invalid-.+-\d+-\d+$/i;

export function placeholderAddress(address: string): boolean {
  return PLACEHOLDER_ADDRESS.test(address.trim());
}

export function placeholderPattern(address: string): string {
  return PLACEHOLDER_NUMBERED.test(address.trim()) ? "invalid-<symbol>-<digits>-<digits>" : "invalid-<symbol>";
}

export function prefixBase(ticker: string): string | null {
  const upper = ticker.trim().toUpperCase();
  for (const { re } of PREFIXES) {
    const match = re.exec(upper);
    if (match?.[1]) return match[1];
  }
  return null;
}

export type ChainSeed = {
  id: string;
  name: string;
  isEvm: boolean;
  displays: string[];
  explorer: string | null;
};

/** Display text → chain id, copied from the approved README table. CHAIN_ALIASES is not used. */
export const CHAINS: ChainSeed[] = [
  { id: "ethereum", name: "Ethereum", isEvm: true, displays: ["Ethereum"], explorer: "https://etherscan.io/token/{address}" },
  { id: "bsc", name: "BSC", isEvm: true, displays: ["BSC"], explorer: "https://bscscan.com/token/{address}" },
  { id: "base", name: "Base", isEvm: true, displays: ["Base"], explorer: "https://basescan.org/token/{address}" },
  { id: "arbitrum", name: "Arbitrum", isEvm: true, displays: ["Arbitrum"], explorer: "https://arbiscan.io/token/{address}" },
  { id: "optimism", name: "Optimism", isEvm: true, displays: ["Optimism"], explorer: "https://optimistic.etherscan.io/token/{address}" },
  { id: "polygon", name: "Polygon", isEvm: true, displays: ["Polygon"], explorer: "https://polygonscan.com/token/{address}" },
  { id: "avalanche", name: "Avalanche", isEvm: true, displays: ["Avalanche"], explorer: "https://snowscan.xyz/token/{address}" },
  { id: "sonic", name: "Sonic", isEvm: true, displays: ["Sonic"], explorer: "https://sonicscan.org/token/{address}" },
  { id: "scroll", name: "Scroll", isEvm: true, displays: ["Scroll"], explorer: "https://scrollscan.com/token/{address}" },
  { id: "zksync", name: "zkSync", isEvm: true, displays: ["zkSync"], explorer: "https://era.zksync.network/token/{address}" },
  { id: "linea", name: "linea", isEvm: true, displays: ["linea"], explorer: "https://lineascan.build/token/{address}" },
  { id: "hyperevm", name: "hyperevm", isEvm: true, displays: ["hyperevm"], explorer: "https://hyperevmscan.io/token/{address}" },
  { id: "fantom", name: "fantom", isEvm: true, displays: ["fantom"], explorer: "https://ftmscan.com/token/{address}" },
  { id: "blast", name: "blast", isEvm: true, displays: ["blast"], explorer: "https://blastscan.io/token/{address}" },
  { id: "mantle", name: "mantle", isEvm: true, displays: ["mantle"], explorer: "https://mantlescan.xyz/token/{address}" },
  { id: "gnosis", name: "gnosis", isEvm: true, displays: ["gnosis", "xdai"], explorer: "https://gnosisscan.io/token/{address}" },
  { id: "solana", name: "Solana", isEvm: false, displays: ["Solana"], explorer: "https://solscan.io/token/{address}" },
  { id: "tron", name: "Tron", isEvm: false, displays: ["Tron"], explorer: "https://tronscan.org/#/token20/{address}" },
  { id: "ton", name: "TON", isEvm: false, displays: ["TON"], explorer: "https://tonviewer.com/{address}" },
  { id: "bitcoin", name: "Bitcoin", isEvm: false, displays: ["Bitcoin"], explorer: null },
  { id: "sui", name: "Sui", isEvm: false, displays: ["Sui"], explorer: "https://suiscan.xyz/mainnet/coin/{address}" },
  { id: "starknet", name: "Starknet", isEvm: false, displays: ["Starknet"], explorer: null },
  { id: "aptos", name: "Aptos", isEvm: false, displays: ["Aptos"], explorer: "https://explorer.aptoslabs.com/coin/{address}?network=mainnet" },
  ...ADDED_CHAINS,
];

for (const chain of CHAINS) {
  const extra = EXTRA_DISPLAYS[chain.id];
  if (extra) chain.displays.push(...extra);
}

const CHAIN_BY_DISPLAY = new Map<string, ChainSeed>();
for (const chain of CHAINS) {
  for (const display of chain.displays) {
    if (CHAIN_BY_DISPLAY.has(display)) throw new Error(`duplicate chain display ${display}`);
    CHAIN_BY_DISPLAY.set(display, chain);
  }
}

export function chainByDisplay(text: string): ChainSeed | null {
  return CHAIN_BY_DISPLAY.get(text) ?? null;
}

/** Trust Wallet and CoinGecko maps, copied from lib/logos/sources.ts. Not exported there. */
const TW_CHAIN: Record<string, string> = {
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
};

const CG_PLATFORM: Record<string, string> = {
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
};

export type SourceRef = { chainId: string; source: string; externalId: string };

export function chainSourceRefs(): { rows: SourceRef[]; ambiguous: ReviewSeed[] } {
  const grouped = new Map<string, Map<string, Set<string>>>();
  const add = (display: string, source: string, externalId: string) => {
    const chain = CHAIN_BY_DISPLAY.get(display);
    if (!chain || !externalId) return;
    const key = `${chain.id}\0${source}`;
    const bySource = grouped.get(key) ?? new Map<string, Set<string>>();
    const ids = bySource.get(source) ?? new Set<string>();
    ids.add(externalId);
    bySource.set(source, ids);
    grouped.set(key, bySource);
  };

  for (const [display, externalId] of Object.entries(CG_PLATFORM)) add(display, "coingecko", externalId);
  for (const [display, externalId] of Object.entries(TW_CHAIN)) add(display, "trustwallet", externalId);
  for (const chain of CHAINS) {
    for (const display of chain.displays) {
      const profile = chainProfile(display);
      if (!profile) continue;
      if (profile.dex) add(display, "dexscreener", profile.dex);
      if (profile.kyber) add(display, "kyberswap", profile.kyber);
      if (profile.rango) add(display, "rango", profile.rango);
    }
  }

  const rows: SourceRef[] = [];
  const ambiguous: ReviewSeed[] = [];
  for (const [key, bySource] of grouped) {
    const chainId = key.split("\0")[0] ?? "";
    for (const [source, ids] of bySource) {
      if (ids.size === 1) {
        rows.push({ chainId, source, externalId: [...ids][0] ?? "" });
      } else {
        ambiguous.push({
          kind: "chain_source_ref_ambiguous",
          subjectTable: "chain_source_ref",
          payload: { chainId, source, externalIds: [...ids] },
          detail: "provider map names more than one external id",
        });
      }
    }
  }
  return { rows, ambiguous };
}

export type ReviewSeed = {
  kind: string;
  subjectTable?: string | null;
  payload: unknown;
  detail?: string | null;
};

export function urlPattern(exchange: string, market: string): string | null {
  if (exchange === "Binance" && market === "alpha") {
    return "https://www.binance.com/en/alpha/{chain}/{contract}";
  }
  const url = marketUrl(exchange, market, { base: "BASE", quote: "QUOTE" });
  if (!url) return null;
  return url
    .replaceAll("BASE", "{BASE}")
    .replaceAll("QUOTE", "{QUOTE}")
    .replaceAll("base", "{base}")
    .replaceAll("quote", "{quote}");
}

export function localName(exchange: string, market: string): string | null {
  if (market === "margin") return "تعهدی";
  if (exchange === "Tabdeal" && market === "futures") return "اهرم حرفه‌ای";
  if (exchange === "Tabdeal" && market === "alpha") return "Tdex";
  return null;
}

export function tierOf(tier: Column["tier"]): "tier1" | "tier2" | "local" {
  if (tier === 1) return "tier1";
  if (tier === 2) return "tier2";
  return "local";
}

export function exchangeRows(): Array<{ code: string; name: string; tier: "tier1" | "tier2" | "local" }> {
  const seen = new Map<string, Column["tier"]>();
  for (const column of COLUMNS) {
    if (!seen.has(column.exchange)) seen.set(column.exchange, column.tier);
  }
  return [...seen].map(([name, tier]) => ({ code: name.toLowerCase(), name, tier: tierOf(tier) }));
}

export function marketRows(): Array<{ exchange: string; type: string; localName: string | null; urlPattern: string | null }> {
  return COLUMNS.map((column) => ({
    exchange: column.exchange,
    type: column.market,
    localName: localName(column.exchange, column.market),
    urlPattern: urlPattern(column.exchange, column.market),
  }));
}

const LABEL_SOURCE: Record<string, string> = {
  "Binance spot": "binance",
  "Binance futures": "binance",
  "Binance alpha": "binance",
  "OKX spot": "okx",
  "OKX futures": "okx",
  "Bybit spot": "bybit",
  "Bybit futures": "bybit",
  "Bybit alpha": "bybit",
  CoinEx: "coinex",
  LBank: "lbank",
  Ourbit: "ourbit",
  Bitunix: "bitunix",
  "Nobitex spot": "nobitex",
  "Nobitex margin": "nobitex",
  "Nobitex convert": "nobitex",
  "Nobitex content": "nobitex-content-api",
  "Wallex spot": "wallex",
  "Wallex margin": "wallex",
  "Wallex convert": "wallex",
  "Bitpin spot": "bitpin",
  "Bitpin margin": "bitpin",
  "Bitpin convert": "bitpin",
  "Tabdeal spot": "tabdeal",
  "Tabdeal futures": "tabdeal",
  "Tabdeal alpha": "tabdeal",
  "Tabdeal margin": "tabdeal",
  "Tabdeal convert": "tabdeal",
  "Binance Alpha contracts": "binance-alpha",
  "Gate currencies": "gate",
  "Bitget coins": "bitget",
  "CoinGecko platforms": "coingecko",
  "Network job": "network-job",
};

for (const source of ANNOUNCEMENT_SOURCES) {
  LABEL_SOURCE[source.name] = source.exchange.toLowerCase();
}

export function labelSource(label: string): string | null {
  return LABEL_SOURCE[label] ?? null;
}

export const KNOWN_CONTRACT_SOURCES = new Set(["binance-alpha", "gate", "bitget", "coingecko"]);

/** Old ticker → current ticker. Used when source counts tie, and to keep a rebrand whose only CoinGecko row is flagged ambiguous (FXS → FRAX). */
export const NEWER_TICKER: Record<string, string> = {
  RNDR: "RENDER",
  FXS: "FRAX",
};

export function assertRules(): void {
  const expect = (actual: unknown, expected: unknown, label: string) => {
    if (actual !== expected) throw new Error(`${label}: ${String(actual)}`);
  };
  expect(multiplierFor("1000PEPE", "PEPE"), 1000, "1000PEPE");
  expect(multiplierFor("1000BTTC", "BTT"), 1000, "1000BTTC");
  expect(multiplierFor("10001000SATS", "SATS"), null, "10001000SATS");
  expect(placeholderAddress("invalid-EWJ-8700335-380"), true, "placeholder");
  expect(placeholderAddress("invalid-BIT"), true, "placeholder short");
  expect(placeholderAddress("invalid-币安人生-870823-380"), true, "placeholder cjk");
  expect(placeholderPattern("invalid-EWJ-8700335-380"), "invalid-<symbol>-<digits>-<digits>", "placeholder pattern");
  expect(placeholderPattern("invalid-BIT"), "invalid-<symbol>", "placeholder short pattern");
  expect(multiplierFor("1MBABYDOGE", "BABYDOGE"), 1_000_000, "1MBABYDOGE");
  expect(multiplierFor("1B_BABYDOGE", "BABYDOGE"), 1_000_000_000, "1B");
  expect(multiplierFor("100K_FLOKI", "FLOKI"), 100_000, "100K");
  expect(multiplierFor("PEPE", "PEPE"), 1, "PEPE");
  expect(prefixBase("1k_bonk"), "BONK", "cdn 1k");
  expect(urlPattern("Binance", "spot"), "https://www.binance.com/en/trade/{BASE}_{QUOTE}", "binance spot");
  expect(urlPattern("OKX", "spot"), "https://www.okx.com/trade-spot/{base}-{quote}", "okx spot");
  expect(urlPattern("Binance", "alpha"), "https://www.binance.com/en/alpha/{chain}/{contract}", "binance alpha");
  expect(urlPattern("Nobitex", "margin"), "https://nobitex.ir/margin", "nobitex margin");
  expect(urlPattern("Tabdeal", "alpha"), "https://tabdeal.org/tdex", "tabdeal alpha");
  expect(urlPattern("Wallex", "convert"), null, "wallex convert");
  expect(EXCHANGES.length, exchangeRows().length, "exchange count");
  expect(COLUMNS.length, marketRows().length, "market count");
  expect(chainByDisplay("Robinhood")?.id, "robinhood", "Robinhood");
  expect(chainByDisplay("ROBINHOOD")?.id, "robinhood", "ROBINHOOD");
  expect(chainByDisplay("robinhood")?.id, "robinhood", "robinhood");
  expect(chainByDisplay("BTRBTC")?.id, "bitlayer", "BTRBTC");
  expect(chainByDisplay("sophon")?.id, "sophon", "sophon");
  expect(chainByDisplay("chain:4663"), null, "numeric chain id");
  expect(chainByDisplay("MNT")?.id, "mantle", "MNT");
  expect(chainByDisplay("bouncebit")?.id, "bouncebit", "bouncebit");
  expect(NEWER_TICKER.FXS, "FRAX", "FRAX rebrand");
  expect(NEWER_TICKER.RNDR, "RENDER", "RENDER rebrand");
  const ids = new Set<string>();
  for (const chain of CHAINS) {
    if (!/^[a-z0-9_]+$/.test(chain.id)) throw new Error(`chain id ${chain.id}`);
    if (ids.has(chain.id)) throw new Error(`duplicate chain id ${chain.id}`);
    ids.add(chain.id);
  }
}
