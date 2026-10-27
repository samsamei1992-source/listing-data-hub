import assert from "node:assert/strict";
import test from "node:test";

import { resolveFa, useNobitexNames } from "../alpha/fa-generate";
import {
  classifyNobitexSymbol,
  fetchNobitexContent,
  nobitexCanonical,
  nobitexDisplayFaName,
} from "./nobitex-content";

test("multiplier prefixes use altSymbol and the Persian prefix comes off the asset name", () => {
  assert.deepEqual(classifyNobitexSymbol("1k_shib", "shib"), { kind: "multiplier", factor: 1000, base: "SHIB" });
  assert.deepEqual(classifyNobitexSymbol("100k_floki", "floki"), { kind: "multiplier", factor: 100_000, base: "FLOKI" });
  assert.deepEqual(classifyNobitexSymbol("1m_btt", "btt"), { kind: "multiplier", factor: 1_000_000, base: "BTT" });
  assert.deepEqual(classifyNobitexSymbol("1m_nft", "nft"), { kind: "multiplier", factor: 1_000_000, base: "NFT" });
  assert.deepEqual(classifyNobitexSymbol("1b_babydoge", "babydoge"), { kind: "multiplier", factor: 1_000_000_000, base: "BABYDOGE" });
  assert.equal(nobitexCanonical("1k_shib", "shib"), "SHIB");
  assert.equal(nobitexDisplayFaName("1k_شیبا"), "شیبا");
  assert.equal(nobitexDisplayFaName("100K_فلوکی"), "فلوکی");
  assert.equal(nobitexDisplayFaName("1B_بیبی دوج"), "بیبی دوج");
  assert.equal(nobitexDisplayFaName("بیت‌کوین"), "بیت‌کوین");
});

test("rls/irt is the toman quote, not a multiplier, and a mismatched altSymbol is not folded", () => {
  assert.deepEqual(classifyNobitexSymbol("rls", "irt"), { kind: "quote", alt: "irt" });
  assert.equal(nobitexCanonical("rls", "irt"), "RLS");
  assert.equal(classifyNobitexSymbol("1k_shib", "doge").kind, "mismatch");
  assert.equal(nobitexCanonical("1k_shib", "doge"), "1K_SHIB");
  assert.equal(classifyNobitexSymbol("btc", null).kind, "plain");
  assert.equal(nobitexCanonical("btc", null), "BTC");
});

test("pages are followed until the reported total is in hand", async () => {
  const page = (start: number, symbols: string[], total: number) => ({
    data: symbols.map((symbol) => ({
      name: symbol.toUpperCase(),
      symbol,
      altSymbol: null,
      faName: "نام",
      listingDate: null,
      keywords: null,
      toBeListed: false,
      category: [],
    })),
    meta: { pagination: { start, limit: 2, total } },
  });
  const rows = await fetchNobitexContent(async (url) => {
    const start = Number(new URL(url).searchParams.get("pagination[start]"));
    if (start === 0) return page(0, ["btc", "eth"], 3);
    if (start === 2) return page(2, ["usdt"], 3);
    return page(start, [], 3);
  });
  assert.deepEqual(rows.map((row) => row.symbol), ["btc", "eth", "usdt"]);
  assert.equal(rows[0]?.canonical, "BTC");
  assert.equal(rows[0]?.toBeListed, false);
});

test("a short page is not stored as a complete catalog", async () => {
  await assert.rejects(
    () => fetchNobitexContent(async () => ({
      data: [{ name: "Bitcoin", symbol: "btc", faName: "بیت‌کوین", toBeListed: false, category: [] }],
      meta: { pagination: { start: 0, limit: 500, total: 2 } },
    })),
    /returned 1 of 2/,
  );
});

test("Nobitex faName is learned before the reference file", () => {
  useNobitexNames([{ symbol: "ZZTEST", enName: "Wondercoin", faName: "واندرکوین" }]);
  try {
    const fa = resolveFa({
      canonical: "ZZTEST",
      onchainName: "",
      liveName: "",
      liveSymbol: "",
      liveSource: "generated",
      liveEn: "Wondercoin",
    });
    assert.equal(fa.faName, "واندرکوین");
  } finally {
    useNobitexNames([]);
  }
});
