import { getJson, messageOf } from "../collector/http";
import { chainProfile, RANGO_API_BASE, rangoApiKey } from "./chains";
import { kyberDexes, pickDexPairs, priceImpactPct, scaleAmount, type DexPair } from "./text";
import { assetAddressKey } from "./reviewed-assets";
import { readGeckoLiquidity, supportsGeckoLiquidity } from "./geckoterminal";
import { canonicalNetwork } from "../../listing-cli/networks";
import { nativeQuoteForChain } from "./native-quote";
import { alphaNetworkSupported, alphaNotionalValid, ALPHA_NOTIONAL_USD, ALPHA_QUOTE_MAX_AGE_MS, impactText,
  type RangoAssessment, type RangoTradeQuote } from "./policy";
import { add, amountForUsd, compare, decimal, decimalText, usdValue } from "./quote-math";

export type RangoToken = { blockchain: string; address: string; symbol: string };

export type RangoBook = { tokens: RangoToken[]; error: string; retryAfterMs?: number };
export type RangoQuote = { route: string; error: string; retryAfterMs?: number; quote?: RangoAssessment | null };

export function rangoRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

class RangoHttpError extends Error {
  constructor(public status: number, public retryAfterMs?: number) {
    super(`HTTP ${status} from Rango`);
  }
}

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

async function rangoRequest(endpoint: string, body?: unknown, deadline = Infinity): Promise<Record<string, unknown>> {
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
    signal: AbortSignal.timeout(Math.max(1, Math.min(body === undefined ? 20_000 : 15_000, deadline - Date.now()))),
  });
  if (!response.ok) throw new RangoHttpError(response.status, rangoRetryAfter(response.headers.get("retry-after")));
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Rango returned invalid JSON structure");
  return payload as Record<string, unknown>;
}

export async function fetchRangoBook(deadline?: number): Promise<RangoBook> {
  try {
    // Compact metadata uses b/s/a rather than blockchain/symbol/address.
    // Centralized swappers remain disabled for the eligibility check.
    const payload = await rangoRequest("/meta/compact", undefined, deadline);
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
    return { tokens: [], error: rangoError(error),
      ...(error instanceof RangoHttpError && error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}) };
  }
}

function sameAddress(left: string, right: string): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return assetAddressKey(left) === assetAddressKey(right);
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

export async function quoteRango(from: RangoToken, to: RangoToken, deadline?: number): Promise<RangoQuote> {
  if (from.blockchain !== to.blockchain)
    return { route: "", error: "rango eligibility requires a same-chain quote" };
  try {
    const asset = (token: RangoToken) => ({ ...token, address: token.address || null });
    const payload = await rangoRequest("/routing/bests", {
      from: asset(from), to: asset(to), amount: "1", slippage: "1.0",
      blockchains: [from.blockchain], enableCentralizedSwappers: false,
    }, deadline);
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
    return { route: "", error: rangoError(error),
      ...(error instanceof RangoHttpError && error.status === 429 && error.retryAfterMs !== undefined
        ? { retryAfterMs: error.retryAfterMs } : {}) };
  }
}

type PricedRangoQuote = RangoQuote & { trade?: RangoTradeQuote; fromPrice?: string; toPrice?: string; fromDecimals?: number };

