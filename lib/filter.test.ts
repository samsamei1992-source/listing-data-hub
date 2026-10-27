import assert from "node:assert/strict";
import test from "node:test";

import { matchesConditions, parseConditions, serializeConditions, volumeOf } from "./filter";
import type { TokenRow } from "./types";

function row(partial: Partial<TokenRow> & Pick<TokenRow, "token" | "cells">): TokenRow {
  const total = Object.values(partial.cells).reduce((sum, cell) => sum + (cell.volumeUsd ?? 0), 0);
  return {
    bases: [partial.token],
    newest: null,
    totalVolumeUsd: total,
    ...partial,
  };
}

const sample = row({
  token: "PEPE",
  bases: ["PEPE", "1000PEPE"],
  cells: {
    "Binance|alpha": { volumeUsd: 2_000_000, listingDate: "2024-11-01", symbols: ["ALPHA_1"], bases: ["PEPE"] },
    "CoinEx|spot": { volumeUsd: 150_000, listingDate: "2026-10-09", symbols: ["PEPEUSDT"], bases: ["PEPE"] },
    "LBank|spot": { volumeUsd: 80_000, listingDate: "2026-10-09", symbols: ["pepe_usdt"], bases: ["PEPE"] },
    "LBank|futures": { volumeUsd: 40_000, listingDate: "2026-10-09", symbols: ["PEPEUSDT"], bases: ["1000PEPE"] },
  },
});

test("AND filter: listed, volume summed across markets, and absence", () => {
  const conditions = parseConditions(
    "listed:Binance:alpha,vol:CoinEx::100000,vol:LBank::100000,not:Nobitex:"
  );
  assert.equal(matchesConditions(sample, conditions), true);
  assert.equal(volumeOf(sample, "LBank", ""), 120_000);
  assert.equal(serializeConditions(conditions), "listed:Binance:alpha,vol:CoinEx::100000,vol:LBank::100000,not:Nobitex:");
});

test("margin stays separate from futures", () => {
  const margin = row({
    token: "BTC",
    cells: {
      "Wallex|margin": {
        volumeUsd: null,
        listingDate: "2026-10-21",
        symbols: ["BTCTMN"],
        bases: ["BTC"],
        maxLeverage: 10,
      },
    },
  });
  assert.equal(matchesConditions(margin, parseConditions("listed:Wallex:margin")), true);
  assert.equal(matchesConditions(margin, parseConditions("listed:Wallex:futures")), false);
  assert.equal(serializeConditions(parseConditions("listed:Wallex:margin")), "listed:Wallex:margin");
});

test("volume on one market does not borrow the other", () => {
  const conditions = parseConditions("vol:LBank:spot:100000");
  assert.equal(matchesConditions(sample, conditions), false);
});

test("not listed fails when the market exists", () => {
  const conditions = parseConditions("not:Binance:alpha");
  assert.equal(matchesConditions(sample, conditions), false);
});

test("Nobitex catalog decides the exchange-level listed check", () => {
  const listed = row({ token: "MKR", nobitexListed: true, cells: sample.cells });
  const absent = row({
    token: "GALA",
    nobitexListed: false,
    cells: {
      "Nobitex|spot": { volumeUsd: 10, listingDate: "2024-01-01", symbols: ["gala-usdt"], bases: ["GALA"] },
    },
  });
  assert.equal(matchesConditions(listed, parseConditions("not:Nobitex:")), false);
  assert.equal(matchesConditions(listed, parseConditions("listed:Nobitex:")), true);
  assert.equal(matchesConditions(listed, parseConditions("not:Nobitex:spot")), true);
  assert.equal(matchesConditions(absent, parseConditions("not:Nobitex:")), true);
  assert.equal(matchesConditions(absent, parseConditions("listed:Nobitex:spot")), true);
});

test("on chain and listed within round-trip", () => {
  const now = new Date("2026-10-18T12:00:00Z");
  const withNetworks = row({
    token: "PEPE",
    bases: ["PEPE"],
    networks: [
      { chain: "Ethereum", contractAddress: "0xabc", source: "bitget", ambiguous: false },
      { chain: "BSC", contractAddress: "0xdef", source: "binance-alpha", ambiguous: true },
    ],
    cells: sample.cells,
  });
  const conditions = parseConditions("chain:Ethereum,within:CoinEx:spot:30");
  assert.equal(matchesConditions(withNetworks, conditions, now), true);
  assert.equal(matchesConditions(withNetworks, parseConditions("chain:Solana"), now), false);
  assert.equal(matchesConditions(withNetworks, parseConditions("within:CoinEx:spot:7"), now), false);
  assert.equal(serializeConditions(conditions), "chain:Ethereum,within:CoinEx:spot:30");
});
