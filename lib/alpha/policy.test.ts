import assert from "node:assert/strict";
import test from "node:test";
import { alphaNetworkSupported, rangoAssessmentReasons, ALPHA_QUOTE_MAX_AGE_MS } from "./policy";
import { amountForUsd, decimal, decimalText, usdValue } from "./quote-math";
import { quotedMarket } from "./test-helpers";

test("Alpha support is independent of the generic network readers and accepts aliases", () => {
  for (const chain of ["ETH", "ethereum", "BEP20", "BSC", "Base"]) assert.equal(alphaNetworkSupported(chain), true, chain);
  for (const chain of ["solana", "AVAX", "Arbitrum", "optimism", "polygon", "Robinhood", "", "unknown"]) assert.equal(alphaNetworkSupported(chain), false, chain);
});

test("both directions must satisfy 3%, with the exact boundary compared before display rounding", () => {
  const q = quotedMarket("ethereum", "0xabc", 3, 3);
  assert.deepEqual(rangoAssessmentReasons("Ethereum", "0xAbC", q), []);
  q.sell!.outputUsd = "969.999999999999999999999999999999";
  q.sell!.impactPct = "3.00";
  assert.match(rangoAssessmentReasons("Ethereum", "0xabc", q).join(";"), /sell price impact exceeds 3%/);
  q.sell = null;
  assert.match(rangoAssessmentReasons("Ethereum", "0xabc", q).join(";"), /sell quote missing/);
});

test("legacy, wrong-market, malformed, missing-price, incorrectly sized and expired quotes cannot pass", () => {
  const now = Date.now();
  assert.ok(rangoAssessmentReasons("ethereum", "0xabc", null, now).length);
  const wrong = quotedMarket("ethereum", "0xother");
  assert.match(rangoAssessmentReasons("ethereum", "0xabc", wrong, now).join(";"), /does not match/);
  const stableQuote = { ...quotedMarket("ethereum", "0xabc"), quoteSymbol: "USDT" };
  assert.match(rangoAssessmentReasons("ethereum", "0xabc", stableQuote, now).join(";"), /market quote/);
  const sized = quotedMarket("ethereum", "0xabc");
  sized.buy!.inputUsd = "500";
  assert.match(rangoAssessmentReasons("ethereum", "0xabc", sized, now).join(";"), /not sized/);
  sized.buy!.inputUsd = "";
  assert.ok(rangoAssessmentReasons("ethereum", "0xabc", sized, now).length);
  const old = quotedMarket("ethereum", "0xabc", 1, 1, new Date(now - ALPHA_QUOTE_MAX_AGE_MS - 1).toISOString());
  assert.match(rangoAssessmentReasons("ethereum", "0xabc", old, now).join(";"), /expired/);
  const high = quotedMarket("ethereum", "0xabc");
  high.buy!.resultType = "HIGH_IMPACT";
  assert.match(rangoAssessmentReasons("ethereum", "0xabc", high, now).join(";"), /exceeds/);
});

test("human amounts retain token precision without treating blank or invalid prices as zero", () => {
  assert.equal(amountForUsd("2000", 18, 1000), "0.5");
  assert.equal(amountForUsd("3", 6, 1000), "333.333333");
  assert.equal(amountForUsd("1500", 0, 1000), null);
  assert.equal(amountForUsd("", 18, 1000), null);
  assert.equal(amountForUsd("-1", 18, 1000), null);
  assert.equal(usdValue("0.5", "2000"), "1000");
  assert.equal(usdValue("1", null), null);
  assert.equal(decimalText(decimal("1e-18")!), "0.000000000000000001");
  assert.equal(decimal("Infinity"), null);
});
