import { canonicalBase } from "../collector/aliases";
import { classifyAnnouncement, foldAnnouncementText, isDepositSubcategory } from "./classify";
import { PERSIAN_TOKEN_NAMES } from "./rules";

export type TokenConfidence = "high" | "medium" | "low";

export type TokenHit = {
  canonical: string;
  symbolAsWritten: string;
  market: string | null;
  matchConfidence: TokenConfidence;
};

const QUOTES = ["USDT", "USDC", "FDUSD", "USD", "BTC", "ETH", "BNB", "IRT", "TMN", "RLS", "IRR", "TRY", "EUR"];
const FIAT = new Set(["USD", "IRT", "TMN", "RLS", "IRR", "TRY", "EUR"]);

/**
 * English words and announcement boilerplate. They are not tickers unless the
 * title writes a pair (FORUSDT) or a $TICKER. A known asset with the same
 * spelling is stored as low confidence outside network notices, and omitted
 * on network notices.
 */
const GENERIC = new Set([
  "A", "AI", "ALL", "AND", "ANY", "API", "APP", "ARE", "BIG", "BINANCE", "BITCOIN", "BUT", "CAN", "CASH", "COMPLETED",
  "CONTRACT", "CONTRACTS", "DATE", "DAY", "DELIST", "DEPOSIT", "DEPOSITS", "DISTRIBUTION", "DIVIDEND", "END", "ETHEREUM",
  "FEE", "FILECOIN", "FINANCE", "FOR", "FORK", "FUTURE", "FUTURES", "HARD", "HAS", "HAVE", "HIGH", "INC", "INTO", "ITS",
  "LOW", "MAINTENANCE", "MARGIN", "MARGINED", "MARKET", "MARKETS", "MAX", "MAY", "MERGE", "MERGED", "MIN", "MORE", "MOST",
  "NETWORK", "NETWORKS", "NEW", "NOT", "NOTICE", "NOW", "ONE", "OUR", "OUT", "PAIR", "PAIRS", "PER", "PERPETUAL", "PLEASE",
  "PRO", "REMOVE", "REMOVAL", "SCHEDULED", "SERVICE", "SERVICES", "SMART", "SPOT", "STOCK", "STOCKS", "SUB", "SUPPORT",
  "SWAP", "TECHNOLOGY", "THAN", "THAT", "THE", "THEIR", "THIS", "TIME", "TOKEN", "TOKENS", "TOP", "TRADING", "TWO",
  "UPDATE", "UPDATES", "UPGRADE", "UPGRADES", "UTC", "VIA", "WALLET", "WAS", "WERE", "WILL", "WITH", "WITHDRAWAL",
  "WITHDRAWALS", "YOU",
]);

/** Chain names that name the asset on a wallet or network notice. */
const NETWORK_ASSETS: { pattern: RegExp; canonical: string }[] = [
  { pattern: /\bethereum\b/i, canonical: "ETH" },
  { pattern: /\bbitcoin\b/i, canonical: "BTC" },
  { pattern: /\bsolana\b/i, canonical: "SOL" },
  { pattern: /\bfilecoin\b/i, canonical: "FIL" },
  { pattern: /\btron\b/i, canonical: "TRX" },
  { pattern: /\bpolygon\b/i, canonical: "POL" },
  { pattern: /\bavalanche\b/i, canonical: "AVAX" },
  { pattern: /\bcardano\b/i, canonical: "ADA" },
  { pattern: /\blitecoin\b/i, canonical: "LTC" },
  { pattern: /\bdogecoin\b/i, canonical: "DOGE" },
  { pattern: /\bpolkadot\b/i, canonical: "DOT" },
  { pattern: /\barbitrum\b/i, canonical: "ARB" },
  { pattern: /\boptimism\b/i, canonical: "OP" },
  { pattern: /\bchainlink\b/i, canonical: "LINK" },
  { pattern: /\bbnb smart chain\b|\bbnb chain\b/i, canonical: "BNB" },
  { pattern: /\bxrp ledger\b|\bripple\b/i, canonical: "XRP" },
  { pattern: /\btoncoin\b/i, canonical: "TON" },
];

const CONFIDENCE_RANK: Record<TokenConfidence, number> = { low: 0, medium: 1, high: 2 };

