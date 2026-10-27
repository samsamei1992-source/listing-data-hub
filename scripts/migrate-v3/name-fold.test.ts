import assert from "node:assert/strict";
import test from "node:test";

import {
  chooseMergedCatalogName,
  clusterProjectNames,
  contractsDisagreeOnChain,
  fillerNameKey,
  groupsShareOneContract,
  productNameKey,
  projectNamesFold,
  sameSpelling,
} from "./name-fold";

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

const FOLD: Array<[string, string[]]> = [
  ["SPYX", ["SP500 tokenized ETF", "SP500 xStock"]],
  ["AMZNX", ["Amazon tokenized stock", "Amazon xStock"]],
  ["METAX", ["Meta tokenized stock", "Meta xStock"]],
  ["HOODX", ["Robinhood tokenized stock", "Robinhood xStock"]],
  ["MSTRX", ["MSTRX", "MicroStrategy xStock"]],
  ["AAPLX", ["Apple tokenized stock", "Apple xStock"]],
  ["TSLAX", ["TSLAX", "Tesla tokenized stock", "Tesla xStock"]],
  ["COINX", ["COINX", "Coinbase tokenized stock", "Coinbase xStock"]],
  ["CRCLX", ["CRCLX", "Circle xStock"]],
  ["NVDAX", ["NVIDIA tokenized stock", "NVIDIA xStock"]],
  ["MUB", ["Micron Technology (bStocks)", "Micron Technology Tokenized bStocks"]],
  ["CBRSB", ["Cerebras (bStocks)", "Cerebras Tokenized bStocks"]],
  ["DRAMB", ["Roundhill Memory ETF (bStocks)", "Roundhill Memory ETF Tokenized bStocks"]],
  ["QCOMB", ["Qualcomm (bStocks)", "Qualcomm Tokenized bStocks"]],
  ["SMHB", ["VanEck Semiconductor ETF (bStocks)", "VanEck Semiconductor ETF Tokenized bStocks"]],
  ["WDCB", ["Western Digital (bStocks)", "Western Digital Tokenized bStocks"]],
  ["AXTIB", ["AXT (bStocks)", "AXT Tokenized bStocks"]],
  ["GLWB", ["Corning (bStocks)", "Corning Tokenized bStocks"]],
  ["NOKB", ["Nokia (bStocks)", "Nokia Tokenized bStocks"]],
  ["SKHYB", ["SK Hynix (bStocks)", "SK Hynix Tokenized bStocks"]],
  ["ORCLB", ["Oracle (bStocks)", "Oracle Tokenized bStocks"]],
  ["EWYB", ["iShares MSCI South Korea ETF (bStocks)", "iShares MSCI South Korea ETF Tokenized bStocks"]],
  ["QNTB", ["Quantinuum (bStocks)", "Quantinuum Tokenized bStocks"]],
  ["NBISB", ["Nebius (bStocks)", "Nebius Tokenized bStocks"]],
  ["CRWVB", ["CoreWeave (bStocks)", "CoreWeave Tokenized bStocks"]],
  ["LITEB", ["Lumentum (bStocks)", "Lumentum Tokenized bStocks"]],
  ["SNDKB", ["SanDisk (bStocks)", "SanDisk Tokenized bStocks"]],
  ["COPXON", ["Global X Copper Miners Tokenized ETF", "Global X Copper Miners Tokenized ETF (Ondo)"]],
  ["TLTON", ["iShares 20 Year Treasury Bond Tokenized ETF (Ondo)", "iShares 20+ Year Treasury Bond Tokenized ETF"]],
  ["ACNON", ["Accenture (Ondo Tokenized Stock)", "Accenture Tokenized Stock (Ondo)"]],
  ["USOON", ["United States Oil Tokenized Fund", "United States Oil Tokenized Fund (Ondo)"]],
  ["SLVON", ["iShares Silver Trust Tokenized ETF", "iShares Silver Trust Tokenized ETF (Ondo)"]],
  ["UNGON", ["US Natural Gas Fund Tokenized Stock", "US Natural Gas Fund Tokenized Stock(Ondo)"]],
  ["TSMON", ["TSMC Tokenized Stock (Ondo)", "Taiwan Semiconductor Manufacturing Tokenized Stock (Ondo)"]],
  ["LAZIO", ["Lazio Fan Token", "S.S. Lazio Fan Token"]],
  ["ATM", ["Atletico De Madrid Fan Token", "Atlético de Madrid Fan Token"]],
  ["EIGEN", ["EigenCloud", "EigenLayer"]],
  ["FET", ["Artificial Superintelligence Alliance", "Fetch.Ai"]],
  ["POL", ["POL (MATIC)", "Polygon", "Polygon (prev. MATIC)"]],
  ["MAGIC", ["Magic", "Treasure"]],
  ["BURGER", ["Burger Swap", "BurgerCities"]],
  ["RBTC", ["RabBitcoin", "Rocky Rabbit"]],
  ["BRETT", ["Brett", "Brett (Based)"]],
  ["XRP", ["Ripple", "XRP"]],
  ["BUSD", ["BUSD", "Binance USD"]],
  ["SHIB", ["Shiba", "Shiba Inu"]],
  ["METIS", ["Metis", "MetisDAO"]],
  ["OOKI", ["Ooki Protocol", "OokiDAO"]],
  ["BNB", ["BNB", "Binance Coin"]],
  ["USDE", ["Ethena USDe", "USDe"]],
  ["AIXBT", ["aixbt", "aixbt by Virtuals"]],
  ["ELON", ["Dogelon", "Dogelon Mars"]],
  ["GMT", ["GMT", "STEPN"]],
  ["POPCAT", ["Popcat", "Popcat (SOL)"]],
  ["LISTA", ["Lista", "Lista DAO"]],
  ["CKB", ["CKB", "Nervos Network"]],
  ["MERL", ["Merlin", "Merlin Chain"]],
  ["AVA", ["AVA", "AVA (Travala)"]],
  ["BTTC", ["BitTorrent", "BitTorrent [New]"]],
];

