import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { fetchRangoBook, quoteRango, type RangoToken } from "./markets";

const from: RangoToken = { blockchain: "ETH", symbol: "TOKEN", address: "0x123" };
const to: RangoToken = { blockchain: "ETH", symbol: "USDT", address: "0x456" };
const originalKey = process.env.RANGO_API_KEY;
beforeEach(() => { process.env.RANGO_API_KEY = "test-rango-key"; });
afterEach(() => {
  if (originalKey === undefined) delete process.env.RANGO_API_KEY;
  else process.env.RANGO_API_KEY = originalKey;
});
function routeResponse() {
  return { from, to, results: [{ resultType: "OK", outputAmount: "0.5", swaps: [{ from, to }] }], error: null };
}

test("compact metadata decodes chain, symbol and native/contract addresses", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/meta/compact");
    assert.equal(url.searchParams.get("apiKey"), "test-rango-key");
    return Response.json({ tokens: [{ b: "ETH", s: "ETH", a: null }, { b: "ETH", s: "TOKEN", a: "0x123" }, { s: "bad" }] });
  });
  assert.deepEqual(await fetchRangoBook(), {
    tokens: [{ blockchain: "ETH", symbol: "ETH", address: "" }, from], error: "",
  });
});

test("Main API quotes use POST, human amounts and same-chain restrictions", async (t) => {
  const calls: Array<{ url: URL; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url: new URL(String(input)), body });
    assert.equal(init.method, "POST");
    const response = routeResponse();
    response.from = body.from;
    response.to = body.to;
    response.results[0]!.swaps = [{ from: body.from, to: body.to }];
    return Response.json(response);
  });
  assert.deepEqual(await quoteRango(from, to), { route: "yes", error: "" });
  assert.equal(calls[0]!.url.pathname, "/routing/bests");
  assert.deepEqual(calls[0]!.body, {
    from, to, amount: "1", slippage: "1.0", blockchains: ["ETH"], enableCentralizedSwappers: false,
  });
  await quoteRango(from, { blockchain: "ETH", symbol: "ETH", address: "" });
  assert.equal((calls[1]!.body.to as Record<string, unknown>).address, null);
});

test("Rango access denied remains unknown for metadata and routes", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<!doctype html><title>Cloudflare</title>", { status: 403 }));
  assert.match((await fetchRangoBook()).error, /denied access.*403/);
  const quote = await quoteRango(from, to);
  assert.equal(quote.route, "");
  assert.match(quote.error, /route unknown/);
  assert.doesNotMatch(quote.error, /apiKey|doctype|Cloudflare/);
});

test("Rango distinguishes confirmed no-route from API errors and rate limits", async (t) => {
  let response = Response.json({ from, to, results: [], error: null });
  t.mock.method(globalThis, "fetch", async () => response);
  assert.deepEqual(await quoteRango(from, to), { route: "no", error: "" });
  response = Response.json({ from, to, results: [], error: "Invalid api key" });
  assert.match((await quoteRango(from, to)).error, /Invalid api key/);
  response = new Response("slow down", { status: 429 });
  assert.equal((await quoteRango(from, to)).route, "");
  response = Response.json({ from, to, results: [], processingLimitReached: true });
  assert.equal((await quoteRango(from, to)).route, "");
});

test("malformed, wrong-token and chain-hopping responses never confirm eligibility", async (t) => {
  let response: unknown = {};
  t.mock.method(globalThis, "fetch", async () => Response.json(response));
  assert.equal((await quoteRango(from, to)).route, "");
  response = { ...routeResponse(), from: { ...from, address: "0xwrong" } };
  assert.equal((await quoteRango(from, to)).route, "");
  response = { ...routeResponse(), results: [{ resultType: "OK", outputAmount: "1", swaps: [{ from, to: { ...to, blockchain: "BSC" } }] }] };
  assert.equal((await quoteRango(from, to)).route, "");
  response = { ...routeResponse(), results: [{ resultType: "OK", outputAmount: "1", swaps: [{ from: { ...from, address: "0xwrong" }, to }] }] };
  assert.equal((await quoteRango(from, to)).route, "");
  response = { ...routeResponse(), results: [{ resultType: "OK", outputAmount: "0", swaps: [{ from, to }] }] };
  assert.equal((await quoteRango(from, to)).route, "");
  response = { ...routeResponse(), results: [{ resultType: "HIGH_IMPACT", outputAmount: "1", swaps: [{ from, to }] }] };
  assert.equal((await quoteRango(from, to)).route, "yes");
});

test("cross-chain eligibility inputs send no requests", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  assert.equal((await quoteRango(from, { ...to, blockchain: "BSC" })).route, "");
  assert.equal(fetch.mock.callCount(), 0);
});

test("the website key works as the default without an environment variable", async (t) => {
  delete process.env.RANGO_API_KEY;
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    assert.equal(new URL(String(input)).searchParams.get("apiKey"), "4a624ab5-16ff-4f96-90b7-ab00ddfc342c");
    return Response.json({ tokens: [{ b: "ETH", s: "ETH", a: null }] });
  });
  assert.equal((await fetchRangoBook()).error, "");
});
