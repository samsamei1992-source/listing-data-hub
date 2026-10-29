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

/** Title-case project names in brackets, such as (Gensyn) or (Crypto Burger). All-caps GENSYN stays a ticker. */
const NOISE = new Set(["BASED", "STANDARD", "TRADE", "GOLD", "BURGER", "GENSYN", "RONIN", "INU"]);

/**
 * Common words that are also tickers. They count only in an explicit slot:
 * (AT), AT/USDT, ATUSDT, AT-BEP20.
 */
const STOP = new Set([
  "AT", "IN", "ON", "NOTE", "TEAM", "COIN", "MA", "THE", "FOR", "TO", "BE", "WALLET", "OF", "AND", "OR", "IS", "AS",
  "BY", "WE", "IT", "AN", "IF", "SO", "NO", "DO", "UP", "FROM", "WITH", "THIS", "THAT", "WILL", "HAVE", "YOUR", "INTO",
  "OVER", "AFTER", "ABOUT", "DEAR", "USER", "USERS", "ORDER", "LINE", "REQUEST", "PROJECT", "OWNER", "PLEASE", "THANK",
  "THANKS", "ALSO", "ONLY", "NOTES",
]);

const STABLES = ["USDT", "USDC", "FDUSD", "BUSD", "USD"];
const UNIT_WORDS = "value|amount|price|margin|limit|volume|fee|settlement";

/** Right-hand side of TICKER-CHAIN. The token is the left side. */
const CHAIN_LABELS = new Set([
  "OPTIMISM", "SOLANA", "SUI", "ERC20", "BEP20", "TRC20", "BSC", "BASE", "TERRA", "MAINNET", "ARBITRUM", "POLYGON", "AVAX", "TON",
]);

const CHAIN_ASSET: Record<string, string> = { ERC20: "ETH", TRC20: "TRX", BEP20: "BNB" };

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

function looseWord(symbol: string): boolean {
  return GENERIC.has(symbol) || STOP.has(symbol) || FIAT.has(symbol) || NOISE.has(symbol);
}

/** All-caps boilerplate. Project-name noise does not apply: GENSYN in a delist list is the ticker. */
function looseAllCaps(symbol: string): boolean {
  return GENERIC.has(symbol) || STOP.has(symbol) || FIAT.has(symbol);
}

/** Trading pairs name the base. The quote (USDT in XXXUSDT or XXX/USDT) is not a second asset. BTC/ETH/BNB are not stripped off a glued ticker such as PUMPBTC. */
function takeQuotePairs(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null): string {
  const quoteGroup = QUOTES.join("|");
  const stableGroup = STABLES.join("|");
  const rememberBase = (base: string) => {
    const token = base.toUpperCase();
    if (token && !FIAT.has(token)) remember(hits, known, token, market, "high");
  };
  const separated = text.replace(new RegExp(`\\b([A-Z0-9]{2,15})[_/-](${quoteGroup})\\b`, "gi"), (full, base: string) => {
    rememberBase(base);
    return " ".repeat(full.length);
  });
  return separated.replace(new RegExp(`\\b([A-Z0-9]{1,15})(${stableGroup})\\b`, "gi"), (full, base: string, suffix: string) => {
    const whole = full.toUpperCase();
    const token = base.toUpperCase();
    const quote = suffix.toUpperCase();
    if (QUOTES.includes(whole) || (STABLES as readonly string[]).includes(whole)) return full;
    if (known.has(whole) || known.has(canonicalBase(whole))) return full;
    // TUSD, PYUSD, and RLUSD end in USD and would otherwise leave a 1-2 letter scrap.
    if (quote === "USD" && token.length <= 2) return full;
    rememberBase(base);
    return " ".repeat(full.length);
  });
}

/** TICKER-CHAIN, including a CJK or fullwidth comma between pairs. The chain label is not a second asset. */
function takeTickerChains(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null): string {
  const pair = /\b([A-Z0-9]{2,15})-([A-Za-z0-9]{2,20})\b/g;
  return text.replace(pair, (full, left: string, right: string) => {
    const base = left.toUpperCase();
    const chain = right.toUpperCase();
    if (!GENERIC.has(base) || STOP.has(base)) remember(hits, known, base, market, "high");
    if (!CHAIN_LABELS.has(chain) && !GENERIC.has(chain) && !NOISE.has(chain)) remember(hits, known, chain, market, "high");
    return " ".repeat(full.length);
  });
}

function addNetworkNames(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null) {
  for (const entry of NETWORK_ASSETS) {
    if (!entry.pattern.test(text)) continue;
    remember(hits, known, entry.canonical, market, "high");
  }
}

