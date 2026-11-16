import assert from "node:assert/strict";
import test from "node:test";
import { identityKey, validIdentityEvidence } from "./identity-store";
import { verifiedLogoIdentity } from "../logos/store";

const input = { symbol: "TEST", chain: "bsc", address: "0xabc" };
const now = Date.parse("2026-11-15T12:00:00Z");
const evidence = { ...input, ucid: 123, name: "Test Project", verifiedAt: new Date(now - 1000).toISOString(),
  sourceUrl: "https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=123" };

test("source identity evidence expires and stays scoped to the exact token/network/contract", () => {
  assert.equal(validIdentityEvidence(evidence, input, now), true);
  assert.equal(validIdentityEvidence(evidence, { ...input, chain: "Ethereum" }, now), false);
  assert.equal(validIdentityEvidence(evidence, { ...input, symbol: "OTHER" }, now), false);
  assert.equal(validIdentityEvidence(evidence, { ...input, address: "0xdef" }, now), false);
  assert.equal(validIdentityEvidence({ ...evidence, verifiedAt: new Date(now - 86400_001).toISOString() }, input, now), false);
  assert.equal(validIdentityEvidence({ ...evidence, verifiedAt: new Date(now + 1).toISOString() }, input, now), false);
  assert.equal(validIdentityEvidence({ ...evidence, sourceUrl: "https://example.com" }, input, now), false);
  assert.notEqual(identityKey({ ...input, chain: "Sui", address: "0xabc::coin::COIN" }), identityKey({ ...input, chain: "Sui", address: "0xabc::coin::coin" }));
});

test("logo preview uses the verified official contract even when ticker-only siblings are ambiguous", () => {
  const identity = verifiedLogoIdentity("TEST", [
    { chain: "BSC", contractAddress: "0xabc", ambiguous: true, binanceAlpha: true },
    { chain: "BSC", contractAddress: "0xdef", ambiguous: true },
  ], [evidence]);
  assert.equal(identity?.ucid, 123);
  assert.equal(identity?.chain, "BSC");
  assert.equal(verifiedLogoIdentity("TEST", [
    { chain: "BSC", contractAddress: "0xabc", ambiguous: true, binanceAlpha: true },
    { chain: "BSC", contractAddress: "0xdef", ambiguous: true, binanceAlpha: true },
  ], [evidence]), null);
});