export function isVisibleConfidence(value: string): boolean {
  return value === "high" || value === "medium";
}

function inferMarket(text: string): string | null {
  const folded = foldAnnouncementText(text);
  if (/futures|perpetual|usdⓢ-m|فیوچرز|قرارداد دائمی|پرپچوال/.test(folded)) return "futures";
  if (/margin|تعهدی|مارجین/.test(folded)) return "margin";
  if (/\bspot\b|اسپات/.test(folded)) return "spot";
  return null;
}

function remember(
  hits: Map<string, TokenHit>,
  known: Set<string>,
  written: string,
  market: string | null,
  confidence: TokenConfidence,
) {
  const raw = written.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length < 2 || raw.length > 20 || FIAT.has(raw)) return;
  const canonical = canonicalBase(raw);
  if (!known.has(canonical)) return;
  const current = hits.get(canonical);
  const next: TokenHit = { canonical, symbolAsWritten: raw, market, matchConfidence: confidence };
  if (!current || CONFIDENCE_RANK[current.matchConfidence] < CONFIDENCE_RANK[confidence]) hits.set(canonical, next);
}

function addExplicit(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null) {
  const upper = text.toUpperCase();
  const quoteGroup = QUOTES.join("|");
  const pair = new RegExp(`\\b([A-Z0-9]{2,15})(?:[_/-])?(${quoteGroup})\\b`, "g");
  for (const match of upper.matchAll(pair)) {
    const base = match[1] ?? "";
    if (!base || QUOTES.includes(base)) continue;
    remember(hits, known, base, market, "high");
  }
  for (const match of text.matchAll(/\$([A-Za-z][A-Za-z0-9]{1,14})\b/g)) {
    remember(hits, known, match[1] ?? "", market, "high");
  }
  for (const match of text.matchAll(/\(([A-Z][A-Z0-9]{1,14})\)/g)) {
    const token = match[1] ?? "";
    if (GENERIC.has(token)) continue;
    remember(hits, known, token, market, "high");
  }
  for (const match of text.matchAll(/\b(?:of|for)\s+([A-Z][A-Z0-9]{1,14})\b/g)) {
    const token = match[1] ?? "";
    if (GENERIC.has(token)) continue;
    remember(hits, known, token, market, "high");
  }
}

function addNetworkNames(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null) {
  for (const entry of NETWORK_ASSETS) {
    if (!entry.pattern.test(text)) continue;
    remember(hits, known, entry.canonical, market, "high");
  }
}

/** Pull tickers and a short list of Persian asset names out of a title and excerpt. */
export function extractTokens(
  title: string,
  excerpt: string,
  known: Set<string>,
  options?: { networkOnly?: boolean },
): TokenHit[] {
  const hits = new Map<string, TokenHit>();
  const text = `${title}\n${excerpt}`;
  const market = inferMarket(text);
  const networkOnly = options?.networkOnly ?? isDepositSubcategory(classifyAnnouncement(title, excerpt).subcategory);
  addExplicit(hits, known, text, market);
  if (networkOnly) addNetworkNames(hits, known, text, market);
  if (!networkOnly) {
    for (const match of text.matchAll(/\b[A-Z][A-Z0-9]{1,14}\b/g)) {
      const token = match[0];
      if (QUOTES.includes(token) && token !== "USDT" && token !== "BTC" && token !== "ETH" && token !== "BNB") continue;
      if (GENERIC.has(token)) continue;
      remember(hits, known, token, market, token.length <= 3 ? "medium" : "high");
    }
    for (const match of text.matchAll(/\b[A-Z][a-z][A-Za-z0-9]{2,13}\b/g)) {
      const token = match[0] ?? "";
      if (GENERIC.has(token.toUpperCase())) continue;
      remember(hits, known, token, market, "low");
    }
  }
  const folded = foldAnnouncementText(text);
  for (const entry of PERSIAN_TOKEN_NAMES) {
    if (!folded.includes(foldAnnouncementText(entry.name))) continue;
    if (!known.has(entry.canonical)) continue;
    const current = hits.get(entry.canonical);
    if (!current) {
      hits.set(entry.canonical, {
        canonical: entry.canonical,
        symbolAsWritten: entry.name,
        market,
        matchConfidence: "medium",
      });
    }
  }
  return [...hits.values()];
}
