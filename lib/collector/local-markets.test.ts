import assert from "node:assert/strict";
import test from "node:test";

import {
  bitpinConvertRows,
  bitpinMarginRows,
  nobitexMarginRows,
  tabdealConvertRows,
  tabdealMarginRows,
  tdexRows,
  wallexMarginRows,
} from "./local-markets";

const when = new Date("2026-10-21T00:00:00Z");

test("nobitex margin stays margin and keeps leverage", () => {
  const rows = nobitexMarginRows(
    {
      status: "ok",
      markets: {
        BTCIRT: { srcCurrency: "btc", dstCurrency: "rls", maxLeverage: "5", buyEnabled: true, sellEnabled: true },
        DEADUSDT: { srcCurrency: "dead", dstCurrency: "usdt", maxLeverage: "2", buyEnabled: false, sellEnabled: false },
      },
    },
    when,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.market, "margin");
  assert.equal(rows[0]?.base, "BTC");
  assert.equal(rows[0]?.quote, "RLS");
  assert.equal(rows[0]?.maxLeverage, 5);
});

test("wallex margin uses the credit ratio as leverage", () => {
  const rows = wallexMarginRows(
    { result: [{ symbol: "BTCTMN", base: "BTC", quote: "TMN", max_risk_coef: "10" }] },
    when,
  );
  assert.equal(rows[0]?.exchange, "Wallex");
  assert.equal(rows[0]?.market, "margin");
  assert.equal(rows[0]?.maxLeverage, 10);
});

test("bitpin margin skips markets that are not open", () => {
  const rows = bitpinMarginRows(
    [
      { market: { code: "BTC_USDT" }, max_leverage: "80.0", state: "global_active" },
      { market: { code: "ETH_USDT" }, max_leverage: "5", state: "read_only" },
    ],
    when,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.symbol, "BTC_USDT");
  assert.equal(rows[0]?.market, "margin");
  assert.equal(rows[0]?.maxLeverage, 80);
});

test("bitpin convert keeps otc markets and the order-book quote turnover", () => {
  const rows = bitpinConvertRows(
    {
      results: [
        {
          code: "BTC_IRT",
          otc_tradable: true,
          currency1: { code: "BTC" },
          currency2: { code: "IRT" },
          order_book_info: { value: "1000" },
          volume_24h: "999999999999",
        },
        { code: "TEST_IRT", otc_tradable: true, for_test: true, currency1: { code: "TEST" }, currency2: { code: "IRT" } },
        { code: "NO_IRT", otc_tradable: false, currency1: { code: "NO" }, currency2: { code: "IRT" } },
      ],
    },
    when,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.market, "convert");
  assert.equal(rows[0]?.volumeQuote, 1000);
});

test("tabdeal margin keeps the published pair and leverage", () => {
  const rows = tabdealMarginRows(
    [
      {
        pair: { symbol: "BTC_USDT", symbol_fa: "بیت کوین-تتر" },
        leverage: "10",
        first_currency_config: { currency: { symbol: "BTC" } },
        second_currency_config: { currency: { symbol: "USDT" } },
      },
      {
        pair: { symbol: "USDT_IRT" },
        leverage: "5",
        first_currency_config: { currency: { symbol: "USDT" } },
        second_currency_config: { currency: { symbol: "IRT" } },
      },
      { pair: { symbol: "NO_PAIR" }, leverage: "3" },
    ],
    when,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.exchange, "Tabdeal");
  assert.equal(rows[0]?.market, "margin");
  assert.equal(rows[0]?.symbol, "BTC_USDT");
  assert.equal(rows[0]?.base, "BTC");
  assert.equal(rows[0]?.quote, "USDT");
  assert.equal(rows[0]?.maxLeverage, 10);
  assert.equal(rows[1]?.maxLeverage, 5);
});

test("tabdeal convert follows the swap genre graph and the forbidden list", () => {
  const payload = {
    currencies: [
      { symbol: "BTC", genre: "COIN", active: true, swappable: true, show_for_swap: true },
      { symbol: "USDT", genre: "USDT", active: true, swappable: true, show_for_swap: true },
      { symbol: "IRT", genre: "IRT", active: true, swappable: true, show_for_swap: true },
      { symbol: "DEAD", genre: "COIN", active: false, swappable: true, show_for_swap: true },
      { symbol: "USTC", genre: "COIN", active: true, swappable: true, show_for_swap: true },
      { symbol: "LUNA", genre: "LUNA", active: true, swappable: true, show_for_swap: true },
    ],
    pairs_as_dict: {
      IRT: ["COIN"],
      USDT: ["COIN", "LUNA"],
      COIN: ["USDT", "IRT"],
      LUNA: ["USDT"],
    },
    forbidden_swaps: [
      { from_currency: null, to_currency: { symbol: "USTC" } },
      { from_currency: { symbol: "USDT" }, to_currency: { symbol: "IRT" } },
    ],
  };
  const rows = tabdealConvertRows(payload, when);
  const symbols = rows.map((row) => row.symbol).sort();
  assert.deepEqual(symbols, ["BTC_IRT", "BTC_USDT", "LUNA_USDT"]);
  assert.ok(rows.every((row) => row.market === "convert" && row.exchange === "Tabdeal"));
  assert.equal(rows[0]?.volumeQuote, null);
});

test("tdex is tabdeal alpha, one row per base asset", () => {
  const rows = tdexRows(
    {
      ETH: [{ currency_symbol: "SBR", active: true, can_buy: true, can_sell: false }],
      BNB: [{ currency_symbol: "FU", active: false, can_buy: true, can_sell: true }],
      S: [{ currency_symbol: "LUMOS", active: true, can_buy: false, can_sell: false }],
    },
    when,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.exchange, "Tabdeal");
  assert.equal(rows[0]?.market, "alpha");
  assert.equal(rows[0]?.symbol, "SBR_ETH");
  assert.equal(rows[0]?.quote, "ETH");
});
