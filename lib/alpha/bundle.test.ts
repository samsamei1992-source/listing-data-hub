import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parse as parseYaml } from "yaml";

import { parseManifest } from "../../listing-cli/src/manifest";
import { makePng } from "../../listing-cli/scripts/pnggen";
import { buildListingBundle, emptyListingForm, type BundleSource, type ListingForm } from "./bundle";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="40"/></svg>`;

function source(over: Partial<BundleSource> = {}, formOver: Partial<ListingForm> = {}): BundleSource {
  const form = {
    ...emptyListingForm(),
    displayPrecision: "-2",
    scale: "0",
    withdrawFee: "0.1",
    withdrawMin: "1",
    withdrawMax: "10",
    depositEnabled: false,
    withdrawEnabled: false,
    highVolumeWithdrawEnabled: false,
    withdrawGatewayEnabled: false,
    quoteCurrency: "USDT",
    status: "available",
    side: "both",
    isPrelaunch: false,
    defaultSlippagePct: "1.5",
    quoteContractAddress: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    tokens: {
      TRUMP: {
        ucid: "35336",
        binanceSymbol: "TRUMP",
        defaultChainId: "solana",
        alias: "",
        withdrawFee: "",
        withdrawMin: "",
        withdrawMax: "",
        svgText: svg,
      },
    },
    ...formOver,
  };
  return {
    selectionId: "abc123",
    batchName: "desk",
    chainMap: { solana: { adminSymbol: "SOL", alphaNetwork: "Solana" } },
    form,
    tokens: [
      {
        canonical: "TRUMP",
        exchangeName: "Official Trump",
        faName: "ترامپ",
        faSymbol: "ترامپ",
        png: makePng(256, 256),
        svg: null,
        contracts: [
          {
            chainId: "solana",
            chainName: "Solana",
            kind: "token",
            contractAddress: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
            ambiguous: false,
            decimals: 6,
            flags: "",
            checkedAt: "",
            onchainName: "OFFICIAL TRUMP",
            onchainSymbol: "TRUMP",
            rangoSupported: "",
            rangoRoute: "",
            kyberRoute: "",
            kyberImpact1k: "",
            kyberDexes: "",
            dexscreenerPairs: "",
            dexscreenerTopPairUrl: "",
            dexscreenerLiquidityUsd: "",
            dexscreenerVolume24hUsd: "",
            dexscreenerPairCreated: "",
            logoSourceUrl: "",
          },
        ],
      },
    ],
    ...over,
  };
}

describe("listing bundle manifest", () => {
  it("parses with listing-cli and uses a currency symbol for the market", () => {
    const built = buildListingBundle(source());
    assert.equal("bundle" in built, true, JSON.stringify("reasons" in built ? built.reasons : []));
    if (!("bundle" in built)) return;
    const parsed = parseManifest(parseYaml(new TextDecoder().decode(built.bundle.files["manifest.yaml"])));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.manifest?.markets[0]?.base_currency, "TRUMP");
    assert.equal(parsed.manifest?.markets[0]?.quote_currency, "USDT");
    assert.equal(parsed.manifest?.tokens[0]?.logo.png, "crypto/trump.png");
    assert.equal(parsed.manifest?.tokens[0]?.logo.svg, "crypto/trump.svg");
    assert.equal(parsed.manifest?.translations?.fa?.TRUMP?.fa_name, "ترامپ");
    assert.equal(parsed.manifest?.currencies[0]?.ucid, 35336);
    assert.equal(parsed.manifest?.currencies[0]?.network_links[0]?.network, "SOL");
    const baseToken = parsed.manifest?.markets[0]?.base_token;
    assert.equal(typeof baseToken === "object" && baseToken ? baseToken.network : "", "Solana");
    assert.ok(built.bundle.files["crypto/trump.png"]);
    assert.ok(built.bundle.files["crypto/trump.svg"]);
    assert.ok(built.bundle.files["desk-review.json"]);
  });

  it("allows a PNG-only logo", () => {
    const input = source();
    input.form.tokens.TRUMP!.svgText = "";
    const built = buildListingBundle(input);
    assert.equal("bundle" in built, true, JSON.stringify("reasons" in built ? built.reasons : []));
    if (!("bundle" in built)) return;
    const parsed = parseManifest(parseYaml(new TextDecoder().decode(built.bundle.files["manifest.yaml"])));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.manifest?.tokens[0]?.logo.svg, undefined);
    assert.equal(built.bundle.files["crypto/trump.svg"], undefined);
  });

  it("refuses missing ucid, a bad PNG, an unsafe SVG, and an unmapped chain", () => {
    const missingInput = source();
    missingInput.form.tokens.TRUMP!.ucid = "";
    const missing = buildListingBundle(missingInput);
    assert.ok(missing.reasons.some((reason) => reason.includes("ucid")));

    const tiny = source();
    tiny.tokens[0]!.png = makePng(128, 128);
    const sized = buildListingBundle(tiny);
    assert.ok(sized.reasons.some((reason) => reason.includes("128x128")));

    const badSvg = source();
    badSvg.form.tokens.TRUMP!.svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><script>alert(1)</script></svg>`;
    const unsafe = buildListingBundle(badSvg);
    assert.ok(unsafe.reasons.some((reason) => reason.includes("<script>")));

    const unmapped = source();
    unmapped.chainMap = {};
    const blocked = buildListingBundle(unmapped);
    assert.ok(blocked.reasons.some((reason) => reason.includes("no admin network symbol")));
    assert.equal("bundle" in blocked, false);

    const bare = source();
    bare.tokens[0]!.contracts = [];
    assert.ok(buildListingBundle(bare).reasons.some((reason) => reason.includes("no contract")));

    const ambiguous = source();
    ambiguous.tokens[0]!.contracts[0]!.ambiguous = true;
    assert.ok(buildListingBundle(ambiguous).reasons.some((reason) => reason.includes("ambiguous contract")));

    const unread = source();
    unread.tokens[0]!.contracts[0]!.decimals = null;
    assert.ok(buildListingBundle(unread).reasons.some((reason) => reason.includes("decimals are not verified")));

    const symbol = source();
    symbol.tokens[0]!.canonical = "BAD-SYM";
    symbol.form.tokens["BAD-SYM"] = symbol.form.tokens.TRUMP!;
    assert.ok(buildListingBundle(symbol).reasons.some((reason) => reason.includes("^[a-z0-9_]+$")));
  });
});
