const UA = "token-listing-tracker/1.0";

export const HTTP_TIMEOUT_MS = 20_000;

export class CollectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CollectError";
  }
}

/** No public endpoint for this market. Logged, not treated as an outage. */
export class Unavailable extends CollectError {
  constructor(message: string) {
    super(message);
    this.name = "Unavailable";
  }
}

export function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function text(value: unknown): string {
  return value == null ? "" : String(value);
}

export function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function utcDay(when: Date): string {
  return when.toISOString().slice(0, 10);
}

export function msDate(value: unknown): string | null {
  const stamp = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return null;
  const seconds = stamp > 1e11 ? stamp / 1000 : stamp;
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export function parseDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function listing(input: {
  exchange: string;
  market: string;
  symbol: unknown;
  base: unknown;
  quote: unknown;
  listingDate: string | null;
  volume: unknown;
  maxLeverage?: unknown;
  when: Date;
}): import("./types").Listing {
  return {
    exchange: input.exchange,
    market: input.market,
    symbol: text(input.symbol).trim(),
    base: text(input.base).toUpperCase().trim(),
    quote: text(input.quote).toUpperCase().trim(),
    listingDate: input.listingDate,
    volumeQuote: num(input.volume),
    maxLeverage: num(input.maxLeverage),
    fetchedAt: input.when,
    seenOn: utcDay(input.when),
  };
}

export function splitSuffix(symbol: string, suffixes: readonly string[]): [string, string] {
  for (const suffix of suffixes) {
    if (symbol.endsWith(suffix) && symbol.length > suffix.length) {
      return [symbol.slice(0, -suffix.length), suffix];
    }
  }
  return [symbol, ""];
}

async function readBody(response: Response, url: string): Promise<unknown> {
  const body = await response.text();
  const snippet = body.replace(/\s+/g, " ").slice(0, 180);
  if (response.status === 403 || response.status === 451 || !response.ok) {
    throw new CollectError(`HTTP ${response.status} from ${url}: ${snippet}`);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new CollectError(`Invalid JSON from ${url}: ${snippet}`);
  }
}

export async function getJson(url: string, params?: Record<string, string | number>, timeoutMs = HTTP_TIMEOUT_MS): Promise<unknown> {
  const target = new URL(url);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      target.searchParams.set(key, String(value));
    }
  }
  let response: Response;
  try {
    response = await fetch(target, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new CollectError(`${message} (${target})`);
  }
  return readBody(response, target.toString());
}

export async function postJson(url: string, rawBody: string, headers: Record<string, string>, timeoutMs = HTTP_TIMEOUT_MS): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "User-Agent": UA, Accept: "application/json", ...headers },
      body: rawBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new CollectError(`${message} (${url})`);
  }
  return readBody(response, url);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
