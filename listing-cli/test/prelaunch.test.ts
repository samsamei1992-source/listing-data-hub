import assert from "node:assert/strict";
import { it } from "node:test";
import { rmSync } from "node:fs";
import { runPrelaunch, prelaunchForm } from "../set-prelaunch.js";
import { mkBatchDir, writeDemoBatch } from "./helpers.js";
import { startMock, COOKIE, type MockMarket } from "./mock-admin.js";

it("previews then enables prelaunch only for batch markets, preserving other values and skipping reruns", async () => {
  const mock = await startMock();
  const dir = mkBatchDir("prelaunch-");
  writeDemoBatch(dir);
  const original: MockMarket = { id: 901, base_currency: 500, quote_currency: 10, base_token: 11, status: 2, side: 3, quote_contract_address: "", default_slippage_pct: "7.1250", is_prelaunch: false };
  mock.markets.push({ ...original }, { ...original, id: 902, base_currency: 501 });
  const env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
  const output: string[] = [];
  const io = { out: (s: string) => output.push(s), err: (s: string) => output.push(s) };
  try {
    assert.equal(await runPrelaunch([dir], env, io), 0, output.join("\n"));
    assert.equal(mock.posts().length, 0);
    assert.equal(mock.markets[0]!.is_prelaunch, false);
    assert.equal(await runPrelaunch([dir, "--apply"], env, io), 0, output.join("\n"));
    assert.deepEqual(mock.markets[0], { ...original, is_prelaunch: true });
    assert.equal(mock.markets[1]!.is_prelaunch, false);
    assert.equal(mock.posts().length, 1);
    assert.equal(await runPrelaunch([dir, "--apply"], env, io), 0, output.join("\n"));
    assert.equal(mock.posts().length, 1);
    assert.doesNotMatch(output.join("\n"), /maskedTOKENnotsecret/);
  } finally { await mock.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("blocks all edits when a batch market has a conflicting token", async () => {
  const mock = await startMock();
  const dir = mkBatchDir("prelaunch-conflict-");
  writeDemoBatch(dir);
  mock.markets.push({ id: 901, base_currency: 500, quote_currency: 10, base_token: 12, status: 1, side: 1, quote_contract_address: "", default_slippage_pct: "1", is_prelaunch: false });
  try {
    const code = await runPrelaunch([dir, "--apply"], { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" }, { out: () => {}, err: () => {} });
    assert.equal(code, 1);
    assert.equal(mock.posts().length, 0);
  } finally { await mock.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("rejects edit forms without a prelaunch checkbox or current fields", () => {
  assert.throws(() => prelaunchForm('<form method="post" action="/alpha/alpha-market/9/edit/"></form>', "https://admin.invalid", 9), /missing or ambiguous/);
  assert.throws(() => prelaunchForm('<form method="post" action="https://other.invalid/alpha/alpha-market/9/edit/"></form>', "https://admin.invalid", 9), /expected one/);
});
