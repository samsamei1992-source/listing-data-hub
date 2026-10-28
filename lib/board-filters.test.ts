import assert from "node:assert/strict";
import test from "node:test";

import {
  FILTER_PRESETS,
  activePreset,
  matchesDeskFilter,
  parseDeskFilter,
  writeDeskFilter,
} from "./board-filters";
import type { TokenRow } from "./types";

function row(partial: Partial<TokenRow> & Pick<TokenRow, "token" | "cells">): TokenRow {
  return {
    bases: [partial.token],
    newest: null,
    totalVolumeUsd: Object.values(partial.cells).reduce((sum, cell) => sum + (cell.volumeUsd ?? 0), 0),
    volumeKnown: Object.values(partial.cells).some((cell) => cell.volumeUsd != null),
    ...partial,
  };
}

const book = row({
  token: "PEPE",
  name: "Pepe",
  networks: [{ chain: "Ethereum", contractAddress: "0x1", source: "binance-alpha", ambiguous: false }],
  cells: {
    "Binance|alpha": { volumeUsd: 2_000_000, listingDate: "2026-10-08", symbols: ["ALPHA"], bases: ["PEPE"] },
    "Wallex|spot": { volumeUsd: 100, listingDate: "2024-01-01", symbols: ["PEPEUSDT"], bases: ["PEPE"] },
    "Tabdeal|spot": { volumeUsd: 50, listingDate: "2024-02-01", symbols: ["PEPE_USDT"], bases: ["PEPE"] },
  },
});

test("desk filters round-trip through the URL", () => {
  const params = new URLSearchParams();
  writeDeskFilter(params, {
    tiers: [1, 3],
    markets: ["Binance|alpha", "OKX|spot"],
    chain: "Ethereum",
    volumeMin: 1000,
    volumeMax: 5_000_000,
    ageDays: 7,
    nobitex: "not-listed",
    iranianMin: 2,
    delisting: true,
  });
  const parsed = parseDeskFilter(params);
  assert.deepEqual(parsed.tiers, [1, 3]);
  assert.deepEqual(parsed.markets, ["Binance|alpha", "OKX|spot"]);
  assert.equal(parsed.chain, "Ethereum");
  assert.equal(parsed.volumeMin, 1000);
  assert.equal(parsed.volumeMax, 5_000_000);
  assert.equal(parsed.ageDays, 7);
  assert.equal(parsed.nobitex, "not-listed");
  assert.equal(parsed.iranianMin, 2);
  assert.equal(parsed.delisting, true);
  assert.equal(params.get("mk"), "Binance.alpha,OKX.spot");
});

test("presets are editable filter objects, not a separate mode", () => {
  const now = new Date("2026-10-09T00:00:00Z");
  const tier1 = FILTER_PRESETS.find((preset) => preset.id === "tier1-not-nobitex")!;
  assert.equal(matchesDeskFilter(book, tier1.filter, now), true);
  assert.equal(activePreset(tier1.filter), "tier1-not-nobitex");
  const edited = { ...tier1.filter, volumeMin: 10_000_000 };
  assert.equal(activePreset(edited), null);
  assert.equal(matchesDeskFilter(book, edited, now), false);

  const alpha = FILTER_PRESETS.find((preset) => preset.id === "binance-alpha-7d")!;
  assert.equal(matchesDeskFilter(book, alpha.filter, now), true);
  assert.equal(matchesDeskFilter(book, alpha.filter, new Date("2026-10-20T00:00:00Z")), false);

  const iranian = FILTER_PRESETS.find((preset) => preset.id === "iranian-not-nobitex")!;
  assert.equal(matchesDeskFilter(book, iranian.filter, now), true);
  const onNobitex = row({
    token: "BTC",
    cells: {
      ...book.cells,
      "Nobitex|spot": { volumeUsd: 1, listingDate: "2018-03-03", symbols: ["btc-usdt"], bases: ["BTC"] },
    },
  });
  assert.equal(matchesDeskFilter(onNobitex, iranian.filter, now), false);

  const convert = FILTER_PRESETS.find((preset) => preset.id === "nobitex-convert")!;
  assert.equal(matchesDeskFilter(row({ token: "MKR", cells: {}, nobitexConvertOnly: true }), convert.filter, now), true);
  assert.equal(matchesDeskFilter(book, convert.filter, now), false);

  const delist = FILTER_PRESETS.find((preset) => preset.id === "delisting")!;
  assert.equal(matchesDeskFilter(row({ token: "OLD", cells: book.cells, delistingAnnounced: true }), delist.filter, now), true);
  assert.equal(matchesDeskFilter(book, delist.filter, now), false);
});

test("a missing volume does not pass a volume range", () => {
  const quiet = row({
    token: "QUIET",
    volumeKnown: false,
    totalVolumeUsd: 0,
    cells: { "Binance|spot": { volumeUsd: null, listingDate: "2026-10-01", symbols: ["QUIETUSDT"], bases: ["QUIET"] } },
  });
  assert.equal(matchesDeskFilter(quiet, { ...EMPTY(), volumeMin: 0 }, new Date()), false);
});

function EMPTY() {
  return {
    tiers: [],
    markets: [],
    chain: "",
    volumeMin: null,
    volumeMax: null,
    ageDays: null,
    nobitex: "" as const,
    iranianMin: null,
    delisting: false,
  };
}
