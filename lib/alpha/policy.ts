import { canonicalNetwork } from "../../listing-cli/networks";
import { nativeQuoteForChain } from "./native-quote";
import { add, compare, decimal, decimalText, subtract, type Fraction } from "./quote-math";

/** Operational Alpha support, deliberately separate from collector/router capabilities. */
export const ALPHA_NETWORKS = ["ethereum", "bsc", "base"] as const;
export const ALPHA_NOTIONAL_USD = 1000;
export const ALPHA_MAX_IMPACT_PCT = 3;
export const ALPHA_QUOTE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
export const ALPHA_NOTIONAL_TOLERANCE_USD = 1;

export function alphaNetworkSupported(chain: string): boolean {
  return (ALPHA_NETWORKS as readonly string[]).includes(canonicalNetwork(chain));
}

export function alphaNotionalValid(value: unknown): boolean {
  const usd = decimal(value);
  return Boolean(usd && compare(usd, decimal(ALPHA_NOTIONAL_USD - ALPHA_NOTIONAL_TOLERANCE_USD)!) >= 0 &&
    compare(usd, decimal(ALPHA_NOTIONAL_USD + ALPHA_NOTIONAL_TOLERANCE_USD)!) <= 0);
}

export type RangoTradeQuote = {
  inputAmount: string;
  inputUsd: string;
  outputAmount: string;
  outputUsd: string;
  deductedFeeUsd: string;
  feeUsd: string | null;
  impactPct: string;
  resultType: "OK" | "HIGH_IMPACT";
  checkedAt: string;
};

export type RangoAssessment = {
  version: 1;
  chainId: string;
  contractAddress: string;
  quoteSymbol: string;
  notionalUsd: 1000;
  buy: RangoTradeQuote | null;
  sell: RangoTradeQuote | null;
  prices?: { tokenUsd: string; quoteUsd: string; tokenDecimals: number; checkedAt: string } | null;
};

export function impactFraction(quote: Pick<RangoTradeQuote, "inputUsd" | "outputUsd" | "deductedFeeUsd">): Fraction | null {
  const input = decimal(quote.inputUsd), output = decimal(quote.outputUsd), fees = decimal(quote.deductedFeeUsd);
  if (!input || input.n <= BigInt(0) || !output || output.n <= BigInt(0) || !fees || fees.n < BigInt(0)) return null;
  // Matches Rango's getPriceImpact/getPercentageChange: USD output versus USD input.
  // Output-deducted fees are already reflected in output; wallet-paid gas stays separate.
  const loss = subtract(input, output);
  return { n: loss.n * input.d * BigInt(100), d: loss.d * input.n };
}

export function impactText(quote: Pick<RangoTradeQuote, "inputUsd" | "outputUsd" | "deductedFeeUsd">): string | null {
  const impact = impactFraction(quote);
  return impact ? decimalText(impact) : null;
}

function validTrade(value: unknown): value is RangoTradeQuote {
  if (!value || typeof value !== "object") return false;
  const trade = value as RangoTradeQuote;
  return [trade.inputAmount, trade.inputUsd, trade.outputAmount, trade.outputUsd, trade.deductedFeeUsd, trade.impactPct]
    .every(v => typeof v === "string" && decimal(v) != null) &&
    (trade.feeUsd === null || (typeof trade.feeUsd === "string" && decimal(trade.feeUsd) != null)) &&
    ["OK", "HIGH_IMPACT"].includes(trade.resultType) && typeof trade.checkedAt === "string";
}

export function readRangoAssessment(value: unknown): RangoAssessment | null {
  if (!value || typeof value !== "object") return null;
  const quote = value as RangoAssessment;
  if (quote.version !== 1 || quote.notionalUsd !== ALPHA_NOTIONAL_USD || typeof quote.chainId !== "string" ||
      typeof quote.contractAddress !== "string" || typeof quote.quoteSymbol !== "string" ||
      !(quote.buy === null || validTrade(quote.buy)) || !(quote.sell === null || validTrade(quote.sell))) return null;
  return quote;
}

export function rangoAssessmentReasons(chain: string, address: string, raw: unknown, now = Date.now()): string[] {
  const quote = readRangoAssessment(raw);
  if (!quote) return ["$1,000 Rango buy and sell checks required"];
  const chainId = canonicalNetwork(chain);
  if (quote.chainId !== chainId || quote.contractAddress.toLowerCase() !== address.trim().toLowerCase() ||
      quote.quoteSymbol !== nativeQuoteForChain(chainId)) return ["Rango quote does not match this contract, network, and market quote"];
  const reasons: string[] = [];
  for (const side of ["buy", "sell"] as const) {
    const trade = quote[side];
    if (!trade) { reasons.push(`$1,000 Rango ${side} quote missing`); continue; }
    const at = Date.parse(trade.checkedAt);
    if (!Number.isFinite(at) || at > now + 60_000 || at < now - ALPHA_QUOTE_MAX_AGE_MS) reasons.push(`Rango ${side} quote expired; recheck`);
    if (!alphaNotionalValid(trade.inputUsd)) reasons.push(`Rango ${side} quote was not sized to $1,000`);
    const impact = impactFraction(trade);
    if (!impact || decimal(trade.inputAmount)!.n <= BigInt(0) || decimal(trade.outputAmount)!.n <= BigInt(0)) reasons.push(`Rango ${side} price impact unavailable`);
    else if (trade.resultType === "HIGH_IMPACT" || compare(impact, decimal(ALPHA_MAX_IMPACT_PCT)!) > 0) reasons.push(`Rango ${side} price impact exceeds 3%`);
  }
  return reasons;
}

export function worstImpact(assessment: RangoAssessment | null | undefined): Fraction | null {
  if (!assessment?.buy || !assessment.sell) return null;
  const buy = impactFraction(assessment.buy), sell = impactFraction(assessment.sell);
  return buy && sell ? (compare(buy, sell) >= 0 ? buy : sell) : null;
}

export function totalQuoteFees(assessment: RangoAssessment | null | undefined): number | null {
  if (!assessment?.buy?.feeUsd || !assessment.sell?.feeUsd) return null;
  const buy = decimal(assessment.buy.feeUsd), sell = decimal(assessment.sell.feeUsd);
  return buy && sell ? Number(decimalText(add(buy, sell))) : null;
}
