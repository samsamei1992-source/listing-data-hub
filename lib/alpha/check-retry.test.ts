import assert from "node:assert/strict";
import test from "node:test";
import { needsChecklistCheck, rangoCooldownMs, retryableRangoError } from "./check-retry";
import type { ChecklistRow } from "./types";
import { quotedMarket, zeroTax } from "./test-helpers";
import { ALPHA_QUOTE_MAX_AGE_MS } from "./policy";

const now = Date.parse("2026-11-16T03:00:00Z");
const row = (flags: string, route = "") => ({ network: "Ethereum", contractAddress: "0xabc",
  checkedAt: new Date(now - 1000).toISOString(), rangoRoute: route, flags,
  rangoQuote: quotedMarket("ethereum", "0xabc", 1, 1, new Date(now - 1000).toISOString()),
  taxCheck: zeroTax("ethereum", "0xabc", new Date(now - 1000).toISOString()) }) as ChecklistRow;

test("fresh rate-limited and interrupted checks stay pending, definitive outcomes complete", () => {
  assert.equal(needsChecklistCheck(row("rango:Error: HTTP 429 from Rango"), now), true);
  assert.equal(needsChecklistCheck(row("rango:Rango API denied access (HTTP 403); route unknown"), now), true);
  assert.equal(needsChecklistCheck(row("rango:skipped rango quote to stay inside the batch"), now), true);
  assert.equal(needsChecklistCheck(row("rango:fetch failed"), now), true);
  assert.equal(needsChecklistCheck(row("rango:high risk token"), now), false);
  assert.equal(needsChecklistCheck(row("", "no"), now), false);
  assert.equal(needsChecklistCheck(row("", "yes"), now), false);
  assert.equal(needsChecklistCheck({ ...row("", "yes"), checkedAt: "" }, now), true);
});

test("old one-token checks upgrade, partial quotes resume, and newer DEX checks cannot freshen old quotes", () => {
  assert.equal(needsChecklistCheck({ ...row("", "yes"), rangoQuote: null }, now), true);
  assert.equal(needsChecklistCheck(row("rango:skipped rango quote to stay inside the batch", "yes"), now), true);
  const old = quotedMarket("ethereum", "0xabc", 1, 1, new Date(now - ALPHA_QUOTE_MAX_AGE_MS - 1).toISOString());
  assert.equal(needsChecklistCheck({ ...row("", "yes"), rangoQuote: old }, now), true);
  assert.equal(needsChecklistCheck({ ...row(""), network: "Solana", checkedAt: "" }, now), false);
  assert.equal(needsChecklistCheck({ ...row("", "yes"), taxCheck: null }, now), true);
});

test("large selections finish one pass even when earlier quotes expire, without relaxing export freshness", () => {
  const started = now - ALPHA_QUOTE_MAX_AGE_MS * 2;
  const earlier = quotedMarket("ethereum", "0xabc", 1, 1, new Date(started + 1000).toISOString());
  const checked = { ...row("", "yes"), rangoQuote: earlier };
  assert.equal(needsChecklistCheck(checked, now, started), false, "already checked during this pass");
  assert.equal(needsChecklistCheck(checked, now, now - 1000), true, "a new pass refreshes expired quotes");
  assert.equal(needsChecklistCheck({ ...checked, flags: "rango:skipped rango quote to stay inside the batch" }, now, started), true);
  assert.equal(needsChecklistCheck({ ...checked, taxCheck: null }, now, started), true, "missing tax still upgrades during the pass");
});

test("cooldowns honor provider headers, back off, and exclude policy refusals", () => {
  assert.equal(rangoCooldownMs("HTTP 429 from Rango", 0), 15000);
  assert.equal(rangoCooldownMs("HTTP 429 from Rango", 1), 30000);
  assert.equal(rangoCooldownMs("HTTP 429 from Rango", 9), 60000);
  assert.equal(rangoCooldownMs("HTTP 429 from Rango", 0, 180000), 180000);
  assert.equal(rangoCooldownMs("fetch failed", 0), 2000);
  assert.equal(rangoCooldownMs("The input or output tokens are considered high risk", 9), 0);
  assert.equal(retryableRangoError("HTTP 503 from Rango"), true);
  assert.equal(retryableRangoError("rango returned no confirmed same-chain route"), false);
});
