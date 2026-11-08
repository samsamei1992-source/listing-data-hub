import assert from "node:assert/strict";
import test from "node:test";

import {
  englishText,
  generateFaName,
  isHoldoutSymbol,
  isNonLatinTicker,
  learnLexicon,
  loadReference,
  normFa,
  priorityRows,
  resolveFa,
  spellSymbol,
  withReference,
} from "./fa-generate";
import { chooseFa } from "./text";

test("a verified project name rejects labels from a different same-symbol project", () => {
  const choice = resolveFa({ canonical: "DNA", onchainName: "DNA", liveName: "اشتباه", liveSymbol: "اشتباه",
    liveSource: "catalog", liveEn: "Different Project", verifiedName: "NeoSoul" });
  assert.equal(choice.enName, "NeoSoul");
  assert.notEqual(choice.faName, "اشتباه");
  assert.notEqual(choice.faSymbol, "اشتباه");
});

test("a ticker-only catalog name does not hide a collected project name", () => {
  const choice = resolveFa({ canonical: "NOVEL", onchainName: "Useful Project", liveName: "", liveSymbol: "", liveSource: "", liveEn: "NOVEL" });
  assert.equal(choice.enName, "Useful Project");
});

test("rule-only names follow the exchange pattern", () => {
  const empty = new Map<string, string>();
  const name = (en: string, symbol: string) => generateFaName(en, symbol, empty);
  assert.equal(name("ai16z", "AI16Z"), "ای آی ۱۶ زد");
  assert.equal(name("Nillion", "NIL"), "نیلیون");
  assert.equal(name("Caldera", "ERA"), "کالدرا");
  assert.equal(name("Treehouse", "TREE"), "تری‌هاوس");
  assert.equal(name("0G", "0G"), "زیروجی");
  assert.equal(name("Mira", "MIRA"), "میرا");
  assert.equal(name("Sophon", "SOPH"), "سوفون");
  assert.equal(name("MyShell", "SHELL"), "مای‌شل");
  assert.equal(name("Lista DAO", "LISTA"), "لیستا دائو");
  assert.equal(name("Bitcoin", "BTC"), "بیت‌کوین");
  assert.equal(name("Dogecoin", "DOGE"), "دوج‌کوین");
  assert.equal(name("Uniswap", "UNI"), "یونی‌سواپ");
  assert.equal(name("1inch Network", "1INCH"), "وان اینچ نتورک");
  assert.equal(name("API3", "API3"), "ای پی آی ۳");
  assert.equal(spellSymbol("GMX"), "جی ام ایکس");
  assert.equal(spellSymbol("0G"), "زیروجی");
  assert.equal(spellSymbol("1k_SHIB"), "1k_اس اچ آی بی");
  assert.equal(normFa("بیت‌کوین"), normFa("بیت کوین"));
});

test("a listed ticker keeps the exchange, and a new ticker is generated", () => {
  const trump = resolveFa({
    canonical: "TRUMP",
    onchainName: "",
    liveName: "",
    liveSymbol: "",
    liveSource: "",
    liveEn: "",
  });
  assert.equal(trump.faSource, "bitpin");
  assert.equal(trump.faName, "ترامپ");
  assert.equal(trump.faSymbolSource, "generated");
  assert.equal(trump.faSymbol, spellSymbol("TRUMP"));

  const shell = resolveFa({
    canonical: "SHELL",
    onchainName: "MyShell Token",
    liveName: "",
    liveSymbol: "",
    liveSource: "",
    liveEn: "",
  });
  assert.equal(shell.faSource, "tabdeal");
  assert.equal(shell.faName, "مای‌شل");

  const live = resolveFa({
    canonical: "TRUMP",
    onchainName: "",
    liveName: "ترامپ رسمی",
    liveSymbol: "",
    liveSource: "nobitex",
    liveEn: "Official Trump",
  });
  assert.equal(live.faSource, "nobitex");
  assert.equal(live.faName, "ترامپ رسمی");
  assert.equal(live.faSymbolSource, "generated");

  const fresh = resolveFa({
    canonical: "ZZNEW",
    onchainName: "New Protocol",
    liveName: "",
    liveSymbol: "",
    liveSource: "",
    liveEn: "",
  });
  assert.equal(fresh.faSource, "generated");
  assert.equal(fresh.faSymbolSource, "generated");
  assert.equal(fresh.faName, "نیو پروتکل");
  assert.equal(fresh.faSymbol, "زد زد ان ای دابلیو");
});

