import assert from "node:assert/strict";
import test from "node:test";
import { fetchBinanceAlphaCatalog } from "./binance-alpha";

test("Binance catalog falls back when the primary host fails", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async input => {
    calls.push(String(input));
    if (new URL(String(input)).hostname === "www.binance.com") throw new Error("unavailable");
    return Response.json({ code: "000000", data: [{ symbol: "TOKEN", contractAddress: "0xabc" }] });
  });
  const catalog = await fetchBinanceAlphaCatalog();
  assert.equal(catalog.rows.length, 1);
  assert.equal(new URL(catalog.sourceUrl).hostname, "www.binance.info");
  assert.equal(calls.length, 2);
});

test("an empty or failed catalog cannot replace the previous Binance snapshot", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: "000000", data: [] }));
  await assert.rejects(fetchBinanceAlphaCatalog, /empty catalog/);
});
