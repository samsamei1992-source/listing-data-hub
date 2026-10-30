import assert from "node:assert/strict";
import test from "node:test";

import sharp from "sharp";
import { unzipSync } from "fflate";

import { toChecksumAddress } from "./checksum";
import { chooseContracts } from "./contracts";
import { cdnSymbol, lookupCdn } from "./inventory";
import { toPng256 } from "./image";
import { toManifestCsv, type ManifestRow } from "./manifest";
import { isPredictionMarket, isStockPerp, logoFailureAction, planLogoLookup, soleResolvedAddress } from "./policy";
import { manualLogoRows } from "./review";
import { normalizeSvg } from "./svg";
import { zipSync, strToU8 } from "fflate";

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

test("manifest and zip use the cdn layout", () => {
  const rows: ManifestRow[] = [
    {
      symbol: "example",
      name: "Example, Coin",
      pngPath: "crypto/example.png",
      svgPath: "",
      sourceUrl: "https://example.test/logo.png",
      status: "found",
      contractAddress: "0xabc",
      chain: "Ethereum",
      decimals: "",
    },
  ];
  const csv = toManifestCsv(rows);
  assert.equal(
    csv.split("\n")[0],
    "symbol,name,png_path,svg_path,source_url,status,logo_status,contract_address,chain,decimals",
  );
  assert.match(csv, /"Example, Coin"/);
  assert.equal(csv.trimEnd().split("\n")[1]?.endsWith(","), true);
  const zipped = zipSync({
    "logos.csv": strToU8(csv),
    "crypto/example.png": new Uint8Array([1, 2, 3]),
  });
  const opened = unzipSync(zipped);
  assert.deepEqual(Object.keys(opened).sort(), ["crypto/example.png", "logos.csv"]);
  assert.match(csv, /,found,found,/);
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

test("the review seed is the manual rows and the export names logos.csv", () => {
  const rows = manualLogoRows();
  assert.ok(rows.length > 100);
  assert.equal(rows.every((row) => row.nextAction.startsWith("manual:")), true);
  assert.equal(rows.some((row) => row.symbol === "~~TRUMPYES"), false);
});
