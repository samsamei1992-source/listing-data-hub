import { COLUMNS, cellKey } from "./columns";
import type { Cell, TokenNetwork, TokenRow } from "./types";

/** Issuer words already stripped by the tokenized-stock name fold. */
const STOCK_NAME =
  /\bxstocks?\b|\bbstocks?\b|\btokenized\s+(?:stocks?|etfs?|funds?)\b|\(ondo\)|\bondo\s+tokenized\b/i;

/**
 * Fiat currency codes that show up as their own rows.
 * Stablecoins stay in the book; they are not fiat.
 */
const FIAT = new Set([
  "USD", "EUR", "GBP", "JPY", "CNY", "CHF", "CAD", "AUD", "NZD",
  "TRY", "IRR", "IRT", "RLS", "TMN", "BRL", "KRW", "INR", "IDR",
  "THB", "AED", "MXN", "ARS", "SGD", "PLN", "ZAR", "NGN", "UAH",
  "VND", "HKD", "TWD", "SEK", "NOK", "DKK", "CZK", "HUF", "RUB",
  "RON", "BOB",
]);

export const JUNK_KINDS = ["odd", "fiat", "stock", "leveraged"] as const;
export type JunkKind = (typeof JUNK_KINDS)[number];

export const COVERAGE_GROUPS: { id: "1" | "2" | "3"; label: string; exchanges: string[] }[] = [
  { id: "1", label: "Tier 1", exchanges: ["Binance", "OKX", "Bybit", "Coinbase"] },
  { id: "2", label: "Tier 2", exchanges: ["CoinEx", "LBank", "Ourbit", "Bitunix"] },
  { id: "3", label: "Iranian", exchanges: ["Nobitex", "Wallex", "Tabdeal", "Bitpin"] },
];

const ABBREV: Record<string, string> = {
  Binance: "BN",
  OKX: "OKX",
  Bybit: "BY",
  Coinbase: "CB",
  CoinEx: "CX",
  LBank: "LB",
  Ourbit: "OB",
  Bitunix: "BU",
  Nobitex: "NX",
  Wallex: "WX",
  Tabdeal: "TD",
  Bitpin: "BP",
};

export function exchangeAbbrev(exchange: string): string {
  return ABBREV[exchange] ?? exchange.slice(0, 3).toUpperCase();
}

export type MarketShape = "circle" | "square" | "diamond" | "rounded" | "ring";

export function marketShape(market: string): MarketShape {
  if (market === "spot") return "circle";
  if (market === "futures") return "square";
  if (market === "alpha") return "diamond";
  if (market === "convert") return "ring";
  return "rounded";
}

export function persianName(value: string | null | undefined): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!text || !/[\u0600-\u06FF]/.test(text)) return null;
  return text;
}

/** The stored English name, or null when the row only has the ticker. */
export function displayName(token: string, name: string | null | undefined): string | null {
  const text = (name ?? "").trim();
  if (!text || text.toUpperCase() === token.toUpperCase()) return null;
  return text;
}

export function initials(token: string): string {
  const clean = token.replace(/[^A-Za-z0-9]/g, "");
  const source = clean || token;
  return source.slice(0, 2).toUpperCase() || "·";
}

export function isOddTicker(token: string): boolean {
  return /^[^A-Za-z0-9]/.test(token);
}

export function isFiatTicker(token: string): boolean {
  return FIAT.has(token.toUpperCase());
}

export function isTokenizedStock(name: string | null | undefined): boolean {
  return STOCK_NAME.test(name ?? "");
}

/**
 * Leveraged products use an exchange suffix (BTC3L, ETHUP).
 * A project whose ticker merely ends in UP (JUP, SYRUP) stays.
 */
export function isLeveragedToken(token: string, name: string | null | undefined): boolean {
  const symbol = token.toUpperCase();
  if (/(?:3L|3S|5L|5S)$/.test(symbol)) return true;
  const suffix = /^([A-Z0-9]{2,})(UP|DOWN|BULL|BEAR)$/.exec(symbol);
  if (!suffix) return false;
  const label = `${symbol} ${name ?? ""}`.toLowerCase();
  if (/leveraged|\bup token\b|\bdown token\b|\bbull\b|\bbear\b/.test(label)) return true;
  return (name ?? "").trim().toUpperCase() === symbol;
}

