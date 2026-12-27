import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { strFromU8 } from "fflate";
import { parse as parseYaml } from "yaml";

import { makePng } from "../../listing-cli/scripts/pnggen";
import { assessBatchReadiness, inputsForExport, REASON, readyTokens } from "./batch-readiness";
import { buildBatchFolder, type BundleTokenInput } from "./bundle";
import { quotedMarket, zeroTax } from "./test-helpers";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="40"/></svg>`;

function trump(ucid = 35336): BundleTokenInput {
  return {
    canonical: "TRUMP",
    exchangeName: "Official Trump, Inc",
    faName: "ترامپ",
    faSymbol: "ترامپ",
    ucid,
    png: makePng(256, 256),
    svg: null,
    contracts: [
      {
        chainId: "ethereum",
        chainName: "Ethereum",
        kind: "token",
        contractAddress: "0x0000000000000000000000000000000000000001",
        rangoQuote: quotedMarket("ethereum", "0x0000000000000000000000000000000000000001"),
        ambiguous: false,
        decimals: 18,
        rangoRoute: "yes",
        liquidityUsd: 1000,
        liquiditySource: "dexscreener",
        taxCheck: zeroTax("ethereum", "0x0000000000000000000000000000000000000001"),
      },
      {
        chainId: "solana",
        chainName: "Solana",
        kind: "token",
        contractAddress: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
        ambiguous: false,
        decimals: 6,
        rangoRoute: "yes",
        liquidityUsd: 9000,
        liquiditySource: "dexscreener",
        taxCheck: zeroTax("solana", "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN"),
      },
    ],
  };
}

function pepe(ucid = 24478): BundleTokenInput {
  return {
    canonical: "PEPE",
    exchangeName: "Pepe",
    faName: "پپه",
    faSymbol: "پی‌ای‌پی‌ای",
    ucid,
    png: makePng(256, 256),
    svg: Buffer.from(svg),
    contracts: [
      {
        chainId: "ethereum",
        chainName: "Ethereum",
        kind: "token",
        contractAddress: "0x6982508145454Ce325dDbE47a25d4ec3d2311933",
        rangoQuote: quotedMarket("ethereum", "0x6982508145454Ce325dDbE47a25d4ec3d2311933"),
        ambiguous: false,
        decimals: 18,
        rangoRoute: "yes",
        liquidityUsd: 8000,
        liquiditySource: "dexscreener",
        taxCheck: zeroTax("ethereum", "0x6982508145454Ce325dDbE47a25d4ec3d2311933"),
      },
    ],
  };
}

function broken(): BundleTokenInput {
  return {
    canonical: "BROKEN",
    exchangeName: "Broken",
    faName: "",
    faSymbol: "",
    ucid: null,
    png: null,
    svg: null,
    contracts: [],
  };
}

describe("batch readiness", () => {
  it("counts ready and not-ready tokens and lists reasons", () => {
    const readiness = assessBatchReadiness([trump(), pepe(), broken()]);
    assert.equal(readiness.readyCount, 2);
    assert.equal(readiness.notReadyCount, 1);
    assert.deepEqual(readiness.notReady.map((row) => row.canonical), ["BROKEN"]);
    const brokenRows = readiness.notReady[0]?.rows ?? [];
    assert.ok(brokenRows.some((row) => row.reasons.includes(REASON.missingPersian)));
    assert.ok(brokenRows.some((row) => row.reasons.includes(REASON.missingUcid)));
    assert.ok(brokenRows.some((row) => row.reasons.includes(REASON.missingLogo)));
  });

  it("maps each missing field to exactly one reason", () => {
    const base = trump();
    const cases: Array<{ patch: Partial<BundleTokenInput>; reason: string; network?: string }> = [
      { patch: { ucid: null }, reason: REASON.missingUcid },
      { patch: { faName: "" }, reason: REASON.missingPersian },
      { patch: { faSymbol: "" }, reason: REASON.missingPersianSymbol },
      { patch: { png: null }, reason: REASON.missingLogo },
      {
        patch: { contracts: [{ ...base.contracts[0]!, decimals: null }] },
        reason: REASON.decimalsUnverified,
        network: "ethereum",
      },
      {
        patch: {
          contracts: [
            base.contracts[0]!,
            { ...base.contracts[0]!, contractAddress: "0x0000000000000000000000000000000000000002" },
          ],
        },
        reason: REASON.ambiguousChain,
        network: "ethereum",
      },
      {
        patch: { contracts: [{ ...base.contracts[0]!, chainId: "sui", chainName: "Sui" }] },
        reason: REASON.noNativeQuote,
        network: "sui",
      },
    ];
    for (const { patch, reason, network } of cases) {
      const token = { ...base, ...patch, contracts: patch.contracts ?? base.contracts };
      const readiness = assessBatchReadiness([token]);
      assert.equal(readiness.readyCount, 0, reason);
      const rows = readiness.notReady[0]?.rows ?? [];
      const hit = rows.some((row) => (!network || row.network === network) && row.reasons.includes(reason));
      assert.ok(hit, `expected ${reason} for ${JSON.stringify(patch)}`);
    }
  });
});

describe("listing batch folder", () => {
  it("exports only ready tokens with fixed settings and per-row quote", () => {
    const readiness = assessBatchReadiness([trump(), pepe(), broken()]);
    const ready = [...readyTokens(readiness)].sort();
    assert.deepEqual(ready, ["PEPE", "TRUMP"]);
    const built = buildBatchFolder({ tokens: inputsForExport([trump(), pepe()], readiness) });
    assert.ok("folder" in built, JSON.stringify(built.reasons));
    const files = built.folder.files;
    assert.deepEqual(Object.keys(files).sort(), ["DynamicTranslation.additions.json", "EXPORT-README.txt", "logos/pepe.png", "logos/pepe.svg", "logos/trump.png", "settings.yaml", "tokens.csv"]);

    const translations = JSON.parse(strFromU8(files["DynamicTranslation.additions.json"]!));
    assert.deepEqual(translations, { status: "ok", coinTranslations: [
      { key: "pepe", fa: "پپه", en: "Pepe" },
      { key: "trump", fa: "ترامپ", en: "Official Trump, Inc" },
    ] });
    assert.equal(files["DynamicTranslation.json"], undefined, "never export a replacement for the full CDN configuration");
    assert.match(strFromU8(files["EXPORT-README.txt"]!), /Preserve unrelated entries, serverErrorTranslations and contentTranslations/);

    const csv = strFromU8(files["tokens.csv"]!);
    const lines = csv.trimEnd().split("\n");
    assert.equal(lines[0], "symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,quote");
    assert.equal(lines.length, 3, "one row per ready token on its picked network");

    const settings = parseYaml(strFromU8(files["settings.yaml"]!)) as Record<string, Record<string, unknown>>;
    assert.equal(settings.currency?.display_precision, -2);
    assert.equal(settings.currency?.scale, 0);
    assert.equal(settings.quote, undefined);
    assert.equal(settings.network_link, undefined);
    assert.equal(settings.market?.status, "available");
    assert.equal(settings.market?.side, "both");
    assert.equal(settings.market?.is_prelaunch, true);
    assert.equal(settings.market?.default_slippage_pct, 2.5);

    const yamlText = strFromU8(files["settings.yaml"]!);
    assert.match(yamlText, /status: "available"/, "listing-cli reads market.status from settings.yaml");
    assert.match(yamlText, /side: "both"/, "listing-cli reads market.side from settings.yaml");
    assert.match(lines[1]!, /^PEPE,Pepe,ethereum,0x6982.*,18,24478,/, "PEPE row uses desk chain id and ETH quote");
    assert.match(lines[1]!, /,ETH$/);
    assert.match(lines[2]!, /,ETH$/);
    assert.match(lines[2]!, /^TRUMP,"Official Trump, Inc",ethereum,/, "unsupported Solana cannot win on liquidity");
  });

  it("produces identical zip bytes on repeat export", () => {
    const tokens = [trump(), pepe()];
    const readiness = assessBatchReadiness(tokens);
    const first = buildBatchFolder({ tokens: inputsForExport(tokens, readiness) });
    const second = buildBatchFolder({ tokens: inputsForExport(tokens, readiness) });
    assert.ok("folder" in first && "folder" in second);
    assert.deepEqual(first.folder.files, second.folder.files);
  });

  it("does not produce duplicate translation keys for repeated case-insensitive symbols", () => {
    const repeated = { ...trump(), canonical: "trump" };
    const built = buildBatchFolder({ tokens: [trump(), repeated] });
    assert.equal("folder" in built, false);
    assert.ok(built.reasons.some(reason => reason.includes("duplicate symbol")));
  });

  it("refuses a missing, wrong-size, or oversized PNG and an unsafe SVG", () => {
    const reasons = (tokens: BundleTokenInput[]) => {
      const built = buildBatchFolder({ tokens });
      assert.equal("folder" in built, false);
      return built.reasons;
    };
    assert.ok(reasons([{ ...trump(), png: null }]).includes("TRUMP: logos/trump.png is missing"));
    assert.ok(reasons([{ ...trump(), png: makePng(128, 128) }]).includes("TRUMP: logos/trump.png is 128x128, must be 256x256"));
    const big = reasons([{ ...trump(), png: makePng(256, 256, { noise: true }) }]);
    assert.ok(big.some((reason) => /logos\/trump\.png is \d+ bytes, must be under 153600/.test(reason)), big.join("\n"));
    const unsafe = reasons([trump(), { ...pepe(), svg: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script/></svg>`) }]);
    assert.ok(unsafe.some((reason) => reason.startsWith("PEPE: logos/pepe.svg") && reason.includes("script")));
  });
});
