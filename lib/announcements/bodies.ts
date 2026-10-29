import { CollectError, HTTP_TIMEOUT_MS, getJson, obj, text } from "../collector/http";
import { fetchLbankExcerpt, lbankNoticeCode } from "./lbank";
import { excerptOf, plainText } from "./text";

export function binanceArticleCode(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host !== "binance.com" && !host.endsWith(".binance.com")) return null;
  } catch {
    return null;
  }
  const match = url.match(/\/support\/announcement(?:\/detail)?\/([A-Za-z0-9]+)/);
  return match?.[1] ?? null;
}

export function ourbitArticleId(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host !== "ourbit.com" && !host.endsWith(".ourbit.com")) return null;
  } catch {
    return null;
  }
  const match = url.match(/\/articles\/(\d+)\b/);
  return match?.[1] ?? null;
}

export function bybitArticleUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = trimmed.startsWith("/") ? new URL(trimmed, "https://announcements.bybit.com") : new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "bybit.com" && !host.endsWith(".bybit.com")) return null;
    if (!/\/article\//.test(parsed.pathname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Binance `body` is a JSON document tree. Older rows may be HTML. */
export function binanceBodyText(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const texts: string[] = [];
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(walk);
          return;
        }
        const record = node as { node?: string; text?: string; child?: unknown };
        if (record.node === "text" && record.text) texts.push(record.text);
        if (record.child) walk(record.child);
      };
      walk(JSON.parse(trimmed) as unknown);
      if (texts.length) return texts.join(" ");
    } catch {
      // Fall through to the HTML stripper.
    }
  }
  return plainText(trimmed);
}

export function bybitContentFromPage(html: string): string | null {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match?.[1]) return null;
  try {
    const data = JSON.parse(match[1]) as { props?: { pageProps?: { articleDetail?: { content_html?: unknown } } } };
    const content = data.props?.pageProps?.articleDetail?.content_html;
    return typeof content === "string" && content.trim() ? plainText(content) : null;
  } catch {
    return null;
  }
}

const BINANCE_RETRY_DELAYS_MS = [400, 1200];

export function isRetryableCollectError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/HTTP 429\b/.test(message)) return true;
  if (/HTTP 5\d\d\b/.test(message)) return true;
  if (/HTTP \d{3}\b/.test(message)) return false;
  return true;
}

export async function retryAsync<T>(run: () => Promise<T>, delays = BINANCE_RETRY_DELAYS_MS): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await run();
    } catch (error) {
      last = error;
      if (attempt === delays.length || !isRetryableCollectError(error)) throw error;
      await pause(delays[attempt] ?? 0);
    }
  }
  throw last;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readText(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; token-listing-tracker/1.0)", Accept: "text/html,application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new CollectError(`${message} (${url})`);
  }
  if (!response.ok) throw new CollectError(`HTTP ${response.status} from ${url}`);
  return response.text();
}

export async function fetchBinanceExcerpt(code: string): Promise<string | null> {
  const payload = await retryAsync(() =>
    getJson("https://www.binance.com/bapi/composite/v1/public/cms/article/detail/query", { articleCode: code }),
  );
  const body = text(obj(obj(payload).data).body);
  const excerpt = excerptOf(binanceBodyText(body));
  return excerpt || null;
}

export async function fetchOurbitExcerpt(id: string): Promise<string | null> {
  const payload = await getJson(`https://www.ourbit.com/help/announce/api/en-US/article/${id}`);
  const body = text(obj(obj(payload).data).body);
  const excerpt = excerptOf(body);
  return excerpt || null;
}

export async function fetchBybitExcerpt(url: string): Promise<string | null> {
  const html = await readText(url);
  const textBody = bybitContentFromPage(html);
  return textBody ? excerptOf(textBody) || null : null;
}

/** Body text for a stored notice, or null when this URL is not one of the thin-excerpt sources. */
export async function fetchAnnouncementExcerpt(row: { url: string; exchange: string }): Promise<string | null> {
  const lbank = lbankNoticeCode(row.url);
  if (lbank) return (await fetchLbankExcerpt(lbank)) ?? "";
  const binance = binanceArticleCode(row.url);
  if (binance) return (await fetchBinanceExcerpt(binance)) ?? "";
  const ourbit = ourbitArticleId(row.url);
  if (ourbit) return (await fetchOurbitExcerpt(ourbit)) ?? "";
  const bybit = bybitArticleUrl(row.url);
  if (bybit) return (await fetchBybitExcerpt(bybit)) ?? "";
  if (row.exchange === "Binance" || row.exchange === "Bybit" || row.exchange === "Ourbit") return "";
  return null;
}
