import { nativeQuoteForChain } from "./native-quote";
import type { RangoAssessment, RangoTradeQuote } from "./policy";

/** Representative native-quote evidence for readiness/export tests, independent of the quote calculator. */
export function quotedMarket(chainId: string, address: string, buyImpact = 1, sellImpact = 1, at = new Date().toISOString()): RangoAssessment {
  const trade = (side: "buy" | "sell", impact: number): RangoTradeQuote => ({
    inputAmount: side === "buy" ? "0.5" : "1000", inputUsd: "1000",
    outputAmount: side === "buy" ? String(1000 - 10 * impact) : String((1000 - 10 * impact) / 2000),
    outputUsd: String(1000 - 10 * impact), deductedFeeUsd: "0", feeUsd: "1",
    impactPct: String(impact), resultType: "OK", checkedAt: at,
  });
  return { version: 1, chainId, contractAddress: address, quoteSymbol: nativeQuoteForChain(chainId) ?? "UNKNOWN",
    notionalUsd: 1000, buy: trade("buy", buyImpact), sell: trade("sell", sellImpact),
    prices: { tokenUsd: "1", quoteUsd: "2000", tokenDecimals: 18, checkedAt: at } };
}
