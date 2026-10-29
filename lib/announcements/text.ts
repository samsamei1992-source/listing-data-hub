export function plainText(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => {
      const number = Number(code);
      return Number.isFinite(number) ? String.fromCodePoint(number) : " ";
    })
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export const EXCERPT_LIMIT = 2000;

const PAIR_QUOTES = ["USDT", "USDC", "USDS", "USD1", "BBSOL", "FDUSD", "BUSD", "USD", "BTC", "ETH", "BNB", "SOL", "EUR", "GBP", "CAD", "CHF", "TRY", "DAI", "U"];

/** Margin and spot pair removals name the market, for example ETH/USDS, 币安人生/U. */
export function listedPairs(text: string): string[] {
  const group = [...PAIR_QUOTES].sort((a, b) => b.length - a.length).join("|");
  const found: string[] = [];
  const pattern = new RegExp(String.raw`(^|[^\p{L}\p{N}])([\p{L}\p{N}][\p{L}\p{N}.]{0,31})\/(${group})(?![\p{L}\p{N}])`, "gu");
  for (const match of text.matchAll(pattern)) {
    const pair = `${match[2]}/${match[3]}`;
    if (!found.includes(pair)) found.push(pair);
  }
  return found.slice(0, 12);
}

function clipAtWord(text: string, limit: number): string {
  const head = text.slice(0, limit);
  const space = head.lastIndexOf(" ");
  return (space > limit - 80 ? head.slice(0, space) : head).trimEnd();
}

function firstUtcPhrase(text: string): string | null {
  const match = text.match(
    /\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?\s*(?:\(UTC\)|UTC(?![A-Za-z]))|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4},?\s+\d{1,2}:\d{2}\s*(?:AM|PM)?\s*(?:\(UTC\)|UTC(?![A-Za-z]))/i,
  );
  return match?.[0] ?? null;
}

/** Keep the opening text, and keep a pair list or clock time that would otherwise be cut off. */
export function excerptOf(value: string, limit = EXCERPT_LIMIT): string {
  const text = plainText(value);
  if (text.length <= limit) return text;
  const clipped = clipAtWord(text, limit);
  const extra: string[] = [];
  for (const pair of listedPairs(text)) {
    if (!clipped.includes(pair)) extra.push(pair);
  }
  const time = firstUtcPhrase(text);
  if (time && !clipped.includes(time)) extra.push(time);
  if (extra.length === 0) return `${clipped}…`;
  return `${clipped}… ${extra.join(". ")}`;
}

export function msTime(value: unknown): Date | null {
  const stamp = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return null;
  const millis = stamp < 1e12 ? stamp * 1000 : stamp;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isoTime(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function metaContent(html: string, key: string): string {
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`,
    "i",
  );
  const match = html.match(pattern);
  return plainText(match?.[1] || match?.[2] || "");
}