/** (USDT) after Value/Amount/Price, a cut-off "(USDT…", and a trailing "0.00 USDT", name the unit. */
function maskUnitQuotes(text: string): string {
  const quotes = QUOTES.join("|");
  const unitParen = new RegExp(
    `\\b(?:${UNIT_WORDS})\\s*\\(\\s*(?:${quotes})(?![A-Za-z0-9])(?:\\s*\\)|\\s*(?:…|\\.{2,}))?`,
    "gi",
  );
  const afterNumber = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)(\\s+)(${quotes})\\b`, "gi");
  const afterSettlement = new RegExp(`\\bsettlement\\s+price\\b[^.\\n]{0,40}\\b(?:${quotes})\\b`, "gi");
  return text
    .replace(unitParen, (full) => " ".repeat(full.length))
    .replace(afterNumber, (full) => " ".repeat(full.length))
    .replace(afterSettlement, (full) => " ".repeat(full.length));
}

function takeSubjects(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null) {
  for (const match of text.matchAll(/\(([A-Z][A-Z0-9]{1,14})(?:\s+Network)?\)/g)) {
    const token = match[1] ?? "";
    if (GENERIC.has(token) && !STOP.has(token)) continue;
    remember(hits, known, token, market, "high");
  }
  for (const match of text.matchAll(/\b([A-Z][A-Z0-9]{1,14})\s+Networks?\b/g)) {
    const token = match[1] ?? "";
    if (GENERIC.has(token) && !STOP.has(token)) continue;
    remember(hits, known, token, market, "high");
  }
  for (const match of text.matchAll(/\b(ERC20|BEP20|TRC20)\b/g)) {
    const code = match[1] ?? "";
    const start = match.index ?? 0;
    if (start > 0 && text[start - 1] === "-") continue;
    const asset = CHAIN_ASSET[code];
    if (asset) remember(hits, known, asset, market, "high");
  }
  for (const match of text.matchAll(/\b(?:of|for)\s+([A-Z][A-Z0-9]{1,14})\b/g)) {
    const token = match[1] ?? "";
    if ((GENERIC.has(token) && !STOP.has(token)) || NOISE.has(token)) continue;
    remember(hits, known, token, market, "high");
  }
  for (const match of text.matchAll(/\$([A-Za-z][A-Za-z0-9]{1,14})\b/g)) {
    remember(hits, known, match[1] ?? "", market, "high");
  }
}

function takeWords(hits: Map<string, TokenHit>, known: Set<string>, text: string, market: string | null) {
  for (const match of text.matchAll(/\b(?=[A-Za-z]*[a-z])(?=[A-Za-z]*[A-Z])[A-Za-z][A-Za-z0-9]{2,19}\b/g)) {
    const word = match[0] ?? "";
    if (/^[A-Z][a-z0-9]+$/.test(word)) continue;
    const symbol = word.toUpperCase();
    if (looseWord(symbol)) continue;
    remember(hits, known, symbol, market, "high");
  }
  for (const match of text.matchAll(/\b[A-Z][A-Z0-9]{1,19}\b/g)) {
    const symbol = match[0] ?? "";
    if (looseAllCaps(symbol)) continue;
    remember(hits, known, symbol, market, symbol.length <= 3 ? "medium" : "high");
  }
  const listItem = "[A-Z][A-Z0-9]{1,14}";
  const listSep = "\\s*(?:,|，|、|&|\\band\\b)\\s*";
  for (const match of text.matchAll(new RegExp(`\\b${listItem}(?:${listSep}${listItem})+\\b`, "g"))) {
    for (const part of match[0].split(/\s*(?:,|，|、|&|\band\b)\s*/)) {
      const symbol = part.toUpperCase();
      if (FIAT.has(symbol) || (GENERIC.has(symbol) && !STOP.has(symbol))) continue;
      remember(hits, known, symbol, market, "high");
    }
  }
  for (const match of text.matchAll(/\b([A-Z][A-Za-z0-9]{1,14})\s+\(/g)) {
    const word = match[1] ?? "";
    if (word === word.toUpperCase()) continue;
    const symbol = word.toUpperCase();
    if (looseWord(symbol)) continue;
    remember(hits, known, symbol, market, "high");
  }
  for (const match of text.matchAll(/\(([A-Z][a-z0-9]{2,14})(?:\s+[A-Za-z][A-Za-z0-9]*)+\)/g)) {
    const symbol = (match[1] ?? "").toUpperCase();
    if (looseWord(symbol)) continue;
    remember(hits, known, symbol, market, "high");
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
  const raw = `${title}\n${excerpt}`.replace(/\[\[\/?\d+\]\]/g, "");
  const market = inferMarket(raw);
  const networkOnly = options?.networkOnly ?? isDepositSubcategory(classifyAnnouncement(title, excerpt).subcategory);
  let text = takeQuotePairs(hits, known, raw, market);
  text = takeTickerChains(hits, known, text, market);
  text = maskUnitQuotes(text);
  takeSubjects(hits, known, text, market);
  if (networkOnly) addNetworkNames(hits, known, text, market);
  takeWords(hits, known, text, market);
  if (/[\u0600-\u06FF]/.test(title)) {
    for (const match of title.matchAll(/\b[A-Z][a-z][A-Za-z0-9]{1,18}\b/g)) {
      const symbol = (match[0] ?? "").toUpperCase();
      if (GENERIC.has(symbol) || STOP.has(symbol) || FIAT.has(symbol)) continue;
      remember(hits, known, symbol, market, "high");
    }
  }
  const folded = foldAnnouncementText(raw);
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
