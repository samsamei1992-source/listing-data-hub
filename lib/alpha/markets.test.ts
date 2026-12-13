import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { checkRangoContract, fetchRangoBook, quoteRango, rangoRetryAfter, type RangoToken } from "./markets";
import { rangoAssessmentReasons } from "./policy";
import { quotedMarket } from "./test-helpers";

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

const native: RangoToken = { blockchain: "ETH", symbol: "ETH", address: "" };
function pricedResponse(body: Record<string, unknown>, impact = 1) {
  const input = body.from as RangoToken, output = body.to as RangoToken;
  const inputPrice = input.address ? 1 : 2000, outputPrice = output.address ? 1 : 2000;
  const amount = String(Number(body.amount) * inputPrice / outputPrice * (1 - impact / 100));
  const source = { ...input, decimals: 18, usdPrice: inputPrice }, destination = { ...output, decimals: 18, usdPrice: outputPrice };
  return { from: input, to: output, requestAmount: body.amount,
    results: [{ resultType: "OK", outputAmount: amount, swaps: [{ swapperType: "DEX", from: source, to: destination,
      fromAmount: body.amount, toAmount: amount, fee: [] }] }] };
}

test("a newly listed exact contract can confirm a route before Rango's catalog includes it", async t => {
  const amounts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.ok(body.from.address === "0xnew" || body.to.address === "0xnew");
    assert.equal(body.from.address ? body.to.address : body.from.address, null, "use the actual native-quote Alpha market");
    amounts.push(body.amount);
    return Response.json(pricedResponse(body));
  });
  const reading = await checkRangoContract("Ethereum", "0xnew", "NEW", { error: "", tokens: [native] });
  assert.equal(reading.route, "yes");
  assert.equal(reading.supported, "yes");
  assert.deepEqual(amounts, ["1", "0.5", "1000"]);
  assert.deepEqual(rangoAssessmentReasons("ethereum", "0xnew", reading.quote), []);
});

test("a rate limit preserves a completed buy quote and the next attempt resumes at sell", async t => {
  const prior = quotedMarket("ethereum", "0x123");
  prior.sell = null;
  let limited = true;
  const amounts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.from.address, "0x123", "resume the sell instead of restarting discovery or buy");
    amounts.push(body.amount);
    return limited ? new Response("limited", { status: 429, headers: { "Retry-After": "7" } }) : Response.json(pricedResponse(body));
  });
  const first = await checkRangoContract("Ethereum", "0x123", "TOKEN", { tokens: [native], error: "" }, undefined, 18, prior);
  assert.equal(first.retryAfterMs, 7000);
  assert.equal(first.quote?.buy, prior.buy);
  assert.equal(first.quote?.sell, null);
  limited = false;
  const second = await checkRangoContract("Ethereum", "0x123", "TOKEN", { tokens: [native], error: "" }, undefined, 18, first.quote);
  assert.deepEqual(amounts, ["1000", "1000"]);
  assert.deepEqual(rangoAssessmentReasons("ethereum", "0x123", second.quote), []);
});

test("unsupported Alpha networks issue no requests even if the router supports them", async t => {
  const transport = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  for (const chain of ["Solana", "Avalanche", "Arbitrum"]) {
    const reading = await checkRangoContract(chain, "0x123", "TOKEN", { tokens: [native], error: "" });
    assert.match(reading.error, /not supported by Nobitex Alpha/);
  }
  assert.equal(transport.mock.callCount(), 0);
});

test("a price move after discovery is resized to $1,000 using the new quoted price", async t => {
  const prior = quotedMarket("ethereum", "0x123");
  prior.buy = null;
  const nativeInputs: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    nativeInputs.push(body.amount);
    const payload = pricedResponse(body);
    const swap = payload.results[0]!.swaps[0]!;
    swap.from.usdPrice = 2010;
    const output = String(Number(body.amount) * 2010 * 0.99);
    payload.results[0]!.outputAmount = output;
    swap.toAmount = output;
    return Response.json(payload);
  });
  const reading = await checkRangoContract("Ethereum", "0x123", "TOKEN", { tokens: [native], error: "" }, undefined, 18, prior);
  assert.equal(nativeInputs.length, 2);
  assert.equal(nativeInputs[0], "0.5");
  assert.deepEqual(rangoAssessmentReasons("ethereum", "0x123", reading.quote), []);
});

test("wrong amounts, missing USD prices and bridge routes cannot produce passing sized evidence", async t => {
  let mode = "amount";
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const payload = pricedResponse(body);
    if (mode === "amount") payload.requestAmount = "2";
    if (mode === "price") (payload.results[0]!.swaps[0]!.from as { usdPrice: unknown }).usdPrice = null;
    if (mode === "bridge") payload.results[0]!.swaps[0]!.swapperType = "BRIDGE";
    return Response.json(payload);
  });
  for (mode of ["amount", "price", "bridge"]) {
    const reading = await checkRangoContract("Ethereum", "0x123", "TOKEN", { tokens: [native], error: "" });
    assert.ok(rangoAssessmentReasons("ethereum", "0x123", reading.quote).length, mode);
    assert.equal(reading.quote?.buy, null);
    assert.equal(reading.quote?.sell, null);
  }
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
