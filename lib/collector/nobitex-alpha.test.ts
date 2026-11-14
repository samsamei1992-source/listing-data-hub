import assert from "node:assert/strict";
import test from "node:test";
import { parseNobitexAlpha } from "./nobitex-alpha";
import { marketsFor } from "../columns";
import { chainByDisplay, labelSource } from "../../scripts/migrate-v3/rules";

const when = new Date("2026-11-14T06:30:00Z");
function fixture() {
  return { status: "ok", hasNext: false, result: [{ network: "ETH", markets: [{
    marketId: 7, baseCurrencySymbol: "gno", quoteCurrencySymbol: "eth",
    baseContractAddress: `0x${"a".repeat(40)}`, status: "available",
    priceUpdatedAt: "2020-01-01T00:00:00Z", baseUsdPrice: "95.8", minBaseAmount: "0.1",
  }] }] };
}

test("imports Alpha listings, contract identity, and capture date without inventing volume or launch dates", () => {
  const { rows, contracts } = parseNobitexAlpha(fixture(), when);
  assert.equal(rows[0].exchange, "Nobitex");
  assert.equal(rows[0].market, "alpha");
  assert.equal(rows[0].symbol, "7");
  assert.equal(rows[0].base, "GNO");
  assert.equal(rows[0].quote, "ETH");
  assert.equal(rows[0].seenOn, "2026-11-14");
  assert.equal(rows[0].listingDate, null);
  assert.equal(rows[0].volumeQuote, null);
  assert.equal(contracts[0].chain, "Ethereum");
  assert.equal(contracts[0].source, "nobitex-alpha-options");
  assert.ok(marketsFor("Nobitex").includes("alpha"));
  assert.equal(labelSource("Nobitex Alpha options"), "nobitex-alpha-options");
});

test("keeps separate markets for the same ticker across networks and quote currencies", () => {
  const payload = fixture();
  payload.result.push({ network: "ROBINHOOD", markets: [{ ...payload.result[0].markets[0], marketId: 76 }] });
  const { rows, contracts } = parseNobitexAlpha(payload, when);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].symbol, rows[1].symbol);
  assert.equal(chainByDisplay(contracts[1].chain)?.id, "robinhood");
});

test("rejects failed, paginated, empty, malformed, and duplicate snapshots", () => {
  for (const payload of [
    { ...fixture(), status: "error" }, { ...fixture(), hasNext: true },
    { ...fixture(), hasNext: undefined }, { ...fixture(), result: [] },
    { ...fixture(), result: [{ network: "ETH", markets: [] }] },
    { ...fixture(), result: [{ network: "UNKNOWN", markets: fixture().result[0].markets }] },
    { ...fixture(), result: [fixture().result[0], fixture().result[0]] },
  ]) assert.throws(() => parseNobitexAlpha(payload, when));
  const duplicate = fixture();
  duplicate.result[0].markets.push(duplicate.result[0].markets[0]);
  assert.throws(() => parseNobitexAlpha(duplicate, when), /Duplicate marketId/);
  const bad = fixture();
  bad.result[0].markets[0].baseContractAddress = "not-an-address";
  assert.throws(() => parseNobitexAlpha(bad, when));
});

test("temporary unavailability is still listing evidence", () => {
  const payload = fixture();
  payload.result[0].markets[0].status = "unavailable";
  assert.equal(parseNobitexAlpha(payload, when).rows.length, 1);
});

test("preserves non-Latin tickers published by Nobitex", () => {
  const payload = fixture();
  payload.result[0].markets[0].baseCurrencySymbol = "币安人生";
  assert.equal(parseNobitexAlpha(payload, when).rows[0].base, "币安人生");
});