test("a non-Latin ticker is named only from an English name we already have", () => {
  assert.equal(isNonLatinTicker("龙虾"), true);
  assert.equal(isNonLatinTicker("人生K线"), true);
  assert.equal(isNonLatinTicker("PEPE"), false);
  assert.equal(englishText("人生K线"), "");
  assert.equal(englishText("K"), "");

  const blank = resolveFa({
    canonical: "龙虾",
    onchainName: "",
    liveName: "",
    liveSymbol: "",
    liveSource: "generated",
    liveEn: "",
  });
  assert.equal(blank.faName, "");
  assert.equal(blank.faSymbol, "");
  assert.equal(blank.enName, "");

  const strayLetter = resolveFa({
    canonical: "人生K线",
    onchainName: "人生K线",
    liveName: "",
    liveSymbol: "",
    liveSource: "generated",
    liveEn: "人生K线",
  });
  assert.equal(strayLetter.faName, "");
  assert.equal(strayLetter.faSymbol, "");

  const named = resolveFa({
    canonical: "哈基米",
    onchainName: "",
    liveName: "",
    liveSymbol: "",
    liveSource: "generated",
    liveEn: "Hakimi",
  });
  assert.equal(named.faSource, "generated");
  assert.equal(named.enName, "Hakimi");
  assert.ok(named.faName.length > 0);
  assert.equal(named.faSymbol, "");

  const listed = resolveFa({
    canonical: "币安人生",
    onchainName: "",
    liveName: "",
    liveSymbol: "",
    liveSource: "generated",
    liveEn: "",
  });
  assert.equal(listed.faSource, "nobitex");
  assert.equal(listed.faName, "بایننس لایف");
  assert.equal(listed.enName, "BinanceLife");
  assert.equal(listed.faSymbol, "");
});

function ratio(left: string, right: string): number {
  const total = left.length + right.length;
  if (!total) return 1;
  return (2 * matchCount(left, right)) / total;
}

function matchCount(left: string, right: string): number {
  if (!left.length || !right.length) return 0;
  let best = 0;
  let bestI = 0;
  let bestJ = 0;
  const row = new Array<number>(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = 0;
    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j];
      row[j] = left[i - 1] === right[j - 1] ? previous + 1 : 0;
      if (row[j] > best) {
        best = row[j];
        bestI = i - best;
        bestJ = j - best;
      }
      previous = current;
    }
  }
  if (!best) return 0;
  return best
    + matchCount(left.slice(0, bestI), right.slice(0, bestJ))
    + matchCount(left.slice(bestI + best), right.slice(bestJ + best));
}

test("a nobitex reference row beats a live bitpin hit while nobitex is absent from the cache", () => {
  const hits = withReference("LISTA", [
    { exchange: "bitpin", symbol: "LISTA", faName: "لیستا دائو", faSymbol: "", enName: "Lista DAO" },
  ]);
  const chosen = chooseFa("LISTA", hits);
  assert.equal(chosen.faSource, "nobitex");
  assert.equal(chosen.faName, "لیستا دائو");
});

test("holdout names match the reference closely without seeing those pairs", () => {
  const rows = priorityRows(loadReference());
  const train = rows.filter((row) => !isHoldoutSymbol(row.symbol));
  const hold = rows.filter((row) => isHoldoutSymbol(row.symbol));
  const lexicon = learnLexicon(train);
  let exact = 0;
  let normalized = 0;
  let close = 0;
  const misses: string[] = [];
  for (const row of hold) {
    const got = generateFaName(row.enName, row.symbol, lexicon);
    if (got.trim() === row.faName.trim()) {
      exact += 1;
      normalized += 1;
      close += 1;
      continue;
    }
    if (normFa(got) === normFa(row.faName)) {
      normalized += 1;
      close += 1;
      continue;
    }
    const score = ratio(normFa(got), normFa(row.faName));
    if (score >= 0.8) close += 1;
    else if (misses.length < 8) misses.push(`${score.toFixed(2)} ${row.symbol} ${row.faName} || ${got}`);
  }
  const n = hold.length;
  assert.ok(n > 100, `holdout too small: ${n}`);
  assert.ok(exact / n >= 0.3, `exact ${(exact / n).toFixed(3)} ${exact}/${n}\n${misses.join("\n")}`);
  assert.ok(normalized / n >= 0.35, `norm ${(normalized / n).toFixed(3)}`);
  assert.ok(close / n >= 0.65, `close ${(close / n).toFixed(3)}\n${misses.join("\n")}`);
});
