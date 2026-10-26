import { getJson, messageOf } from "../collector/http";
import { chainProfile, RANGO_API_BASE, RANGO_API_KEY } from "./chains";
import { kyberDexes, pickDexPairs, priceImpactPct, scaleAmount, type DexPair } from "./text";

export type RangoToken = { blockchain: string; address: string; symbol: string };

export type RangoBook = { tokens: RangoToken[]; error: string };

export function tidySourceError(value: string): string {
  const text = value.replace(/apiKey=[^&\s]+/gi, "apiKey=…");
  const status = text.match(/HTTP (\d+)/);
  if (/<!doctype|<html|cloudflare/i.test(text)) {
    return status ? `HTTP ${status[1]} from the source` : "source returned HTML instead of JSON";
  }
  return text.slice(0, 180);
}

function publicError(error: unknown): string {
  return tidySourceError(messageOf(error));
}

export async function fetchRangoBook(): Promise<RangoBook> {
  try {
    const payload = await getJson(
      `${RANGO_API_BASE}/basic/meta`,
      { apiKey: RANGO_API_KEY },
      20_000,
    );
    const tokens = (payload as { tokens?: unknown }).tokens;
    if (!Array.isArray(tokens)) return { tokens: [], error: "rango meta has no tokens list" };
    const rows: RangoToken[] = [];
    for (const value of tokens) {
      if (!value || typeof value !== "object") continue;
      const row = value as { blockchain?: unknown; address?: unknown; symbol?: unknown };
      const blockchain = String(row.blockchain ?? "").trim();
      const symbol = String(row.symbol ?? "").trim();
      if (!blockchain || !symbol) continue;
      const address = row.address == null ? "" : String(row.address).trim();
      rows.push({ blockchain, address, symbol });
    }
    return { tokens: rows, error: "" };
  } catch (error) {
    return { tokens: [], error: publicError(error) };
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

export async function quoteRango(from: RangoToken, to: RangoToken): Promise<{ route: string; error: string }> {
  const fromId = from.address ? `${from.blockchain}.${from.symbol}--${from.address}` : `${from.blockchain}.${from.symbol}`;
  const toId = to.address ? `${to.blockchain}.${to.symbol}--${to.address}` : `${to.blockchain}.${to.symbol}`;
  try {
    const payload = (await getJson(
      `${RANGO_API_BASE}/basic/quote`,
      { apiKey: RANGO_API_KEY, from: fromId, to: toId, amount: "1", slippage: "1" },
      15_000,
    )) as { resultType?: string; error?: unknown };
    const result = String(payload.resultType ?? "");
    if (result === "OK" || result === "HIGH_IMPACT") return { route: "yes", error: "" };
    if (result === "NO_ROUTE") return { route: "no", error: "" };
    const reason = payload.error == null ? result || "quote returned no resultType" : String(payload.error);
    return { route: "", error: reason.slice(0, 160) };
  } catch (error) {
    return { route: "", error: publicError(error) };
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