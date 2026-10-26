import assert from "node:assert/strict";
import test from "node:test";

import { chainProfile } from "./chains";
import {
  CSV_HEADER,
  buildFlags,
  chooseFa,
  decodeAbiString,
  kyberDexes,
  parseBitpinCurrencies,
  parseNobitexOptions,
  parseWallexCurrencies,
  pickDexPairs,
  priceImpactPct,
  scaleAmount,
  symbolsMatch,
  toChecklistCsv,
  verdicts,
} from "./text";
import type { ChecklistRow } from "./types";

test("abi strings decode dynamic text and bytes32 tickers", () => {
  const dynamic = `0x${"0".repeat(62)}20${"0".repeat(62)}05${Buffer.from("TRUMP").toString("hex")}${"0".repeat(54)}`;
  assert.equal(decodeAbiString(dynamic), "TRUMP");
  const bytes32 = `0x${Buffer.from("MKR").toString("hex")}${"0".repeat(58)}`;
  assert.equal(decodeAbiString(bytes32), "MKR");
  assert.equal(decodeAbiString("0x"), null);
  assert.equal(decodeAbiString(null), null);
});

test("symbol match is case-insensitive and does not trim letters away", () => {
  assert.equal(symbolsMatch("trump", "TRUMP"), true);
  assert.equal(symbolsMatch("WETH", "ETH"), false);
  assert.equal(symbolsMatch("", "ETH"), false);
});

test("price impact and the $1k size use the quote's usd numbers", () => {
  assert.equal(priceImpactPct("1000", "990"), "1.00");
  assert.equal(priceImpactPct(100, 150), "-50.00");
  assert.equal(priceImpactPct(0, 1), null);
  assert.equal(scaleAmount(1_000_000n, 2, 1000), 500_000_000n);
  assert.equal(scaleAmount(1n, 0, 1000), null);
});

test("persian names come from wallex before bitpin, and nobitex english is not a fa name", () => {
  const hits = [
    ...parseNobitexOptions({ coins: [{ coin: "btc", name: "Bitcoin", stdName: "Tether" }] }),
    ...parseWallexCurrencies({ result: { BTC: { key: "BTC", name: "بیت کوین", name_en: "Bitcoin" } } }),
    ...parseBitpinCurrencies([{ code: "BTC", title: "Bitcoin", title_fa: "بیت‌کوین" }]),
  ];
  const chosen = chooseFa("BTC", hits);
  assert.equal(chosen.faName, "بیت کوین");
  assert.equal(chosen.faSymbol, "");
  assert.equal(chosen.faSource, "wallex");
  assert.equal(chosen.enName, "Bitcoin");
  assert.equal(chooseFa("TRUMP", hits).faSource, "none");
});

test("dex pair pick keeps the chain and the deepest pool", () => {
  const picked = pickDexPairs(
    [
      {
        chainId: "solana",
        dexId: "orca",
        url: "https://dexscreener.com/solana/small",
        baseToken: { address: "Mint" },
        liquidity: { usd: 10 },
        volume: { h24: 2 },
        pairCreatedAt: 1737215500000,
      },
      {
        chainId: "ethereum",
        dexId: "uniswap",
        url: "https://dexscreener.com/ethereum/other",
        baseToken: { address: "Mint" },
        liquidity: { usd: 99 },
      },
      {
        chainId: "solana",
        dexId: "meteora",
        url: "https://dexscreener.com/solana/deep",
        baseToken: { address: "Mint" },
        liquidity: { usd: 50 },
        volume: { h24: 9 },
        pairCreatedAt: 1737215500000,
      },
    ],
    "solana",
    "Mint",
  );
  assert.equal(picked.count, 2);
  assert.equal(picked.topDex, "meteora");
  assert.equal(picked.created, "2025-01-18");
});

test("kyber dex names stay in route order", () => {
  assert.equal(kyberDexes([[{ exchange: "uniswap" }, { exchange: "uniswap" }], [{ exchange: "pancake-v3" }]]), "uniswap|pancake-v3");
});

test("badges fail a symbol mismatch and pass a found route", () => {
  const flags = buildFlags({
    checked: true,
    ambiguous: false,
    contractAddress: "0xabc",
    decimals: "6",
    decimalsNote: "",
    name: "Official Trump",
    nameNote: "",
    onchainSymbol: "TRUMP",
    canonical: "TRUMP",
    faSource: "none",
    catalogLoaded: true,
    logoStatus: "on_cdn",
    rangoError: "",
    kyberError: "kyber has no public route API for this chain",
    dexError: "",
    dexCapped: false,
  });
  assert.equal(flags.includes("symbol_mismatch"), false);
  assert.equal(flags.includes("fa_missing"), true);
  const row = {
    checkedAt: "2026-10-26T00:00:00.000Z",
    flags,
    rangoRoute: "yes",
    kyberRoute: "",
    dexscreenerPairs: "4",
  };
  assert.deepEqual(verdicts(row), { info: "warn", dex: "pass", screen: "pass" });
  assert.deepEqual(verdicts({ ...row, checkedAt: "", rangoRoute: "no", kyberRoute: "no", dexscreenerPairs: "0" }), {
    info: "unchecked",
    dex: "unchecked",
    screen: "unchecked",
  });
});

test("csv keeps the required columns first", () => {
  assert.equal(CSV_HEADER[0], "symbol");
  assert.equal(CSV_HEADER[4], "fa_source");
  assert.equal(CSV_HEADER[5], "fa_symbol_source");
  assert.equal(CSV_HEADER[21], "flags");
  const csv = toChecklistCsv([
    {
      canonical: "TRUMP",
      network: "Solana",
      contractAddress: "Mint",
      ambiguous: false,
      decimals: "6",
      name: "",
      onchainSymbol: "",
      exchangeName: "",
      faName: "",
      faSymbol: "",
      faSource: "none",
      faSymbolSource: "",
      logoPath: "",
      logoStatus: "unchecked",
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
      dexscreenerTopDex: "",
      flags: "fa_missing",
      checkedAt: "",
      info: "unchecked",
      dex: "unchecked",
      screen: "unchecked",
      explorerUrl: "",
      dexscreenerUrl: "",
      rangoUrl: "",
      kyberUrl: "",
    } satisfies ChecklistRow,
  ]);
  assert.equal(csv.split("\n")[0], CSV_HEADER.join(","));
  assert.match(csv, /TRUMP/);
});

test("solana has a dexscreener id and no kyber router", () => {
  const solana = chainProfile("Solana");
  assert.equal(solana?.dex, "solana");
  assert.equal(solana?.kyber, undefined);
  assert.equal(chainProfile("hyperevm")?.kyber, "hyperevm");
});
