import { canonicalBase } from "../collector/aliases";
import { foldAnnouncementText } from "./classify";
import { PERSIAN_TOKEN_NAMES } from "./rules";

export type TokenHit = {
  canonical: string;
  symbolAsWritten: string;
  market: string | null;
  matchConfidence: "high" | "medium";
};

const QUOTES = ["USDT", "USDC", "FDUSD", "USD", "BTC", "ETH", "BNB", "IRT", "TMN", "RLS", "IRR", "TRY", "EUR"];

/** English words that are also tickers. They count only inside a trading pair. */
const STOPWORDS = new Set([
  "A", "I", "ALL", "AND", "ANY", "API", "APP", "ARE", "BIG", "BUT", "CAN", "CONTRACT", "CONTRACTS", "DATE", "DAY", "DELIST", "END", "FEE", "FOR", "FUTURE", "FUTURES", "HAS", "HAVE", "HIGH", "INTO", "ITS", "LOW", "MARGIN", "MARGINED", "MARKET", "MARKETS", "MAX", "MAY", "MIN", "MORE", "MOST", "NEW", "NOT", "NOTICE", "NOW", "ONE", "OUR", "OUT", "PAIR", "PAIRS", "PER", "PERPETUAL", "PLEASE", "PRO", "REMOVE", "REMOVAL", "SPOT", "SUB", "THAN", "THAT", "THE", "THEIR", "THIS", "TIME", "TOKEN", "TOKENS", "TOP", "TRADING", "TWO", "UTC", "VIA", "WAS", "WERE", "WILL", "WITH", "YOU",
]);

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
  confidence: "high" | "medium",
) {
  const raw = written.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length < 2 || raw.length > 20) return;
  const canonical = canonicalBase(raw);
  if (!known.has(canonical)) return;
  const current = hits.get(canonical);
  const next: TokenHit = { canonical, symbolAsWritten: raw, market, matchConfidence: confidence };
  if (!current || (current.matchConfidence === "medium" && confidence === "high")) hits.set(canonical, next);
}

/** Pull tickers and a short list of Persian asset names out of a title and excerpt. */
export function extractTokens(title: string, excerpt: string, known: Set<string>): TokenHit[] {
  const hits = new Map<string, TokenHit>();
  const market = inferMarket(`${title}\n${excerpt}`);
  const latin = `${title}\n${excerpt}`.toUpperCase();
  const titleLatin = title.toUpperCase();
  let stripped = titleLatin;
  const quoteGroup = QUOTES.join("|");
  const pair = new RegExp(`\\b([A-Z0-9]{2,15})(?:[_/-])?(${quoteGroup})\\b`, "g");
  for (const match of latin.matchAll(pair)) {
    const base = match[1] ?? "";
    if (!base || QUOTES.includes(base)) continue;
    remember(hits, known, base, market, "high");
  }
  for (const match of titleLatin.matchAll(pair)) stripped = stripped.replace(match[0], " ");
  const standalone = /\b[A-Z][A-Z0-9]{1,14}\b/g;
  for (const match of stripped.matchAll(standalone)) {
    const token = match[0];
    if (QUOTES.includes(token) && token !== "USDT" && token !== "BTC" && token !== "ETH" && token !== "BNB") continue;
    if (STOPWORDS.has(token)) continue;
    const confidence = token.length <= 3 ? "medium" : "high";
    remember(hits, known, token, market, confidence);
  }
  const folded = foldAnnouncementText(`${title}\n${excerpt}`);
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
