import assert from "node:assert/strict";
import test from "node:test";

import { chooseMergedCatalogName, fillerNameKey, groupsShareOneContract, sameSpelling } from "./name-fold";

test("filler words fold name variants and leave different projects apart", () => {
  assert.equal(fillerNameKey("Immutable X"), fillerNameKey("Immutable"));
  assert.equal(fillerNameKey("The Graph"), fillerNameKey("Graph"));
  assert.equal(fillerNameKey("Amp Token"), fillerNameKey("Amp"));
  assert.equal(fillerNameKey("1inch Network"), fillerNameKey("1inch"));
  assert.equal(fillerNameKey("Baby Doge Coin"), fillerNameKey("Babydoge"));
  assert.equal(fillerNameKey("Basic Attention Token"), fillerNameKey("Basic Attention"));
  assert.notEqual(fillerNameKey("Fuel Network"), fillerNameKey("Etherparty"));
  assert.equal(sameSpelling("KuCoin Token", "KucoinToken"), true);
  assert.equal(sameSpelling("Immutable", "Immutable X"), true);
  assert.equal(sameSpelling("Fuel Network", "Etherparty"), false);
  assert.notEqual(fillerNameKey("Artificial Inu"), fillerNameKey("Sleepless AI"));
  assert.equal(fillerNameKey("X"), "x");
});

test("a shared contract folds merged tickers, and one ticker with two names does not", () => {
  const contracts = new Map<string, Set<string>>([
    ["RENDER", new Set(["ethereum\0abc"])],
    ["RNDR", new Set(["ethereum\0abc"])],
    ["FUEL", new Set(["ethereum\0fuel"])],
  ]);
  assert.equal(
    groupsShareOneContract([new Set(["RENDER"]), new Set(["RNDR"])], contracts),
    true,
  );
  assert.equal(
    groupsShareOneContract([new Set(["FUEL"]), new Set(["FUEL"])], contracts),
    false,
  );
  assert.equal(
    groupsShareOneContract([new Set(["RENDER"]), new Set(["FUEL"])], contracts),
    false,
  );
});

test("a merge keeps the exchange's current ticker name", () => {
  const when = new Date("2026-10-26T17:16:40.416Z");
  const rows = [
    { symbol: "RENDER", faName: "رندر", faSymbol: null, enName: "Render", checkedAt: when },
    { symbol: "RNDR", faName: "رندر توکن", faSymbol: null, enName: "RNDR", checkedAt: when },
  ];
  const chosen = chooseMergedCatalogName(rows, "RENDER", new Set(["RENDER"]), new Map([["RNDR", "RENDER"]]));
  assert.equal(chosen?.kept.faName, "رندر");
  assert.deepEqual(chosen?.dropped.map((row) => row.symbol), ["RNDR"]);

  const clash = chooseMergedCatalogName(
    [
      { symbol: "FUEL", faName: "فیول", faSymbol: null, enName: "Fuel Network", checkedAt: when },
      { symbol: "FUEL", faName: "اترپارتی", faSymbol: null, enName: "Etherparty", checkedAt: when },
    ],
    "FUEL",
    new Set(["FUEL"]),
    new Map(),
  );
  assert.equal(clash, null);
});