export function junkKinds(row: Pick<TokenRow, "token" | "name">): JunkKind[] {
  const kinds: JunkKind[] = [];
  if (isOddTicker(row.token)) kinds.push("odd");
  if (isFiatTicker(row.token)) kinds.push("fiat");
  if (isTokenizedStock(row.name)) kinds.push("stock");
  if (isLeveragedToken(row.token, row.name)) kinds.push("leveraged");
  return kinds;
}

export function parseShownJunk(value: string | null): Set<JunkKind> {
  const shown = new Set<JunkKind>();
  if (!value) return shown;
  for (const part of value.split(",")) {
    if ((JUNK_KINDS as readonly string[]).includes(part)) shown.add(part as JunkKind);
  }
  return shown;
}

export function serializeShownJunk(shown: Set<JunkKind>): string {
  return JUNK_KINDS.filter((kind) => shown.has(kind)).join(",");
}

export function junkHidden(kinds: JunkKind[], shown: ReadonlySet<JunkKind>): boolean {
  return kinds.some((kind) => !shown.has(kind));
}

export function hiddenCounts(
  rows: Pick<TokenRow, "token" | "name">[],
  shown: ReadonlySet<JunkKind>,
): Record<JunkKind | "total", number> {
  const counts: Record<JunkKind | "total", number> = {
    odd: 0,
    fiat: 0,
    stock: 0,
    leveraged: 0,
    total: 0,
  };
  for (const row of rows) {
    const kinds = junkKinds(row);
    if (kinds.length === 0) continue;
    if (junkHidden(kinds, shown)) counts.total += 1;
    for (const kind of kinds) counts[kind] += 1;
  }
  return counts;
}

export type NobitexStatus = "listed" | "convert-only" | "not-listed";

export function nobitexStatus(row: TokenRow): NobitexStatus {
  const markets = new Set<string>();
  for (const key of Object.keys(row.cells)) {
    const [exchange, market] = key.split("|");
    if (exchange === "Nobitex" && market) markets.add(market);
  }
  const onBook = [...markets].some((market) => market !== "convert");
  if (onBook) return "listed";
  if (markets.has("convert") || row.nobitexConvertOnly) return "convert-only";
  return "not-listed";
}

export function nobitexStatusLabel(status: NobitexStatus): string {
  if (status === "listed") return "Listed";
  if (status === "convert-only") return "Convert only";
  return "Not listed";
}

const TIER_OF = new Map<string, 1 | 2 | 3>(
  COLUMNS.map((column) => [column.exchange, column.tier]),
);

export function venueCounts(row: TokenRow): { tier1: number; tier2: number; iranian: number } {
  const seen = new Set<string>();
  const counts = { tier1: 0, tier2: 0, iranian: 0 };
  for (const key of Object.keys(row.cells)) {
    const exchange = key.split("|")[0] ?? "";
    if (!exchange || seen.has(exchange)) continue;
    seen.add(exchange);
    const tier = TIER_OF.get(exchange);
    if (tier === 1) counts.tier1 += 1;
    else if (tier === 2) counts.tier2 += 1;
    else if (tier === 3) counts.iranian += 1;
  }
  return counts;
}

export function firstTier1Listing(row: TokenRow): string | null {
  let best: string | null = null;
  for (const [key, cell] of Object.entries(row.cells)) {
    const exchange = key.split("|")[0] ?? "";
    if (TIER_OF.get(exchange) !== 1 || !cell.listingDate) continue;
    if (!best || cell.listingDate < best) best = cell.listingDate;
  }
  return best;
}

export function knownVolume(row: TokenRow): number | null {
  if (row.volumeKnown === false) return null;
  return row.totalVolumeUsd;
}

export type ChainBadge = { chain: string; ambiguous: boolean };

export function chainBadges(networks: TokenNetwork[] | undefined, limit = 3): { shown: ChainBadge[]; extra: number } {
  const ordered: ChainBadge[] = [];
  const seen = new Set<string>();
  for (const network of networks ?? []) {
    if (seen.has(network.chain)) continue;
    seen.add(network.chain);
    ordered.push({ chain: network.chain, ambiguous: network.ambiguous });
  }
  ordered.sort((left, right) => Number(left.ambiguous) - Number(right.ambiguous) || left.chain.localeCompare(right.chain));
  return { shown: ordered.slice(0, limit), extra: Math.max(0, ordered.length - limit) };
}

export function cellAt(row: TokenRow, exchange: string, market: string): Cell | undefined {
  return row.cells[cellKey(exchange, market)];
}