/** Read-only route preview. Validate the entire route before trusting any price or amount. */
async function pricedRangoQuote(from: RangoToken, to: RangoToken, amount: string, deadline: number): Promise<PricedRangoQuote> {
  if (Date.now() >= deadline - 1000) return { route: "", error: "skipped rango quote to stay inside the batch" };
  try {
    const asset = (token: RangoToken) => ({ ...token, address: token.address || null });
    const payload = await rangoRequest("/routing/bests", {
      from: asset(from), to: asset(to), amount, slippage: "1.0",
      blockchains: [from.blockchain], enableCentralizedSwappers: false,
    }, deadline);
    if (payload.error || payload.errorCode) return { route: "", error: tidySourceError(String(payload.error || payload.errorCode)) };
    if (!Array.isArray(payload.results) || !matchesRangoAsset(payload.from, from) || !matchesRangoAsset(payload.to, to)) {
      return { route: "", error: "rango response is malformed or quotes different assets" };
    }
    const requested = decimal(amount)!;
    if (!decimal(payload.requestAmount) || compare(decimal(payload.requestAmount)!, requested) !== 0) {
      return { route: "", error: "rango response does not confirm the requested input amount" };
    }
    const candidates: PricedRangoQuote[] = [];
    let confirmedRoute = false;
    for (const raw of payload.results) {
      if (!raw || typeof raw !== "object") continue;
      const result = raw as Record<string, unknown>;
      if (result.resultType !== "OK" && result.resultType !== "HIGH_IMPACT") continue;
      const output = decimal(result.outputAmount);
      if (!output || output.n <= BigInt(0) || !Array.isArray(result.swaps) || !result.swaps.length) continue;
      const swaps = result.swaps as Record<string, unknown>[];
      const valid = swaps.every((swap, index) => {
        if (!swap || typeof swap !== "object" || !swap.from || !swap.to) return false;
        const a = swap.from as RangoToken, b = swap.to as RangoToken;
        return a.blockchain === from.blockchain && b.blockchain === from.blockchain &&
          (swap.swapperType === "DEX" || swap.swapperType === "AGGREGATOR") &&
          (index !== 0 || matchesRangoAsset(a, from)) &&
          (index !== swaps.length - 1 || matchesRangoAsset(b, to)) &&
          (index === 0 || matchesRangoAsset(swaps[index - 1]!.to, { ...a, address: a.address ?? "" }));
      });
      if (!valid) continue;
      const first = swaps[0]!, last = swaps[swaps.length - 1]!;
      if (!decimal(first.fromAmount) || compare(decimal(first.fromAmount)!, requested) !== 0 ||
          !decimal(last.toAmount) || compare(decimal(last.toAmount)!, output) !== 0) continue;
      confirmedRoute = true;
      const source = first.from as Record<string, unknown>, destination = last.to as Record<string, unknown>;
      const inputUsd = usdValue(amount, source.usdPrice), outputUsd = usdValue(result.outputAmount, destination.usdPrice);
      if (!inputUsd || !outputUsd) continue;
      let totalFees = decimal(0)!, deductedFees = decimal(0)!, feesKnown = true;
      for (const swap of swaps) {
        if (!Array.isArray(swap.fee)) { feesKnown = false; continue; }
        for (const rawFee of swap.fee) {
          if (!rawFee || typeof rawFee !== "object") { feesKnown = false; continue; }
          const fee = rawFee as Record<string, unknown>;
          const amount = decimal(fee.amount), price = decimal(fee.price);
          if (amount?.n === BigInt(0)) continue;
          const value = usdValue(fee.amount, fee.price);
          if (!amount || amount.n < BigInt(0) || !price || price.n <= BigInt(0) || !value) { feesKnown = false; continue; }
          totalFees = add(totalFees, decimal(value)!);
          if (fee.expenseType === "DECREASE_FROM_OUTPUT") deductedFees = add(deductedFees, decimal(value)!);
        }
      }
      const basis = { inputUsd, outputUsd, deductedFeeUsd: decimalText(deductedFees) };
      const impact = impactText(basis);
      if (impact === null) continue;
      candidates.push({ route: "yes", error: "", fromPrice: String(source.usdPrice), toPrice: String(destination.usdPrice),
        fromDecimals: typeof source.decimals === "number" ? source.decimals : undefined,
        trade: { ...basis, inputAmount: amount, outputAmount: String(result.outputAmount),
          feeUsd: feesKnown ? decimalText(totalFees) : null, impactPct: impact,
          resultType: result.resultType, checkedAt: new Date().toISOString() } });
    }
    // Rango can return multiple routes; compare exact output amounts, not response order.
    candidates.sort((a, b) => -compare(decimal(a.trade!.outputAmount)!, decimal(b.trade!.outputAmount)!));
    if (candidates[0]) return candidates[0];
    if (confirmedRoute) return { route: "yes", error: "Rango USD prices are unavailable; $1,000 price impact is unknown" };
    if (!payload.results.length && !payload.processingLimitReached) return { route: "no", error: "" };
    return { route: "", error: "rango returned no confirmed same-chain route" };
  } catch (error) {
    return { route: "", error: rangoError(error), ...(error instanceof RangoHttpError && error.retryAfterMs !== undefined
      ? { retryAfterMs: error.retryAfterMs } : {}) };
  }
}

