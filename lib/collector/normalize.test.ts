import assert from "node:assert/strict";
import test from "node:test";

import { canonicalBase } from "./aliases";
import { cronAuthorized } from "./auth";
import { PriceBook } from "./pricing";

test("multiplier prefixes map onto the underlying token", () => {
  assert.equal(canonicalBase("1000PEPE"), "PEPE");
  assert.equal(canonicalBase("1000shib"), "SHIB");
  assert.equal(canonicalBase("1K_SHIB"), "SHIB");
  assert.equal(canonicalBase("1M_PEPE"), "PEPE");
  assert.equal(canonicalBase("100K_FLOKI"), "FLOKI");
  assert.equal(canonicalBase("1B_BABYDOGE"), "BABYDOGE");
  assert.equal(canonicalBase("1MBABYDOGE"), "BABYDOGE");
  assert.equal(canonicalBase("1000000MOG"), "MOG");
  assert.equal(canonicalBase("1000SATS"), "SATS");
});

test("plain tickers stay as themselves", () => {
  assert.equal(canonicalBase("1INCH"), "1INCH");
  assert.equal(canonicalBase("0G"), "0G");
  assert.equal(canonicalBase("btc"), "BTC");
  assert.equal(canonicalBase("PEPE"), "PEPE");
  assert.equal(canonicalBase(""), "");
});

test("stables and rial or toman quotes convert to USD", () => {
  const book = new PriceBook();
  book.setRialRate(2_673_000, "test");
  book.setTomanRate(267_300, "test");
  assert.equal(book.toUsd("USDT", 1250), 1250);
  assert.ok(Math.abs((book.toUsd("RLS", 2_673_000) ?? 0) - 1) < 1e-9);
  assert.ok(Math.abs((book.toUsd("IRT", 267_300) ?? 0) - 1) < 1e-9);
  assert.ok(Math.abs((book.toUsd("TMN", 267_300) ?? 0) - 1) < 1e-9);
  assert.equal(book.toUsd("USDT", null), null);
  assert.equal(book.toUsd("ZZZ", 10), null);
});

test("USDT pairs price the base and the quote", () => {
  const book = new PriceBook();
  book.absorbUsdtPair("BTCUSDT", 80_000);
  book.absorbUsdtPair("USDTTRY", 40);
  assert.equal(book.toUsd("BTC", 2), 160_000);
  assert.equal(book.toUsd("TRY", 40), 1);
});

test("cron route accepts only the bearer secret", () => {
  const previous = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  assert.equal(cronAuthorized(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer secret" } })), false);

  process.env.CRON_SECRET = "desk-secret";
  assert.equal(cronAuthorized(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer desk-secret" } })), true);
  assert.equal(cronAuthorized(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer other" } })), false);
  assert.equal(cronAuthorized(new Request("http://localhost/api/cron", { headers: { authorization: "Bearer desk-secret-extra" } })), false);
  assert.equal(cronAuthorized(new Request("http://localhost/api/cron")), false);

  if (previous === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previous;
});
