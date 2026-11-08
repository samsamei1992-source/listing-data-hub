import { getJson, messageOf } from "../collector/http";
import { chainProfile, RANGO_API_BASE, rangoApiKey } from "./chains";
import { kyberDexes, pickDexPairs, priceImpactPct, scaleAmount, type DexPair } from "./text";

export type RangoToken = { blockchain: string; address: string; symbol: string };

export type RangoBook = { tokens: RangoToken[]; error: string };

export function tidySourceError(value: string): string {
  const key = rangoApiKey();
  const text = (key ? value.split(key).join("[redacted]") : value).replace(/apiKey=[^&\s]+/gi, "apiKey=…");
  const status = text.match(/HTTP (\d+)/);
  if (/<!doctype|<html|cloudflare/i.test(text)) {
    return status ? `HTTP ${status[1]} from the source` : "source returned HTML instead of JSON";
  }
  return text.slice(0, 180);
}

function publicError(error: unknown): string {
  return tidySourceError(messageOf(error));
}

function rangoError(error: unknown): string {
  const message = publicError(error);
  if (/HTTP 403\b/.test(message)) return "Rango API denied access (HTTP 403); route unknown, not a missing route";
  return message;
}

async function rangoRequest(endpoint: string, body?: unknown): Promise<Record<string, unknown>> {
  const key = rangoApiKey();
  if (!key) throw new Error("RANGO_API_KEY is not configured");
  const url = new URL(endpoint, RANGO_API_BASE);
  url.searchParams.set("apiKey", key);
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/json",
      "User-Agent": "listing-desk/1.0",
      Origin: "https://app.rango.exchange",
      Referer: "https://app.rango.exchange/",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(body === undefined ? 20_000 : 15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from Rango`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Rango returned invalid JSON structure");
  return payload as Record<string, unknown>;
}

export async function fetchRangoBook(): Promise<RangoBook> {
  try {
    // Compact metadata uses b/s/a rather than blockchain/symbol/address.
    // Centralized swappers remain disabled for the eligibility check.
    const payload = await rangoRequest("/meta/compact");
    const tokens = payload.tokens;
    if (!Array.isArray(tokens)) return { tokens: [], error: "rango meta has no tokens list" };
    const rows: RangoToken[] = [];
    for (const value of tokens) {
      if (!value || typeof value !== "object") continue;
      const row = value as { b?: unknown; a?: unknown; s?: unknown };
      const blockchain = typeof row.b === "string" ? row.b.trim() : "";
      const symbol = typeof row.s === "string" ? row.s.trim() : "";
      if (!blockchain || !symbol || (row.a != null && typeof row.a !== "string")) continue;
      rows.push({ blockchain, symbol, address: row.a == null ? "" : row.a.trim() });
    }
    return { tokens: rows, error: rows.length ? "" : "rango meta has no valid tokens" };
  } catch (error) {
    return { tokens: [], error: rangoError(error) };
  }
}

function sameAddress(left: string, right: string): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  if (left.startsWith("0x") || right.startsWith("0x")) return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

export function findRangoToken(tokens: RangoToken[], blockchain: string, address: string): RangoToken | null {
  return (
    tokens.find((token) => token.blockchain === blockchain && sameAddress(token.address, address)) ?? null
  );
}

function matchesRangoAsset(value: unknown, expected: RangoToken): boolean {
  if (!value || typeof value !== "object") return false;
  const asset = value as Record<string, unknown>;
  return asset.blockchain === expected.blockchain &&
    (asset.address == null || typeof asset.address === "string") &&
    sameAddress(String(asset.address ?? ""), expected.address) &&
    (!!expected.address || asset.symbol === expected.symbol);
}

export async function quoteRango(from: RangoToken, to: RangoToken): Promise<{ route: string; error: string }> {
  if (from.blockchain !== to.blockchain)
    return { route: "", error: "rango eligibility requires a same-chain quote" };
  try {
    const asset = (token: RangoToken) => ({ ...token, address: token.address || null });
    const payload = await rangoRequest("/routing/bests", {
      from: asset(from), to: asset(to), amount: "1", slippage: "1.0",
      blockchains: [from.blockchain], enableCentralizedSwappers: false,
    });
    if (payload.error || payload.errorCode)
      return { route: "", error: tidySourceError(String(payload.error || payload.errorCode)) };
    if (!Array.isArray(payload.results) || !matchesRangoAsset(payload.from, from) || !matchesRangoAsset(payload.to, to))
      return { route: "", error: "rango response is malformed or quotes different assets" };
    for (const value of payload.results) {
      if (!value || typeof value !== "object") continue;
      const route = value as Record<string, unknown>;
      if (!["OK", "HIGH_IMPACT"].includes(String(route.resultType))) continue;
      if (!Number.isFinite(Number(route.outputAmount)) || Number(route.outputAmount) <= 0) continue;
      const swaps = route.swaps;
      if (!Array.isArray(swaps) || !swaps.length) continue;
      const valid = swaps.every((swap, index) => {
        if (!swap || typeof swap !== "object" || !swap.from || !swap.to) return false;
        return swap.from.blockchain === from.blockchain && swap.to.blockchain === from.blockchain &&
          (index !== 0 || matchesRangoAsset(swap.from, from)) &&
          (index !== swaps.length - 1 || matchesRangoAsset(swap.to, to)) &&
          (index === 0 || matchesRangoAsset(swaps[index - 1].to, { ...swap.from, address: swap.from.address ?? "" }));
      });
      if (valid) return { route: "yes", error: "" };
    }
    if (payload.results.length || payload.processingLimitReached)
      return { route: "", error: "rango returned no confirmed same-chain route" };
    return { route: "no", error: "" };
  } catch (error) {
    return { route: "", error: rangoError(error) };
  }
}

export type KyberQuote = { route: string; impact: string; dexes: string; error: string };

type RouteSummary = {
  amountInUsd?: unknown;
  amountOutUsd?: unknown;
  route?: unknown;
};

async function kyberRoutes(chain: string, tokenIn: string, tokenOut: string, amountIn: string): Promise<RouteSummary | null> {
  const target = new URL(`https://aggregator-api.kyberswap.com/${chain}/api/v1/routes`);
  target.searchParams.set("tokenIn", tokenIn);
  target.searchParams.set("tokenOut", tokenOut);
  target.searchParams.set("amountIn", amountIn);
  const response = await fetch(target, {
    headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "application/json", "x-client-id": "listing-desk" },
    signal: AbortSignal.timeout(12_000),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    message?: string;
    data?: { routeSummary?: RouteSummary };
  };
  if (!response.ok || !payload.data?.routeSummary) {
    const message = payload.message || `HTTP ${response.status}`;
    if (/route not found|token not found/i.test(message)) return null;
    throw new Error(message);
  }
  return payload.data.routeSummary;
}

export async function quoteKyber(
  chain: string,
  address: string,
  decimals: number | null,
  deadline: number,
): Promise<KyberQuote> {
  if (!address) return { route: "", impact: "", dexes: "", error: "native asset, no contract to quote" };
  const profile = chainProfile(chain);
  if (!profile?.kyber) return { route: "", impact: "", dexes: "", error: "kyber has no public route API for this chain" };
  if (decimals == null) return { route: "", impact: "", dexes: "", error: "decimals unread, kyber amount not sized" };
  const usdt = profile.usdt?.toLowerCase();
  if (!usdt) return { route: "", impact: "", dexes: "", error: "no USDT address configured for this kyber chain" };
  if (address.toLowerCase() === usdt) {
    return { route: "", impact: "", dexes: "", error: "token is this chain's USDT, no second quote asset configured" };
  }
  const one = BigInt(10) ** BigInt(decimals);
  try {
    const first = await kyberRoutes(profile.kyber, address, usdt, one.toString());
    if (!first) return { route: "no", impact: "", dexes: "", error: "" };
    const usd = Number(first.amountInUsd);
    let summary = first;
    let sized = Number.isFinite(usd) && usd >= 500 && usd <= 2000;
    if (!sized && Number.isFinite(usd) && usd > 0 && Date.now() < deadline - 4_000) {
      const amount = scaleAmount(one, usd, 1000);
      if (amount) {
        const second = await kyberRoutes(profile.kyber, address, usdt, amount.toString());
        if (second) {
          summary = second;
          sized = true;
        }
      }
    }
    const impact = sized ? priceImpactPct(summary.amountInUsd, summary.amountOutUsd) ?? "" : "";
    const error = sized ? "" : "kyber quote was not sized to $1k";
    return { route: "yes", impact, dexes: kyberDexes(summary.route), error };
  } catch (error) {
    return { route: "", impact: "", dexes: "", error: publicError(error) };
  }
}

export type DexReading = {
  pairs: string;
  topUrl: string;
  topDex: string;
  liquidity: string;
  volume: string;
  created: string;
  capped: boolean;
  error: string;
  pageUrl: string;
};

export async function readDexscreener(chain: string, address: string): Promise<DexReading> {
  const profile = chainProfile(chain);
  const empty: DexReading = {
    pairs: "",
    topUrl: "",
    topDex: "",
    liquidity: "",
    volume: "",
    created: "",
    capped: false,
    error: "",
    pageUrl: "",
  };
  if (!address) return { ...empty, error: "native asset, no contract to look up" };
  if (!profile?.dex) return { ...empty, error: "no dexscreener chain id for this chain" };
  const pageUrl = `https://dexscreener.com/${profile.dex}/${encodeURIComponent(address)}`;
  try {
    const payload = (await getJson(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(address)}`, undefined, 12_000)) as {
      pairs?: DexPair[] | null;
    };
    const pairs = Array.isArray(payload.pairs) ? payload.pairs : [];
    const picked = pickDexPairs(pairs, profile.dex, address);
    return {
      pairs: String(picked.count),
      topUrl: picked.topUrl,
      topDex: picked.topDex,
      liquidity: picked.liquidity,
      volume: picked.volume,
      created: picked.created,
      capped: pairs.length >= 30,
      error: "",
      pageUrl,
    };
  } catch (error) {
    return { ...empty, error: publicError(error), pageUrl };
  }
}

export async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
