import assert from "node:assert/strict";
import test from "node:test";

import { uniqueTokensFromListings } from "./overview";

test("1000PEPE and PEPE on spot and futures are one token", () => {
  const rows = [
    { exchange: "Binance", market: "futures", assetId: "asset-pepe", ticker: "1000PEPE" },
    { exchange: "Binance", market: "spot", assetId: "asset-pepe", ticker: "PEPE" },
    { exchange: "Bybit", market: "spot", assetId: "asset-btc", ticker: "BTC" },
    { exchange: "Bybit", market: "futures", assetId: "asset-btc", ticker: "BTC" },
  ];
  const summary = uniqueTokensFromListings(rows);
  assert.equal(summary.exchanges.find((item) => item.exchange === "Binance")?.tokens, 1);
  assert.equal(summary.exchanges.find((item) => item.exchange === "Bybit")?.tokens, 1);
  const listed = (exchange: string, market: string) =>
    new Set(rows.filter((row) => row.exchange === exchange && row.market === market).map((row) => row.assetId)).size;
  assert.equal(listed("Binance", "spot"), 1);
  assert.equal(listed("Binance", "futures"), 1);
  assert.equal(summary.totalTokens, 2);
});

test("one asset on two exchanges counts once in the total", () => {
  const summary = uniqueTokensFromListings([
    { exchange: "Binance", market: "spot", assetId: "asset-btc", ticker: "BTC" },
    { exchange: "OKX", market: "futures", assetId: "asset-btc", ticker: "BTC" },
  ]);
  assert.equal(summary.exchanges.length, 2);
  assert.equal(summary.totalTokens, 1);
});