/** Metadata is discovery only. Every Alpha market needs separately sized native-quote buy/sell evidence. */
export async function checkRangoContract(chain: string, address: string, symbol: string, book: RangoBook,
  deadline = Date.now() + 45_000, decimals: number | null = null, previous?: RangoAssessment | null,
): Promise<RangoQuote & { supported: string }> {
  if (!alphaNetworkSupported(chain)) return { supported: "", route: "", error: "network is not supported by Nobitex Alpha" };
  const profile = chainProfile(chain)!;
  const chainId = canonicalNetwork(chain), quoteSymbol = nativeQuoteForChain(chainId)!;
  const quote: RangoAssessment = { version: 1, chainId, contractAddress: address, quoteSymbol, notionalUsd: ALPHA_NOTIONAL_USD, buy: null, sell: null, prices: null };
  const result = (reading: RangoQuote) => ({ ...reading, supported: reading.route === "yes" || listed ? "yes" : reading.route === "no" ? "no" : "", quote });
  const listed = findRangoToken(book.tokens, profile.rango!, address);
  const token = listed ?? { blockchain: profile.rango!, address, symbol };
  const native = book.tokens.find(t => t.blockchain === profile.rango && !t.address && t.symbol === quoteSymbol);
  if (!native || !address) return result({ route: "", error: book.error || "Rango metadata has no native quote for this Alpha market" });
  const fresh = (at: string) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= Date.now() - ALPHA_QUOTE_MAX_AGE_MS && Date.parse(at) <= Date.now() + 60_000;
  if (previous?.chainId === chainId && sameAddress(previous.contractAddress, address) && previous.quoteSymbol === quoteSymbol &&
      previous.prices && fresh(previous.prices.checkedAt) && decimal(previous.prices.tokenUsd)?.n && decimal(previous.prices.quoteUsd)?.n) {
    quote.prices = previous.prices;
    quote.buy = previous.buy && fresh(previous.buy.checkedAt) && alphaNotionalValid(previous.buy.inputUsd) ? previous.buy : null;
    quote.sell = previous.sell && fresh(previous.sell.checkedAt) && alphaNotionalValid(previous.sell.inputUsd) ? previous.sell : null;
  }
  if (!quote.prices) {
    const discovery = await pricedRangoQuote(token, native, "1", deadline);
    if (!discovery.trade || !discovery.fromPrice || !discovery.toPrice) return result(discovery);
    const precision = decimals ?? discovery.fromDecimals;
    if (precision == null || !Number.isInteger(precision) || precision < 0 || precision > 36) return result({ route: "yes", error: "Rango token decimals unavailable; $1,000 quote cannot be sized" });
    quote.prices = { tokenUsd: discovery.fromPrice, quoteUsd: discovery.toPrice, tokenDecimals: precision, checkedAt: discovery.trade.checkedAt };
  }
  for (const side of ["buy", "sell"] as const) {
    if (quote[side]) continue;
    const input = side === "buy" ? native : token, output = side === "buy" ? token : native;
    const amount = amountForUsd(side === "buy" ? quote.prices.quoteUsd : quote.prices.tokenUsd,
      side === "buy" ? 18 : quote.prices.tokenDecimals, ALPHA_NOTIONAL_USD);
    if (!amount) return result({ route: "yes", error: `Rango ${side} amount cannot be sized to $1,000 at this token precision` });
    await pause(1500);
    let reading = await pricedRangoQuote(input, output, amount, deadline);
    if (reading.trade && !alphaNotionalValid(reading.trade.inputUsd) && reading.fromPrice) {
      // Prices can move between discovery and the sized quote. Correct once using this response's price.
      const corrected = amountForUsd(reading.fromPrice, side === "buy" ? 18 : quote.prices.tokenDecimals, ALPHA_NOTIONAL_USD);
      if (corrected && corrected !== amount) {
        await pause(1500);
        reading = await pricedRangoQuote(input, output, corrected, deadline);
      }
    }
    if (reading.trade) quote[side] = reading.trade;
    else return result({ route: reading.route, error: reading.error || `Rango has no $1,000 ${side} route`, retryAfterMs: reading.retryAfterMs });
  }
  return result({ route: "yes", error: "" });
}

