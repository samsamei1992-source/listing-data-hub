import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";

import { toChecksumAddress } from "./checksum";
import { chooseContracts } from "./contracts";
import { cdnSymbol, lookupCdn } from "./inventory";
import { toPng256 } from "./image";
import { isPredictionMarket, isStockPerp, logoFailureAction, planLogoLookup, soleResolvedAddress } from "./policy";
import { manualLogoRows } from "./review";
import { normalizeSvg } from "./svg";
import { alphaMatches, coingeckoMatches } from "./sources";

test("logo catalog matches require chain plus contract, including case-sensitive non-EVM addresses", () => {
  const contracts = [{ chain: "Base", contractAddress: "0xABC", ambiguous: false }];
  assert.deepEqual(alphaMatches([
    { chain: "Ethereum", address: "0xabc", symbol: "SAME", url: "wrong" },
    { chain: "8453", address: "0xabc", symbol: "SAME", url: "right" },
  ], "SAME", contracts).map(hit => hit.url), ["right"]);
  assert.deepEqual(coingeckoMatches([
    { id: "wrong", symbol: "same", platforms: { ethereum: "0xabc" } },
    { id: "right", symbol: "same", platforms: { base: "0xabc" } },
  ], "SAME", contracts), ["right"]);
  assert.deepEqual(alphaMatches([{ chain: "Solana", address: "AbCd", symbol: "SAME", url: "wrong" }], "SAME", [{ chain: "Solana", contractAddress: "abcd", ambiguous: false }]), []);
});

test("detailed artwork stays within the CLI PNG size limit after scaling", async () => {
  const pixels = Buffer.alloc(200 * 200 * 4);
  let state = 1234567;
  for (let i = 0; i < pixels.length; i++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    pixels[i] = i % 4 === 3 ? 255 : state & 255;
  }
  const original = await sharp(pixels, { raw: { width: 200, height: 200, channels: 4 } }).png().toBuffer();
  const png = await toPng256(original);
  assert.ok(png.length < 150 * 1024);
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, 256);
  assert.equal(meta.height, 256);
});

test("cdn stems are lowercase canonicals and the inventory is case-insensitive", () => {
  assert.equal(cdnSymbol("PEPE"), "pepe");
  assert.equal(cdnSymbol("1M_PEPE"), "1m_pepe");
  const btc = lookupCdn("BTC");
  assert.equal(btc?.pngPath, "crypto/btc.png");
  assert.equal(btc?.svgPath, "crypto/btc.svg");
  const pax = lookupCdn("paxgold");
  assert.equal(pax?.symbol, "PAXGold");
  assert.equal(pax?.pngPath, "crypto/PAXGold.png");
  assert.equal(pax?.svgPath, "");
  assert.equal(lookupCdn("1K_BONK")?.pngPath, "crypto/1k_bonk.png");
  assert.equal(lookupCdn("NOT-A-REAL-COIN-XYZ"), null);
});

test("two contracts on one chain are ambiguous and a clean contract is kept", () => {
  const collided = chooseContracts([
    { chain: "Ethereum", contractAddress: "0xaaa", ambiguous: false },
    { chain: "Ethereum", contractAddress: "0xbbb", ambiguous: false },
  ]);
  assert.equal(collided.ambiguous, true);
  assert.equal(collided.contracts.length, 0);

  const flagged = chooseContracts([
    { chain: "Ethereum", contractAddress: "0xaaa", ambiguous: true },
    { chain: "BSC", contractAddress: "0xccc", ambiguous: true },
  ]);
  assert.equal(flagged.ambiguous, true);

  const multi = chooseContracts([
    { chain: "Tron", contractAddress: "T123", ambiguous: false },
    { chain: "Ethereum", contractAddress: "0xabc", ambiguous: false },
    { chain: "Ethereum", contractAddress: "0xdead", ambiguous: true },
  ]);
  assert.equal(multi.ambiguous, false);
  assert.deepEqual(
    multi.contracts.map((item) => item.chain),
    ["Ethereum", "Tron"],
  );
  assert.equal(multi.contracts[0]?.address, "0xabc");
});

test("eip-55 checksum matches the trust wallet usdt path", () => {
  assert.equal(
    toChecksumAddress("0xdac17f958d2ee523a2206206994597c13d831ec7"),
    "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  );
});

test("official svg keeps its viewBox and gains a 256 display size", () => {
  const svg = normalizeSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50"><path d="M0 0h50v50z"/></svg>');
  assert.match(svg, /viewBox="0 0 50 50"/);
  assert.match(svg, /width="256"/);
  assert.match(svg, /height="256"/);
  const bare = normalizeSvg("<svg><circle r=\"10\"/></svg>");
  assert.match(bare, /viewBox="0 0 256 256"/);
});

test("a raster becomes a 256 png and is not wrapped in an svg", async () => {
  const tiny = await sharp({
    create: { width: 8, height: 4, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const png = await toPng256(tiny);
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, 256);
  assert.equal(meta.height, 256);
  assert.equal(meta.format, "png");
});

test("a rate limit is retried and a prediction market is skipped", () => {
  assert.equal(logoFailureAction(new Error("HTTP 429 from https://api.coingecko.com")), "retry");
  assert.equal(logoFailureAction(new Error("HTTP 503 from https://api.coingecko.com")), "retry");
  assert.equal(logoFailureAction(new Error("HTTP 404 from https://api.coingecko.com")), "missing");
  assert.equal(isPredictionMarket("~~TRUMPYES"), true);
  assert.equal(isPredictionMarket("PEPE"), false);
});

test("an ambiguous contract stays in review unless one source names one address", () => {
  assert.equal(
    soleResolvedAddress([
      { address: "0xaaa", source: "binance-alpha" },
      { address: "0xbbb", source: "coingecko" },
    ]),
    null,
  );
  const plan = planLogoLookup({
    symbol: "EDGE",
    ambiguous: true,
    contracts: [
      { chain: "BSC", address: "0xaaa" },
      { chain: "Ethereum", address: "0xbbb" },
    ],
    resolved: [
      { address: "0xaaa", source: "binance-alpha" },
      { address: "0xbbb", source: "coingecko" },
    ],
  });
  assert.equal(plan.action, "review");
  const resolved = planLogoLookup({
    symbol: "EDGE",
    ambiguous: true,
    contracts: [
      { chain: "BSC", address: "0xaaa" },
      { chain: "Ethereum", address: "0xbbb" },
    ],
    resolved: [{ address: "0xaaa", source: "binance-alpha" }],
  });
  assert.deepEqual(resolved, { action: "fetch", address: "0xaaa", chain: "BSC", resolvedBy: "binance-alpha" });
});

test("a stock perp is not fetched from its token contract", () => {
  assert.equal(isStockPerp("JPM"), true);
  const plan = planLogoLookup({
    symbol: "JPM",
    ambiguous: false,
    contracts: [{ chain: "Ethereum", address: "0xdinari" }],
    resolved: [],
  });
  assert.equal(plan.action, "review");
});

test("the review seed is the manual rows", () => {
  const rows = manualLogoRows();
  assert.ok(rows.length > 100);
  assert.equal(rows.every((row) => row.nextAction.startsWith("manual:")), true);
  assert.equal(rows.some((row) => row.symbol === "~~TRUMPYES"), false);
});
