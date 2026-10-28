import assert from "node:assert/strict";
import test from "node:test";

import { marketUrl, pickAlphaContract, tradeBase } from "./links";

test("international and local trading urls", () => {
  const btc = { base: "BTC", quote: "USDT" };
  assert.equal(marketUrl("Binance", "spot", btc), "https://www.binance.com/en/trade/BTC_USDT");
  assert.equal(marketUrl("Binance", "futures", btc), "https://www.binance.com/en/futures/BTCUSDT");
  assert.equal(marketUrl("OKX", "spot", btc), "https://www.okx.com/trade-spot/btc-usdt");
  assert.equal(marketUrl("OKX", "futures", btc), "https://www.okx.com/trade-swap/btc-usdt-swap");
  assert.equal(marketUrl("Bybit", "spot", btc), "https://www.bybit.com/trade/spot/BTC/USDT");
  assert.equal(marketUrl("Bybit", "futures", btc), "https://www.bybit.com/trade/usdt/BTCUSDT");
  assert.equal(marketUrl("CoinEx", "spot", btc), "https://www.coinex.com/en/exchange/btc-usdt");
  assert.equal(marketUrl("CoinEx", "futures", btc), "https://www.coinex.com/en/futures/btc-usdt");
  assert.equal(marketUrl("LBank", "spot", btc), "https://www.lbank.com/trade/btc_usdt");
  assert.equal(marketUrl("LBank", "futures", btc), "https://www.lbank.com/futures/btcusdt");
  assert.equal(marketUrl("Ourbit", "spot", btc), "https://www.ourbit.com/exchange/BTCUSDT");
  assert.equal(marketUrl("Ourbit", "futures", btc), "https://futures.ourbit.com/exchange/BTCUSDT");
  assert.equal(marketUrl("Bitunix", "spot", btc), "https://www.bitunix.com/spot-trade/BTCUSDT");
  assert.equal(marketUrl("Bitunix", "futures", btc), "https://www.bitunix.com/contract-trade/BTCUSDT");
  assert.equal(
    marketUrl("Nobitex", "spot", { base: "btc", quote: "RLS" }),
    "https://nobitex.ir/panel/trade/BTCRLS",
  );
  assert.equal(marketUrl("Wallex", "spot", { base: "USDT", quote: "TMN" }), "https://wallex.ir/app/trade/USDTTMN");
  assert.equal(
    marketUrl("Bitpin", "spot", { base: "BTC", quote: "IRT" }),
    "https://bitpin.ir/trade/BTC_IRT/?side=buy",
  );
  assert.equal(marketUrl("Tabdeal", "spot", { base: "BTC", quote: "IRT" }), "https://tabdeal.org/panel/trade/BTC_IRT");
  assert.equal(
    marketUrl("Tabdeal", "futures", { base: "BTC", quote: "USDT" }),
    "https://tabdeal.org/panel/futures/BTCUSDT",
  );
  assert.equal(marketUrl("Bitpin", "margin", { base: "BTC", quote: "USDT" }), "https://bitpin.ir/trade/BTC_USDT/margin/");
  assert.equal(marketUrl("Bitpin", "convert", { base: "BTC", quote: "IRT" }), "https://bitpin.ir/otc/buy/BTC_IRT/");
  assert.equal(marketUrl("Nobitex", "margin", { base: "BTC", quote: "RLS" }), "https://nobitex.ir/margin");
  assert.equal(marketUrl("Tabdeal", "alpha", { base: "SBR", quote: "ETH" }), "https://tabdeal.org/tdex");
  assert.equal(marketUrl("Tabdeal", "margin", { base: "BTC", quote: "USDT" }), "https://tabdeal.org/margin");
  assert.equal(marketUrl("Tabdeal", "convert", { base: "BTC", quote: "IRT" }), "https://tabdeal.org/swap");
  assert.equal(marketUrl("Wallex", "margin", { base: "BTC", quote: "TMN" }), null);
});

test("alpha links need a chain slug and a contract", () => {
  assert.equal(
    marketUrl("Binance", "alpha", {
      base: "DNA",
      chain: "BSC",
      contract: "0xa991f61940095aea0724ef54077223b048c5cf7b",
    }),
    "https://www.binance.com/en/alpha/bsc/0xa991f61940095aea0724ef54077223b048c5cf7b",
  );
  assert.equal(marketUrl("Binance", "alpha", { base: "DNA" }), null);
  assert.equal(marketUrl("Bybit", "alpha", { base: "BTC" }), null);
  assert.equal(marketUrl("Wallex", "convert", { base: "USDT", quote: "TMN" }), null);
});

test("alpha contract prefers an unambiguous row", () => {
  const picked = pickAlphaContract([
    { chain: "Ethereum", contractAddress: "0x111", ambiguous: true },
    { chain: "BSC", contractAddress: "0x222", ambiguous: false },
  ]);
  assert.deepEqual(picked, { chain: "BSC", contract: "0x222" });
});

test("trade base follows the listed symbol", () => {
  assert.equal(
    tradeBase({ bases: ["PEPE", "1000PEPE"], symbols: ["1000PEPEUSDT"], quote: "USDT" }, "PEPE"),
    "1000PEPE",
  );
  assert.equal(tradeBase({ bases: ["PEPE"], symbols: ["PEPE-USDT"], quote: "USDT" }, "PEPE"), "PEPE");
});

test("alpha contract prefers the binance alpha source", () => {
  const picked = pickAlphaContract([
    { chain: "Ethereum", contractAddress: "0x111", ambiguous: false, source: "bitget" },
    { chain: "Tron", contractAddress: "TMac", ambiguous: false, source: "binance-alpha" },
  ]);
  assert.deepEqual(picked, { chain: "Tron", contract: "TMac" });
});
