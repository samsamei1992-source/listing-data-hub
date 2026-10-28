import assert from "node:assert/strict";
import test from "node:test";

import {
  displayName,
  firstTier1Listing,
  hiddenCounts,
  isLeveragedToken,
  isOddTicker,
  isTokenizedStock,
  junkHidden,
  junkKinds,
  nobitexStatus,
  parseShownJunk,
  persianName,
  serializeShownJunk,
  venueCounts,
} from "./board-view";
import type { TokenRow } from "./types";

function row(partial: Partial<TokenRow> & Pick<TokenRow, "token">): TokenRow {
  return {
    bases: [partial.token],
    newest: null,
    totalVolumeUsd: 0,
    cells: {},
    ...partial,
  };
}

test("odd tickers are a non-alphanumeric prefix, not a space later in the name", () => {
  assert.equal(isOddTicker("~~10150NO"), true);
  assert.equal(isOddTicker("$RIF"), true);
  assert.equal(isOddTicker("B2(OLD)"), false);
  assert.equal(isOddTicker("BNB CARD"), false);
  assert.equal(isOddTicker("1INCH"), false);
});

test("fiat rows hide and stablecoins stay", () => {
  assert.equal(junkKinds(row({ token: "EUR", name: "EUR" })).includes("fiat"), true);
  assert.equal(junkKinds(row({ token: "IRT", name: "Toman" })).includes("fiat"), true);
  assert.equal(junkKinds(row({ token: "USDT", name: "Tether" })).includes("fiat"), false);
});

test("tokenized stock uses the stored xStock, bStocks, and Ondo wording", () => {
  assert.equal(isTokenizedStock("Tesla Tokenized Stock (Ondo)"), true);
  assert.equal(isTokenizedStock("Micron Technology Tokenized bStocks"), true);
  assert.equal(isTokenizedStock("Amazon tokenized stock"), true);
  assert.equal(isTokenizedStock("SP500 tokenized ETF"), true);
  assert.equal(isTokenizedStock("Bitcoin"), false);
  assert.equal(isTokenizedStock("STXSTOCK"), false);
});

test("leveraged suffixes do not swallow Jupiter or Syrup", () => {
  assert.equal(isLeveragedToken("BTC3L", "BTC3L"), true);
  assert.equal(isLeveragedToken("ETHUP", "ETHUP"), true);
  assert.equal(isLeveragedToken("BTCDOWN", "Bitcoin Down Token"), true);
  assert.equal(isLeveragedToken("JUP", "Jupiter"), false);
  assert.equal(isLeveragedToken("SYRUP", "Maple Finance"), false);
  assert.equal(isLeveragedToken("UP", "UP"), false);
});

test("a ticker stored as its own name is not a full name", () => {
  assert.equal(displayName("SUP", "SUP"), null);
  assert.equal(displayName("BTC", "Bitcoin"), "Bitcoin");
  assert.equal(persianName("بیت‌کوین"), "بیت‌کوین");
  assert.equal(persianName("Bitcoin"), null);
  assert.equal(persianName(""), null);
});

test("junk stays hidden until its toggle is on, and the count is the group size", () => {
  const rows = [
    row({ token: "~~10150NO" }),
    row({ token: "EUR", name: "EUR" }),
    row({ token: "TSLAON", name: "Tesla Tokenized Stock (Ondo)" }),
    row({ token: "BTC", name: "Bitcoin" }),
  ];
  const hidden = parseShownJunk(null);
  assert.equal(junkHidden(junkKinds(rows[0]!), hidden), true);
  assert.equal(junkHidden(junkKinds(rows[3]!), hidden), false);
  const counts = hiddenCounts(rows, hidden);
  assert.equal(counts.odd, 1);
  assert.equal(counts.fiat, 1);
  assert.equal(counts.stock, 1);
  assert.equal(counts.total, 3);
  const showingOdd = parseShownJunk("odd");
  assert.equal(serializeShownJunk(showingOdd), "odd");
  assert.equal(junkHidden(junkKinds(rows[0]!), showingOdd), false);
  assert.equal(hiddenCounts(rows, showingOdd).total, 2);
});

test("Nobitex status is the book, then convert-only, then absent", () => {
  const listed = row({
    token: "BTC",
    cells: { "Nobitex|spot": { volumeUsd: 1, listingDate: "2018-03-03", symbols: ["btc-usdt"], bases: ["BTC"] } },
    nobitexConvertOnly: true,
  });
  const convert = row({ token: "MKR", cells: {}, nobitexConvertOnly: true });
  const absent = row({ token: "PEPE", cells: {} });
  assert.equal(nobitexStatus(listed), "listed");
  assert.equal(nobitexStatus(convert), "convert-only");
  assert.equal(nobitexStatus(absent), "not-listed");
});

test("venue counts and the first tier-1 date ignore later tiers", () => {
  const sample = row({
    token: "PEPE",
    cells: {
      "Binance|spot": { volumeUsd: 10, listingDate: "2024-11-02", symbols: ["PEPEUSDT"], bases: ["PEPE"] },
      "Binance|alpha": { volumeUsd: 4, listingDate: "2024-11-01", symbols: ["ALPHA"], bases: ["PEPE"] },
      "OKX|spot": { volumeUsd: 3, listingDate: "2025-01-01", symbols: ["PEPE-USDT"], bases: ["PEPE"] },
      "LBank|spot": { volumeUsd: 2, listingDate: "2023-01-01", symbols: ["pepe"], bases: ["PEPE"] },
      "Nobitex|spot": { volumeUsd: null, listingDate: "2024-05-28", symbols: ["pepe-usdt"], bases: ["PEPE"] },
    },
  });
  assert.deepEqual(venueCounts(sample), { tier1: 2, tier2: 1, iranian: 1 });
  assert.equal(firstTier1Listing(sample), "2024-11-01");
});