const KEEP: Array<[string, string[]]> = [
  ["BNCB", ["BNB Standard Corporation (bStocks)", "CEA Industries Tokenized bStocks"]],
  ["AVNT", ["Avantis", "Veranta"]],
  ["MEGA", ["MEGA", "MegaETH"]],
  ["RON", ["Romanian Lei", "Ronin"]],
  ["BOB", ["BOB", "Bolivian boliviano"]],
  ["LIT", ["Lighter", "Litentry"]],
  ["PROS", ["Pharos", "Prosper"]],
  ["FUEL", ["Etherparty", "Fuel Network"]],
  ["AI", ["Artificial Inu", "Sleepless AI"]],
  ["BTT", ["BitTorrent", "BitTorrent [OLD]"]],
  ["OM", ["MANTRA(OLD)", "Mantra"]],
  ["KNC", ["Kyber Network Crystal", "Kyber Network Crystal v2"]],
  ["NFT", ["AINFT", "APENFT"]],
  ["GRAM", ["Gram", "Gram (prev. Toncoin)"]],
];

test("approved ticker names fold and the held names stay apart", () => {
  assert.equal(FOLD.length, 59);
  assert.equal(KEEP.length, 14);
  const missed = FOLD.filter(([symbol, names]) => !projectNamesFold(symbol, names)).map(([symbol]) => symbol);
  const folded = KEEP.filter(([symbol, names]) => projectNamesFold(symbol, names)).map(([symbol]) => symbol);
  assert.deepEqual(missed, []);
  assert.deepEqual(folded, []);
  assert.equal(productNameKey("Tesla xStock"), productNameKey("Tesla tokenized stock"));
  assert.equal(productNameKey("S.S. Lazio Fan Token"), "lazio");
  assert.equal(productNameKey("Atlético de Madrid Fan Token"), productNameKey("Atletico De Madrid Fan Token"));
});

test("a fiat name does not fold onto a crypto name, and a same-chain contract split blocks name rules", () => {
  assert.equal(projectNamesFold("RON", ["Romanian Lei", "Ronin"]), false);
  assert.equal(projectNamesFold("BOB", ["BOB", "Bolivian boliviano"]), false);
  const blocked = clusterProjectNames("TSLAX", ["Tesla xStock", "Tesla tokenized stock"], false);
  assert.equal(new Set(blocked).size, 2);
  const contracts = new Map<string, Set<string>>([
    ["TSLA", new Set(["ethereum\0aaa"])],
    ["TSLAX", new Set(["ethereum\0bbb"])],
  ]);
  assert.equal(contractsDisagreeOnChain([new Set(["TSLA"]), new Set(["TSLAX"])], contracts), true);
  contracts.set("TSLAX", new Set(["ethereum\0aaa"]));
  assert.equal(contractsDisagreeOnChain([new Set(["TSLA"]), new Set(["TSLAX"])], contracts), false);
});
