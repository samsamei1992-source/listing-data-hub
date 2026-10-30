import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { strFromU8 } from "fflate";
import { parse as parseYaml } from "yaml";

import { loadBatchFolder } from "../../listing-cli/src/batch-folder";
import { makePng } from "../../listing-cli/scripts/pnggen";
import { buildBatchFolder, emptyTokenForm, type BundleSource, type BundleTokenInput, type ListingForm } from "./bundle";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="40"/></svg>`;

function trump(): BundleTokenInput {
  return {
    canonical: "TRUMP",
    exchangeName: "Official Trump, Inc",
    faName: "ترامپ",
    faSymbol: "ترامپ",
    faSource: "nobitex",
    png: makePng(256, 256),
    svg: null,
    contracts: [
      { chainId: "eth", chainName: "Ethereum", kind: "token", contractAddress: "0x0000000000000000000000000000000000000001", ambiguous: false, decimals: 18 },
      { chainId: "solana", chainName: "Solana", kind: "token", contractAddress: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", ambiguous: false, decimals: 6 },
    ],
  };
}

function pepe(): BundleTokenInput {
  return {
    canonical: "PEPE",
    exchangeName: "Pepe",
    faName: "پپه",
    faSymbol: "پی‌ای‌پی‌ای",
    faSource: "generated",
    png: makePng(256, 256),
    svg: Buffer.from(svg),
    contracts: [
      { chainId: "eth", chainName: "Ethereum", kind: "token", contractAddress: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", ambiguous: false, decimals: 18 },
    ],
  };
}

function form(over: Partial<ListingForm> = {}): ListingForm {
  return {
    displayPrecision: "-2",
    scale: "0",
    withdrawFee: "0.10",
    withdrawMin: "1",
    withdrawMax: "10",
    depositEnabled: true,
    withdrawEnabled: false,
    highVolumeWithdrawEnabled: false,
    withdrawGatewayEnabled: true,
    quoteCurrency: "USDT",
    status: "available",
    side: "buy_only",
    isPrelaunch: false,
    defaultSlippagePct: "1.5",
    quoteContractAddress: "",
    tokens: {
      TRUMP: { ...emptyTokenForm("solana"), ucid: "35336", binanceSymbol: "TRUMP", withdrawFee: "2.5" },
      PEPE: { ...emptyTokenForm("eth"), ucid: "24478", svgText: "", faNameConfirmed: "پپه" },
    },
    ...over,
  };
}

function source(over: Partial<BundleSource> = {}): BundleSource {
  return {
    chainMap: {
      eth: { adminSymbol: "ETH", alphaNetwork: "" },
      solana: { adminSymbol: "SOL", alphaNetwork: "" },
    },
    form: form(),
    tokens: [trump(), pepe()],
    ...over,
  };
}

function reasonsOf(input: BundleSource): string[] {
  const built = buildBatchFolder(input);
  assert.equal("folder" in built, false, "expected a refusal");
  return built.reasons;
}

function writeFolder(files: Record<string, Uint8Array>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "desk-batch-"));
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), bytes);
  }
  return dir;
}

describe("listing batch folder", () => {
  it("is exactly tokens.csv, settings.yaml, and logos/, and listing-cli loads it", () => {
    const built = buildBatchFolder(source());
    assert.ok("folder" in built, JSON.stringify(built.reasons));
    const files = built.folder.files;
    assert.deepEqual(Object.keys(files).sort(), ["logos/pepe.png", "logos/pepe.svg", "logos/trump.png", "settings.yaml", "tokens.csv"]);

    const csv = strFromU8(files["tokens.csv"]!);
    const lines = csv.trimEnd().split("\n");
    assert.equal(lines[0], "symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,binance_symbol,default_network,alias,withdraw_fee,withdraw_min,withdraw_max");
    assert.equal(lines.length, 4, "one row per token and network");
    assert.match(lines[2]!, /^TRUMP,"Official Trump, Inc",SOL,6p6x/, "default network first, comma quoted");

    const settings = parseYaml(strFromU8(files["settings.yaml"]!)) as Record<string, Record<string, unknown>>;
    assert.equal(settings.network_link?.withdraw_fee, "0.10", "decimal amounts stay strings");
    assert.equal(settings.quote, "USDT");
    assert.equal(settings.market?.default_slippage_pct, 1.5);
    assert.equal(settings.market?.quote_contract_address, undefined);

    const dir = writeFolder(files);
    try {
      const { manifest } = loadBatchFolder(dir);
      assert.deepEqual(manifest.currencies.map((row) => row.symbol), ["PEPE", "TRUMP"]);
      const trumpCurrency = manifest.currencies.find((row) => row.symbol === "TRUMP");
      assert.equal(trumpCurrency?.ucid, 35336);
      assert.equal(trumpCurrency?.name, "Official Trump, Inc");
      assert.equal(trumpCurrency?.display_precision, -2);
      assert.deepEqual(
        trumpCurrency?.network_links.map((link) => [link.network, link.decimals, link.withdraw_fee, link.withdraw_min, link.deposit_enabled]),
        [
          ["SOL", 6, "2.5", "1", true],
          ["ETH", 18, "2.5", "1", true],
        ],
      );
      assert.equal(manifest.markets.length, 2);
      const market = manifest.markets.find((row) => row.base_currency === "TRUMP");
      assert.equal(market?.quote_currency, "USDT");
      assert.equal(market?.side, "buy_only");
      const base = market?.base_token;
      assert.equal(typeof base === "object" && base ? base.network : "", "SOL");
      assert.equal(manifest.translations?.fa?.TRUMP?.fa_name, "ترامپ");
      assert.equal(manifest.translations?.fa?.PEPE?.fa_symbol, "پی‌ای‌پی‌ای");
      const pepeToken = manifest.tokens.find((row) => row.logo.png === "logos/pepe.png");
      assert.equal(pepeToken?.logo.svg, "logos/pepe.svg");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an unmapped or numeric chain with one line per row", () => {
    const unmapped = reasonsOf(source({ chainMap: { eth: { adminSymbol: "ETH", alphaNetwork: "" } } }));
    assert.deepEqual(unmapped, ["TRUMP on Solana: chain solana has no admin network symbol"]);
    const numeric = reasonsOf(source({ chainMap: { eth: { adminSymbol: "12", alphaNetwork: "" }, solana: { adminSymbol: "SOL", alphaNetwork: "" } } }));
    assert.ok(numeric.some((reason) => reason.includes("must be a Network symbol, not an id")));
  });

  it("refuses a missing, wrong-size, or oversized PNG and an unsafe SVG", () => {
    assert.ok(reasonsOf(source({ tokens: [{ ...trump(), png: null }, pepe()] })).includes("TRUMP: logos/trump.png is missing"));
    assert.ok(reasonsOf(source({ tokens: [{ ...trump(), png: makePng(128, 128) }, pepe()] })).includes("TRUMP: logos/trump.png is 128x128, must be 256x256"));
    const big = reasonsOf(source({ tokens: [{ ...trump(), png: makePng(256, 256, { noise: true }) }, pepe()] }));
    assert.ok(big.some((reason) => /logos\/trump\.png is \d+ bytes, must be under 153600/.test(reason)), big.join("\n"));
    const unsafe = reasonsOf(source({ tokens: [trump(), { ...pepe(), svg: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script/></svg>`) }] }));
    assert.ok(unsafe.some((reason) => reason.startsWith("PEPE: logos/pepe.svg") && reason.includes("script")));
  });

  it("refuses a blank contract, unverified decimals, an ambiguous contract, and a missing ucid", () => {
    const row = trump().contracts[1]!;
    const withRow = (patch: Partial<typeof row>) => source({ tokens: [{ ...trump(), contracts: [{ ...row, ...patch }] }, pepe()] });
    assert.ok(reasonsOf(withRow({ kind: "native", contractAddress: "" })).some((reason) => reason.includes("contract_address is blank")));
    assert.ok(reasonsOf(withRow({ decimals: null })).includes("TRUMP on Solana: decimals are not verified"));
    assert.ok(reasonsOf(withRow({ decimals: 40 })).includes("TRUMP on Solana: decimals are not verified"));
    assert.ok(reasonsOf(withRow({ ambiguous: true })).includes("TRUMP on Solana: ambiguous contract"));
    const noUcid = form();
    noUcid.tokens.TRUMP = { ...noUcid.tokens.TRUMP!, ucid: "" };
    assert.ok(reasonsOf(source({ form: noUcid })).some((reason) => reason.startsWith("TRUMP: ucid")));
  });

  it("blocks a generated Persian name until that exact name is confirmed", () => {
    const unconfirmed = form();
    unconfirmed.tokens.PEPE = { ...unconfirmed.tokens.PEPE!, faNameConfirmed: "" };
    assert.deepEqual(reasonsOf(source({ form: unconfirmed })), ['PEPE: fa_name "پپه" is generated; confirm it in the listing form']);
    const stale = form();
    stale.tokens.PEPE = { ...stale.tokens.PEPE!, faNameConfirmed: "پپ" };
    assert.equal(reasonsOf(source({ form: stale })).length, 1);
    assert.ok(reasonsOf(source({ tokens: [{ ...trump(), faName: "" }, pepe()] })).includes("TRUMP: fa_name is missing"));
  });

  it("refuses bad settings from the listing form", () => {
    const reasons = reasonsOf(source({ form: form({ withdrawMin: "20", defaultSlippagePct: "45", status: "open", quoteCurrency: "" }) }));
    assert.ok(reasons.includes("settings: network_link withdraw_min 20 is greater than withdraw_max 10"));
    assert.ok(reasons.some((reason) => reason.startsWith("settings: market default_slippage_pct")));
    assert.ok(reasons.some((reason) => reason.startsWith("settings: market status")));
    assert.ok(reasons.includes("settings: quote must be a currency symbol"));
  });
});
