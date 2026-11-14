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
    for (const flags of [[], ["--public"]]) {
      const code = await runPrelaunch([dir, ...flags, "--apply"], { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" }, { out: () => {}, err: () => {} });
      assert.equal(code, 1);
    }
    assert.equal(mock.posts().length, 0);
  } finally { await mock.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("previews then makes batch markets public, preserving all other settings and skipping reruns", async () => {
  const mock = await startMock();
  const dir = mkBatchDir("prelaunch-public-");
  writeDemoBatch(dir);
  const original: MockMarket = { id: 901, base_currency: 500, quote_currency: 10, base_token: 11, status: 2, side: 3,
    quote_contract_address: "0x0000000000000000000000000000000000000009", default_slippage_pct: "7.1250", is_prelaunch: true };
  mock.markets.push({ ...original }, { ...original, id: 902, base_currency: 501 });
  const env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
  const output: string[] = [];
  const io = { out: (s: string) => output.push(s), err: (s: string) => output.push(s) };
  try {
    assert.equal(await runPrelaunch([dir, "--public"], env, io), 0, output.join("\n"));
    assert.equal(mock.posts().length, 0);
    assert.deepEqual(mock.markets[0], original);
    assert.match(output.join("\n"), /target: عمومی/);
    assert.match(output.join("\n"), /would set عمومی/);
    assert.equal(await runPrelaunch([dir, "--public", "--apply"], env, io), 0, output.join("\n"));
    assert.deepEqual(mock.markets[0], { ...original, is_prelaunch: false });
    assert.deepEqual(mock.markets[1], { ...original, id: 902, base_currency: 501 });
    assert.equal(mock.posts().length, 1);
    assert.equal(new URLSearchParams(mock.posts()[0]!.body).has("is_prelaunch"), false);
    assert.equal(await runPrelaunch([dir, "--public", "--apply"], env, io), 0, output.join("\n"));
    assert.equal(mock.posts().length, 1);
    // Switching back still uses the existing default prelaunch behavior.
    assert.equal(await runPrelaunch([dir, "--apply"], env, io), 0, output.join("\n"));
    assert.deepEqual(mock.markets[0], original);
  } finally { await mock.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("public mode skips an already-public market without sending a POST", async () => {
  const mock = await startMock();
  const dir = mkBatchDir("already-public-");
  writeDemoBatch(dir);
  const original: MockMarket = { id: 901, base_currency: 500, quote_currency: 10, base_token: 11, status: 1, side: 1,
    quote_contract_address: "", default_slippage_pct: "2.5000", is_prelaunch: false };
  mock.markets.push({ ...original });
  try {
    const code = await runPrelaunch([dir, "--public", "--apply"], { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" }, { out: () => {}, err: () => {} });
    assert.equal(code, 0);
    assert.equal(mock.posts().length, 0);
    assert.deepEqual(mock.markets[0], original);
  } finally { await mock.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("public form payload removes only the prelaunch checkbox and preserves extra successful controls", () => {
  const html = `<form method="post" action="/alpha/alpha-market/9/edit/">
    <input name="csrfmiddlewaretoken" value="secret"><input name="base_currency" value="500">
    <input name="quote_currency" value="10"><input name="base_token" value="11">
    <input name="quote_contract_address" value="address"><input name="status" value="2">
    <input name="side" value="3"><input name="slippage_pct" value="7.1250">
    <input type="checkbox" name="is_prelaunch" value="on" checked>
    <input type="hidden" name="extra" value="keep"><textarea name="notes">unchanged</textarea>
    <input type="checkbox" name="other_checkbox" value="yes" checked>
  </form>`;
  const enabled = prelaunchForm(html, "https://admin.invalid", 9);
  const disabled = prelaunchForm(html, "https://admin.invalid", 9, false);
  enabled.body.delete("is_prelaunch");
  assert.deepEqual([...disabled.body], [...enabled.body]);
  assert.equal(disabled.enabled, true, "returns the actual current state independently of the requested target");
  assert.equal(disabled.body.has("is_prelaunch"), false);
});

it("rejects edit forms without a prelaunch checkbox or current fields", () => {
  assert.throws(() => prelaunchForm('<form method="post" action="/alpha/alpha-market/9/edit/"></form>', "https://admin.invalid", 9), /missing or ambiguous/);
  assert.throws(() => prelaunchForm('<form method="post" action="https://other.invalid/alpha/alpha-market/9/edit/"></form>', "https://admin.invalid", 9), /expected one/);
});
