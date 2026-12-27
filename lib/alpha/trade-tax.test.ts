import assert from "node:assert/strict";
import test from "node:test";
import { checkTradeTax, parseGoPlus, parseHoneypot, taxAssessmentReasons } from "./trade-tax";
import { assessBatchReadiness, REASON } from "./batch-readiness";
import { makePng } from "../../listing-cli/scripts/pnggen";
import { quotedMarket, zeroTax } from "./test-helpers";
import type { BundleTokenInput } from "./bundle";

const address = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";

function honeypotPayload(overrides: Record<string, unknown> = {}) {
  return {
    simulationSuccess: true,
    honeypotResult: { isHoneypot: false },
    simulationResult: { buyTax: 0, sellTax: 0, transferTax: 0 },
    chain: { id: "1" },
    ...overrides,
  };
}

function goplusPayload(overrides: Record<string, unknown> = {}) {
  return {
    code: 1,
    result: {
      [address.toLowerCase()]: { is_honeypot: "0", buy_tax: "0", sell_tax: "0", ...overrides },
    },
  };
}

function readyToken(tax = zeroTax("ethereum", address)): BundleTokenInput {
  return {
    canonical: "PEPE",
    exchangeName: "Pepe",
    faName: "پپه",
    faSymbol: "پی‌ای‌پی‌ای",
    ucid: 24478,
    png: makePng(256, 256),
    svg: null,
    contracts: [{
      chainId: "ethereum",
      chainName: "Ethereum",
      kind: "token",
      contractAddress: address,
      ambiguous: false,
      decimals: 18,
      rangoRoute: "yes",
      rangoQuote: quotedMarket("ethereum", address),
      liquidityUsd: 8000,
      liquiditySource: "dexscreener",
      taxCheck: tax,
    }],
  };
}

test("Honeypot.is parsing accepts a successful zero-tax simulation and a honeypot flag", () => {
  assert.deepEqual(parseHoneypot(honeypotPayload(), 1), {
    source: "honeypot", verified: true, isHoneypot: false, buyTax: 0, sellTax: 0, error: "",
  });
  assert.equal(parseHoneypot(honeypotPayload({ honeypotResult: { isHoneypot: true }, simulationSuccess: false, simulationResult: undefined }), 1)?.isHoneypot, true);
  assert.equal(parseHoneypot(honeypotPayload({ simulationSuccess: false }), 1), null);
  assert.equal(parseHoneypot(honeypotPayload({ chain: { id: "56" } }), 1), null);
  assert.equal(parseHoneypot({ simulationSuccess: true, honeypotResult: { isHoneypot: false } }, 1), null);
});

test("GoPlus parsing converts fractional taxes and requires honeypot plus tax fields", () => {
  assert.deepEqual(parseGoPlus(goplusPayload(), address), {
    source: "goplus", verified: true, isHoneypot: false, buyTax: 0, sellTax: 0, error: "",
  });
  assert.deepEqual(parseGoPlus(goplusPayload({ buy_tax: "0.05", sell_tax: "0.1", is_honeypot: "1" }), address), {
    source: "goplus", verified: true, isHoneypot: true, buyTax: 5, sellTax: 10, error: "",
  });
  assert.equal(parseGoPlus(goplusPayload({ buy_tax: "" }), address), null);
  assert.equal(parseGoPlus({ code: 1, result: {} }, address), null);
  assert.equal(parseGoPlus({ code: 0, result: goplusPayload().result }, address), null);
});

test("trade tax falls back to GoPlus when Honeypot.is fails or has no valid simulation", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.hostname);
    if (url.hostname === "api.honeypot.is") return Response.json({ simulationSuccess: false, simulationError: "no pair" });
    return Response.json(goplusPayload());
  });
  const reading = await checkTradeTax("Ethereum", address);
  assert.equal(reading.verified, true);
  assert.equal(reading.source, "goplus");
  assert.equal(reading.buyTax, 0);
  assert.deepEqual(calls, ["api.honeypot.is", "api.gopluslabs.io"]);
});

test("a fresh verified tax reading is reused without another provider request", async t => {
  const previous = zeroTax("ethereum", address);
  const transport = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  assert.equal(await checkTradeTax("ethereum", address, previous), previous);
  assert.equal(transport.mock.callCount(), 0);
});

test("readiness blocks missing tax, honeypots, and any buy or sell tax", () => {
  assert.equal(assessBatchReadiness([readyToken()]).readyCount, 1);
  const missingInput = readyToken();
  missingInput.contracts[0]!.taxCheck = null;
  const missing = assessBatchReadiness([missingInput]);
  assert.equal(missing.readyCount, 0);
  assert.ok(missing.notReady[0]?.rows.some(row => row.reasons.includes(REASON.taxCheckRequired)));

  const honeypot = assessBatchReadiness([readyToken({ ...zeroTax("ethereum", address), isHoneypot: true })]);
  assert.ok(honeypot.notReady[0]?.rows.some(row => row.reasons.includes(REASON.honeypot)));

  const taxed = assessBatchReadiness([readyToken({ ...zeroTax("ethereum", address), buyTax: 5, sellTax: 1 })]);
  assert.ok(taxed.notReady[0]?.rows.some(row => row.reasons.includes("token has trade tax (buy 5% / sell 1%)")));

  const unverified = assessBatchReadiness([readyToken({ ...zeroTax("ethereum", address), verified: false, error: "Honeypot.is: timeout" })]);
  assert.ok(unverified.notReady[0]?.rows.some(row => row.reasons.includes("Honeypot.is: timeout")));
});

test("tax reasons stay empty only for a matching fresh zero-tax reading", () => {
  assert.deepEqual(taxAssessmentReasons("ethereum", address, zeroTax("ethereum", address)), []);
  assert.deepEqual(taxAssessmentReasons("ethereum", address, null), ["trade tax check required"]);
});
