import assert from "node:assert/strict";
import test from "node:test";

import { coinbaseFuturesRows, coinbaseSpotRows } from "./coinbase";

const when = new Date("2026-12-27T00:00:00Z");

test("Coinbase spot keeps online non-disabled pairs", () => {
  const rows = coinbaseSpotRows(
    {
      products: [
        {
          product_id: "BTC-USD",
          status: "online",
          is_disabled: false,
          trading_disabled: false,
          base_currency_id: "BTC",
          quote_currency_id: "USD",
          new_at: "2023-01-01T00:00:00Z",
          approximate_quote_24h_volume: "210121546.37",
        },
        {
          product_id: "ETH-USDC",
          status: "online",
          is_disabled: false,
          trading_disabled: false,
          base_currency_id: "eth",
          quote_currency_id: "usdc",
          approximate_quote_24h_volume: "12.5",
        },
        {
          product_id: "DAI-USD",
          status: "delisted",
          is_disabled: false,
          trading_disabled: true,
          base_currency_id: "DAI",
          quote_currency_id: "USD",
        },
        {
          product_id: "OFF-USD",
          status: "online",
          is_disabled: true,
          trading_disabled: false,
          base_currency_id: "OFF",
          quote_currency_id: "USD",
        },
      ],
    },
    when,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.exchange, "Coinbase");
  assert.equal(rows[0]?.market, "spot");
  assert.equal(rows[0]?.symbol, "BTC-USD");
  assert.equal(rows[0]?.base, "BTC");
  assert.equal(rows[0]?.quote, "USD");
  assert.equal(rows[0]?.listingDate, "2023-01-01");
  assert.equal(rows[0]?.volumeQuote, 210121546.37);
  assert.equal(rows[1]?.base, "ETH");
  assert.equal(rows[1]?.quote, "USDC");
});

test("Coinbase futures keeps crypto contracts and derives the base from contract_root_unit", () => {
  const rows = coinbaseFuturesRows(
    {
      products: [
        {
          product_id: "BIP-20DEC30-CDE",
          is_disabled: false,
          trading_disabled: false,
          base_currency_id: "",
          quote_currency_id: "USD",
          new_at: "2025-07-18T13:00:00Z",
          approximate_quote_24h_volume: "83795949.95",
          future_product_details: {
            contract_root_unit: "BTC",
            non_crypto: false,
            futures_asset_type: "FUTURES_ASSET_TYPE_CRYPTO",
          },
        },
        {
          product_id: "ET-29JAN27-CDE",
          is_disabled: false,
          base_currency_id: "ETH",
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "",
            non_crypto: false,
            futures_asset_type: "FUTURES_ASSET_TYPE_CRYPTO",
          },
        },
        {
          product_id: "DEAD-20DEC30-CDE",
          is_disabled: true,
          base_currency_id: "",
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "SOL",
            non_crypto: false,
            futures_asset_type: "FUTURES_ASSET_TYPE_CRYPTO",
          },
        },
      ],
    },
    when,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.exchange, "Coinbase");
  assert.equal(rows[0]?.market, "futures");
  assert.equal(rows[0]?.symbol, "BIP-20DEC30-CDE");
  assert.equal(rows[0]?.base, "BTC");
  assert.equal(rows[0]?.quote, "USD");
  assert.equal(rows[0]?.listingDate, "2025-07-18");
  assert.equal(rows[0]?.volumeQuote, 83795949.95);
  assert.equal(rows[1]?.base, "ETH");
});

test("Coinbase futures skips CDE* equity and other non-crypto contracts", () => {
  const rows = coinbaseFuturesRows(
    {
      products: [
        {
          product_id: "AAPL-31JAN89-CDE",
          is_disabled: false,
          base_currency_id: "",
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "CDEAAPL",
            non_crypto: true,
            futures_asset_type: "FUTURES_ASSET_TYPE_STOCKS",
          },
        },
        {
          product_id: "CDEAAPL",
          is_disabled: false,
          base_currency_id: "AAPL",
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "AAPL",
            non_crypto: true,
            futures_asset_type: "FUTURES_ASSET_TYPE_STOCKS",
          },
        },
        {
          product_id: "GOL-27JAN27-CDE",
          is_disabled: false,
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "CDEGLD",
            non_crypto: true,
            futures_asset_type: "FUTURES_ASSET_TYPE_METALS",
          },
        },
        {
          product_id: "SOL-29JAN27-CDE",
          is_disabled: false,
          quote_currency_id: "USD",
          future_product_details: {
            contract_root_unit: "SOL",
            non_crypto: false,
            futures_asset_type: "FUTURES_ASSET_TYPE_CRYPTO",
          },
        },
      ],
    },
    when,
  );
  assert.deepEqual(
    rows.map((row) => row.base),
    ["SOL"],
  );
  assert.equal(rows[0]?.symbol, "SOL-29JAN27-CDE");
});
