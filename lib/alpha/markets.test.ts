import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { checkRangoContract, fetchRangoBook, quoteRango, rangoRetryAfter, type RangoToken } from "./markets";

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

test("a newly listed exact contract can confirm a route before Rango's catalog includes it", async t => {
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.from.address, "0xnew");
    assert.equal(body.to.address, "0xdac17f958d2ee523a2206206994597c13d831ec7");
    return Response.json({ from: body.from, to: body.to, results: [{ resultType: "OK", outputAmount: "1", swaps: [{ from: body.from, to: body.to }] }] });
  });
  const reading = await checkRangoContract("Ethereum", "0xnew", "NEW", { error: "", tokens: [
    { blockchain: "ETH", address: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT" },
  ] });
  assert.equal(reading.route, "yes");
  assert.equal(reading.supported, "yes");
});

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

test("Rango preserves Retry-After without treating throttling as a missing route", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("slow down", { status: 429, headers: { "Retry-After": "7" } }));
  const result = await quoteRango(from, to);
  assert.equal(result.route, "");
  assert.match(result.error, /429/);
  assert.equal(result.retryAfterMs, 7000);
});

test("Rango retry timing accepts seconds and HTTP dates", () => {
  const now = Date.parse("2026-11-16T01:00:00Z");
  assert.equal(rangoRetryAfter("2.5", now), 2500);
  assert.equal(rangoRetryAfter("Mon, 16 Nov 2026 01:01:00 GMT", now), 60000);
  assert.equal(rangoRetryAfter("Mon, 16 Nov 2026 00:59:00 GMT", now), 0);
  assert.equal(rangoRetryAfter(null, now), undefined);
  assert.equal(rangoRetryAfter("-1", now), undefined);
  assert.equal(rangoRetryAfter("invalid", now), undefined);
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