export type KyberQuote = { route: string; impact: string; dexes: string; error: string };

type RouteSummary = {
  amountInUsd?: unknown;
  amountOutUsd?: unknown;
  route?: unknown;
};

async function kyberRoutes(chain: string, tokenIn: string, tokenOut: string, amountIn: string, deadline: number): Promise<RouteSummary | null> {
  const target = new URL(`https://aggregator-api.kyberswap.com/${chain}/api/v1/routes`);
  target.searchParams.set("tokenIn", tokenIn);
  target.searchParams.set("tokenOut", tokenOut);
  target.searchParams.set("amountIn", amountIn);
  const response = await fetch(target, {
    headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "application/json", "x-client-id": "listing-desk" },
    signal: AbortSignal.timeout(Math.max(1, Math.min(12_000, deadline - Date.now()))),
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
  if (Date.now() >= deadline) return { route: "", impact: "", dexes: "", error: "skipped kyber quote to stay inside the batch" };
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
    const first = await kyberRoutes(profile.kyber, address, usdt, one.toString(), deadline);
    if (!first) return { route: "no", impact: "", dexes: "", error: "" };
    const usd = Number(first.amountInUsd);
    let summary = first;
    let sized = Number.isFinite(usd) && usd >= 500 && usd <= 2000;
    if (!sized && Number.isFinite(usd) && usd > 0 && Date.now() < deadline - 4_000) {
      const amount = scaleAmount(one, usd, 1000);
      if (amount) {
        const second = await kyberRoutes(profile.kyber, address, usdt, amount.toString(), deadline);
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
  source?: "dexscreener" | "geckoterminal";
  primary?: DexReading;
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
    const payload = await getJson(`https://api.dexscreener.com/token-pairs/v1/${profile.dex}/${encodeURIComponent(address)}`, undefined, 6_000);
    if (!Array.isArray(payload)) throw new Error("DexScreener returned invalid pool data");
    const pairs = payload as DexPair[];
    const picked = pickDexPairs(pairs, profile.dex, address);
    return {
      source: "dexscreener",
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

export async function readLiquidity(chain: string, address: string, primary?: DexReading): Promise<DexReading> {
  primary ??= await readDexscreener(chain, address);
  if (primary.liquidity.trim() && Number.isFinite(Number(primary.liquidity))) return primary;
  if (!supportsGeckoLiquidity(chain, address)) return primary;
  // Persist both attempts, including empty/error responses, so older provider data cannot win later.
  const missing: DexReading = { ...primary, primary, source: "geckoterminal", pairs: "", topUrl: "", topDex: "",
    volume: "", created: "", capped: false, error: "GeckoTerminal returned no verified pools" };
  try {
    const fallback = await readGeckoLiquidity(chain, address);
    return fallback ? { ...fallback, primary } : missing;
  } catch (error) { return { ...missing, error: [primary.error, `GeckoTerminal: ${publicError(error)}`].filter(Boolean).join("; ") }; }
}

export async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
