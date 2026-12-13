import assert from "node:assert/strict";
import test from "node:test";
import { geckoPoolReading } from "./geckoterminal";
import { readLiquidity } from "./markets";

const address = `0x${"ab".repeat(20)}`;
function pool(network = "eth", token = address, reserve: unknown = "123.45") {
  return { id: `${network}_0xpool`, attributes: { address: "0xpool", reserve_in_usd: reserve, volume_usd: { h24: "50" }, pool_created_at: "2026-01-01T00:00:00Z" },
    relationships: { base_token: { data: { id: `${network}_${token}` } }, quote_token: { data: { id: `${network}_other` } }, dex: { data: { id: "uniswap-v4" } } } };
}

test("fallback liquidity verifies network, contract and pool before selecting the deepest pool", () => {
  const result = geckoPoolReading({ data: [pool("base", address, "900000"), pool("eth", "wrong", "999999"), pool(), pool("eth", address.toUpperCase(), "200"), pool("eth", address, null)] }, "eth", address);
  assert.equal(result?.source, "geckoterminal");
  assert.equal(result?.pairs, "2");
  assert.equal(result?.liquidity, "200");
  assert.equal(result?.topUrl, "https://www.geckoterminal.com/eth/pools/0xpool");
  assert.equal(geckoPoolReading({ data: [pool("base")] }, "eth", address), null);
  assert.equal(geckoPoolReading({ data: [pool("eth", address, "-1")] }, "eth", address), null);
  assert.throws(() => geckoPoolReading({}, "eth", address), /invalid/);
});

test("missing token pools use an attributed fallback, while valid primary liquidity takes priority", async t => {
  const paths: string[] = [];
  let primary: unknown = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(String(input)); paths.push(url.pathname);
    return Response.json(url.hostname === "api.dexscreener.com" ? primary : { data: [pool()] });
  });
  const fallback = await readLiquidity("Ethereum", address);
  assert.equal(fallback.source, "geckoterminal");
  assert.equal(fallback.liquidity, "123.45");
  assert.equal(fallback.primary?.liquidity, "");
  assert.equal(paths[0], `/token-pairs/v1/ethereum/${address}`);
  primary = [{ chainId: "ethereum", baseToken: { address }, liquidity: { usd: 0 } }];
  paths.length = 0;
  assert.equal((await readLiquidity("Ethereum", address)).liquidity, "0");
  assert.equal(paths.length, 1, "a genuine zero reading must not be replaced");
});

test("malformed primary or fallback data never manufactures a liquidity reading", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ unexpected: [] }));
  const result = await readLiquidity("Ethereum", address);
  assert.equal(result.liquidity, "");
  assert.match(result.error, /invalid/);
  assert.equal(result.source, "geckoterminal");
  assert.equal(result.primary?.liquidity, "");
});

test("an empty fallback is recorded explicitly so stale fallback liquidity cannot survive", async t => {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => Response.json(String(input).includes("geckoterminal") ? { data: [] } : []));
  const result = await readLiquidity("Ethereum", address);
  assert.equal(result.source, "geckoterminal");
  assert.equal(result.liquidity, "");
  assert.equal(result.primary?.pairs, "0");
  assert.match(result.error, /no verified pools/);
});
