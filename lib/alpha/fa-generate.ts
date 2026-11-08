import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * Persian display names follow the Iranian exchanges: a phonetic reading of the
 * English project name, not a translation. The reference file is the evidence.
 * No catalog publishes a Persian ticker, so fa_symbol is the letter-by-letter
 * reading of the Latin symbol (Bitpin `ai16z` → ای آی ۱۶ زد, Nobitex `API3`).
 */

const ZWNJ = "\u200c";
const PERSIAN = /[\u0600-\u06FF]/;
const DIGITS = "۰۱۲۳۴۵۶۷۸۹";

const LETTERS: Record<string, string> = {
  a: "ای", b: "بی", c: "سی", d: "دی", e: "ای", f: "اف", g: "جی",
  h: "اچ", i: "آی", j: "جی", k: "کی", l: "ال", m: "ام", n: "ان",
  o: "او", p: "پی", q: "کیو", r: "آر", s: "اس", t: "تی", u: "یو",
  v: "وی", w: "دابلیو", x: "ایکس", y: "وای", z: "زد",
};

/** Whole words the four catalogs render the same way. */
const CLOSED: Record<string, string> = {
  token: "توکن", coin: "کوین", network: "نتورک", protocol: "پروتکل",
  dao: "دائو", finance: "فایننس", financial: "فایننشال", swap: "سواپ",
  ai: "ای آی", chain: "چین", cash: "کش", gold: "گلد", wallet: "ولت",
  games: "گیمز", game: "گیم", capital: "کپیتال", labs: "لبز",
  world: "ورلد", meta: "متا", plus: "پلاس", inu: "اینو", baby: "بیبی",
  classic: "کلاسیک", pro: "پرو", net: "نت", wrapped: "رپد",
  digital: "دیجیتال", index: "ایندکس", layer: "لیر", zero: "زیرو",
  cloud: "کلاود", house: "هاوس", link: "لینک", meme: "میم", of: "آف",
  the: "د", by: "بای", and: "اند", new: "نیو", super: "سوپر",
  dot: "دات", gpt: "جی پی تی", inch: "اینچ", club: "کلاب", cat: "کت",
  dog: "داگ", doge: "دوج", pay: "پی", fi: "فای", sync: "سینک",
  empire: "امپایر", verse: "ورس", pad: "پد", hub: "هاب", mini: "مینی",
  official: "آفیشیال", my: "مای", usd: "یو اس دی", "1": "وان",
};

/** Boilerplate tokenized-stock titles drop. Real project words stay. */
const DROP = new Set([
  "tokenized", "stock", "stocks", "bstock", "bstocks", "xstock", "xstocks",
  "inc", "ltd", "corp", "corporation", "plc",
]);

const FUSED = ["coin", "token", "swap", "chain", "link", "cash", "dao", "network", "protocol", "finance", "inu", "gold", "verse", "pad", "hub", "house", "fi"];

const DIGRAPHS: [string, string][] = [
  ["tion", "شن"], ["sion", "ژن"], ["ough", "او"], ["aught", "ات"], ["eigh", "ای"],
  ["igh", "ای"], ["sch", "ش"], ["tch", "چ"], ["dge", "ج"], ["que", "ک"],
  ["ck", "ک"], ["ch", "چ"], ["sh", "ش"], ["th", "ت"], ["ph", "ف"], ["wh", "و"],
  ["qu", "کو"], ["gh", ""], ["kn", "ن"], ["wr", "ر"], ["oo", "و"], ["ee", "ی"],
  ["ea", "ی"], ["ai", "ای"], ["ay", "ی"], ["ey", "ی"], ["oy", "وی"], ["oi", "وی"],
  ["au", "او"], ["aw", "او"], ["ou", "او"], ["ow", "او"], ["ie", "ی"],
  ["oa", "و"], ["eu", "یو"], ["ui", "وی"],
];

const CONS: Record<string, string> = {
  b: "ب", c: "ک", d: "د", f: "ف", g: "گ", h: "ه", j: "ج", k: "ک", l: "ل",
  m: "م", n: "ن", p: "پ", q: "ک", r: "ر", s: "س", t: "ت", v: "و", w: "و",
  x: "کس", y: "ی", z: "ز",
};

const LONG: Record<string, string> = { a: "ای", e: "ی", i: "آی", o: "او", u: "یو" };
const SOURCE_ORDER = ["nobitex", "wallex", "bitpin", "tabdeal"];

export type FaRef = {
  source: string;
  symbol: string;
  enName: string;
  faName: string;
};

export type FaChoice = {
  faName: string;
  faSymbol: string;
  faSource: string;
  faSymbolSource: string;
  enName: string;
};

function persianDigits(value: string): string {
  return value.replace(/[0-9]/g, (digit) => DIGITS[Number(digit)] ?? digit);
}

function hasPersian(value: string): boolean {
  return PERSIAN.test(value);
}

/** Chinese and other CJK tickers. A stray Latin letter inside one (`人生K线`) does not make it Latin. */
export function isNonLatinTicker(symbol: string): boolean {
  return /[\u3400-\u9fff]/.test(symbol);
}

/** An English name we already stored. CJK text and single letters are not names. */
export function englishText(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!/[A-Za-z]{2,}/.test(trimmed)) return "";
  if (/[\u3400-\u9fff]/.test(trimmed)) return "";
  return trimmed;
}

function pureFa(value: string): boolean {
  return PERSIAN.test(value) && !/[A-Za-z0-9()]/.test(value);
}

/** ZWNJ, Arabic yeh/kaf, and diacritics fold so بیت‌کوین and بیت کوین compare equal. */
export function normFa(value: string): string {
  return value
    .replaceAll(ZWNJ, " ")
    .replaceAll("ي", "ی")
    .replaceAll("ك", "ک")
    .replaceAll("ة", "ه")
    .replaceAll("أ", "ا")
    .replaceAll("إ", "ا")
    .replaceAll("آ", "ا")
    .replace(/[ًٌٍَُِّْٰٔ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normEn(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replaceAll("&", " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Deterministic 20% split. Same symbol always lands in the same side. */
export function isHoldoutSymbol(symbol: string): boolean {
  const hex = createHash("sha256").update(symbol).digest("hex");
  return Number.parseInt(hex.slice(0, 2), 16) % 5 === 0;
}

/** Letter-by-letter ticker. A leading 0 is «زیرو». A `1k_` / `1m_` prefix stays Latin. */
export function spellSymbol(symbol: string): string {
  const multiplier = symbol.match(/^(\d+[kKmMbB]_)(.+)$/);
  const prefix = multiplier ? multiplier[1] : "";
  const body = multiplier ? multiplier[2] : symbol;
  const zero = body.match(/^0([A-Za-z]+)$/);
  if (zero) {
    const rest = zero[1];
    const spelled = [...rest].map((letter) => LETTERS[letter.toLowerCase()] ?? letter).join(" ");
    return prefix + (rest.length === 1 ? `زیرو${spelled}` : `زیرو ${spelled}`);
  }
  const parts: string[] = [];
  let index = 0;
  while (index < body.length) {
    const char = body[index];
    if (char >= "0" && char <= "9") {
      let end = index;
      while (end < body.length && body[end] >= "0" && body[end] <= "9") end += 1;
      parts.push(persianDigits(body.slice(index, end)));
      index = end;
      continue;
    }
    if (/[A-Za-z]/.test(char)) parts.push(LETTERS[char.toLowerCase()] ?? char);
    index += 1;
  }
  return (prefix + parts.join(" ")).trim();
}

function isAcronym(token: string): boolean {
  if (!/^[0-9A-Za-z]{2,6}$/.test(token)) return false;
  if (/^\d+$/.test(token) || /^0[A-Za-z]+$/.test(token)) return false;
  const letters = [...token].filter((char) => /[A-Za-z]/.test(char));
  if (!letters.length) return false;
  const upper = [...token].every((char) => char === char.toUpperCase() && /[0-9A-Z]/.test(char));
  const hasDigit = /\d/.test(token);
  if (!upper) return hasDigit && token.length <= 6;
  if (hasDigit) return true;
  const vowels = letters.filter((char) => "aeiou".includes(char.toLowerCase())).length;
  return vowels === 0 || (letters.length <= 3 && vowels <= 1);
}

function splitFused(token: string): string[] | null {
  const low = token.toLowerCase();
  if (CLOSED[low]) return null;
  const suffixes = [...FUSED].sort((a, b) => b.length - a.length);
  for (const suffix of suffixes) {
    if (low.endsWith(suffix) && low.length - suffix.length >= 3) {
      return [low.slice(0, -suffix.length), suffix];
    }
  }
  return null;
}

export function englishTokens(name: string, symbol: string): string[] {
  const text = (name || "").replace(/\([^)]*\)/g, " ").replaceAll("&", " and ").replace(/[._:/]+/g, " ");
  const raw: string[] = [];
  for (const piece of text.split(/[^0-9A-Za-z]+/)) {
    if (!piece) continue;
    if (/^0[A-Za-z]+$/.test(piece)) {
      raw.push(piece);
      continue;
    }
    const split = piece
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
    for (const bit of split.split(/\s+/)) {
      if (!bit) continue;
      const lead = bit.match(/^(\d)([A-Za-z].+)$/);
      if (lead) {
        raw.push(lead[1]);
        raw.push(lead[2]);
      } else {
        raw.push(bit);
      }
    }
  }
  const out: string[] = [];
  for (const token of raw) {
    if (DROP.has(token.toLowerCase())) continue;
    out.push(...(splitFused(token) ?? [token]));
  }
  return out.length ? out : [symbol];
}

function phonetic(word: string): string {
  const w = word.toLowerCase();
  const zero = w.match(/^0([a-z]+)$/);
  if (zero) {
    const rest = zero[1];
    if (rest.length === 1) return `زیرو${LETTERS[rest]}`;
    return `زیرو ${[...rest].map((letter) => LETTERS[letter]).join(" ")}`;
  }
  if (/^\d+$/.test(w)) return CLOSED[w] ?? persianDigits(w);
  const out: string[] = [];
  let i = 0;
  while (i < w.length) {
    const ch = w[i];
    if (ch >= "0" && ch <= "9") {
      let end = i;
      while (end < w.length && w[end] >= "0" && w[end] <= "9") end += 1;
      out.push(persianDigits(w.slice(i, end)));
      i = end;
      continue;
    }
    if (!/[a-z]/.test(ch)) {
      i += 1;
      continue;
    }
    if (i + 1 < w.length && w[i] === w[i + 1] && !"aeiou".includes(w[i])) {
      i += 1;
      continue;
    }
    if (
      LONG[ch] &&
      i + 2 < w.length &&
      /[a-z]/.test(w[i + 1]) &&
      !"aeiou".includes(w[i + 1]) &&
      w[i + 2] === "e" &&
      (i + 3 === w.length || !/[a-z]/.test(w[i + 3]))
    ) {
      out.push(LONG[ch], CONS[w[i + 1]] ?? "");
      i += 3;
      continue;
    }
    let matched = false;
    for (const [pattern, replacement] of DIGRAPHS) {
      if (w.startsWith(pattern, i)) {
        out.push(replacement);
        i += pattern.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    if (ch === "c" && i + 1 < w.length && "eiy".includes(w[i + 1])) {
      out.push("س");
      i += 1;
      continue;
    }
    if ("aeiouy".includes(ch)) {
      const next = w[i + 1] ?? "";
      const prev = i ? w[i - 1] : "";
      if (ch === "a") out.push(i === 0 ? "آ" : "ا");
      else if (ch === "e") {
        if (i === w.length - 1) {
          /* silent final e */
        } else if (i === 0) out.push("ا");
        else if (next && !"aeiouy".includes(next) && prev && !"aeiouy".includes(prev)) {
          /* short e between consonants is usually unwritten */
        } else out.push("ی");
      } else if (ch === "i") out.push("ی");
      else if (ch === "o") out.push(i === 0 ? "او" : "و");
      else if (ch === "u") {
        const cluster = w.slice(Math.max(0, i - 2), i);
        if (i === 0) out.push("یو");
        else if (prev === "r" || ["cl", "tr", "br", "cr", "dr", "fr", "gr", "pr", "bl", "fl", "pl", "sl"].includes(cluster)) out.push("ا");
        else out.push("و");
      } else out.push(i === 0 || i === w.length - 1 ? "ی" : "ای");
      i += 1;
      continue;
    }
    out.push(CONS[ch] ?? "");
    i += 1;
  }
  return out.join("").replaceAll("اا", "ا");
}

function renderToken(token: string, lexicon: Map<string, string>): string {
  const low = token.toLowerCase();
  if (lexicon.has(low)) return lexicon.get(low) ?? "";
  if (CLOSED[low]) return CLOSED[low];
  if (/^0[A-Za-z]+$/.test(token)) return phonetic(token);
  if (isAcronym(token)) return spellSymbol(token);
  if (/^\d+$/.test(token)) return CLOSED[token] ?? persianDigits(token);
  return phonetic(token);
}

/** Rules plus the word lexicon. Pass a train-only lexicon for a holdout score. */
export function generateFaName(enName: string, symbol: string, lexicon: Map<string, string> = learnedLexicon()): string {
  const multiplier = (symbol || "").match(/^(\d+[kKmMbB]_)(.+)$/);
  if (multiplier) {
    const stem = multiplier[2].toLowerCase();
    const stemFa = lexicon.get(stem) || CLOSED[stem] || phonetic(multiplier[2]);
    return multiplier[1] + stemFa.replace(/\s+/g, "");
  }
  const tokens = englishTokens(enName || symbol, symbol);
  const original = (enName || "")
    .replace(/\([^)]*\)/g, " ")
    .split(/[^0-9A-Za-z]+/)
    .filter((token) => token && !DROP.has(token.toLowerCase()));
  const single = original.length === 1 && tokens.length > 1;
  const parts = tokens.map((token) => renderToken(token, lexicon)).filter(Boolean);
  return single ? parts.join(ZWNJ) : parts.join(" ");
}

export function learnLexicon(rows: Pick<FaRef, "symbol" | "enName" | "faName">[]): Map<string, string> {
  const best = new Map<string, { fa: string; n: number }>();
  const seen = new Map<string, Map<string, number>>();
  for (const row of rows) {
    let raw = row.faName.replace(/^\d+[kKmMbB]_/, "");
    raw = raw.replace(/\s*\([^)]*\)/g, "").trim();
    const enToks = englishTokens(row.enName, row.symbol);
    const faToks = raw.split(/[\s\u200c]+/).filter((token) => token && pureFa(token));
    let pairs: [string, string][] = [];
    if (enToks.length === faToks.length && enToks.length) pairs = enToks.map((token, index) => [token, faToks[index]]);
    else if (enToks.length === 1 && raw && pureFa(raw.replace(/[\u200c\s]/g, ""))) pairs = [[enToks[0], raw]];
    for (const [en, fa] of pairs) {
      const key = en.toLowerCase();
      if (CLOSED[key] || DROP.has(key)) continue;
      if (!pureFa(fa.replace(/[\u200c\s]/g, ""))) continue;
      const bag = seen.get(key) ?? new Map<string, number>();
      const count = (bag.get(fa) ?? 0) + 1;
      bag.set(fa, count);
      seen.set(key, bag);
      const current = best.get(key);
      if (!current || count > current.n) best.set(key, { fa, n: count });
    }
  }
  const lexicon = new Map<string, string>();
  for (const [word, { fa }] of best) {
    const glyphs = fa.replace(/[\s\u200c]/g, "").length;
    if (word.length >= 4 && glyphs <= 2) continue;
    if (word.length >= 5 && glyphs < word.length * 0.45) continue;
    lexicon.set(word, fa);
  }
  return lexicon;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parseReferenceCsv(text: string): FaRef[] {
  const [header, ...body] = parseCsv(text.trim());
  if (!header) return [];
  const index = new Map(header.map((name, position) => [name, position]));
  const at = (row: string[], name: string) => row[index.get(name) ?? -1] ?? "";
  return body
    .filter((row) => row.some((cell) => cell.trim()))
    .map((row) => ({
      source: at(row, "source").trim(),
      symbol: at(row, "symbol").trim().toUpperCase(),
      enName: at(row, "en_name").trim(),
      faName: at(row, "fa_name").trim(),
    }))
    .filter((row) => row.source && row.symbol && hasPersian(row.faName));
}

/** One row per ticker. Nobitex wins, then Wallex, Bitpin, Tabdeal. */
export function priorityRows(rows: FaRef[]): FaRef[] {
  const best = new Map<string, FaRef>();
  for (const row of rows) {
    const current = best.get(row.symbol);
    if (!current || SOURCE_ORDER.indexOf(row.source) < SOURCE_ORDER.indexOf(current.source)) best.set(row.symbol, row);
  }
  return [...best.values()];
}

let cachedRows: FaRef[] | null = null;
let cachedLexicon: Map<string, string> | null = null;
let cachedBySymbol: Map<string, FaRef> | null = null;
let cachedByName: Map<string, string> | null = null;
let nobitexFirst: Array<{ symbol: string; enName: string; faName: string }> = [];

/** Live Nobitex faName pairs. They win over the reference file, then the file fills the gaps. */
export function useNobitexNames(rows: Array<{ symbol: string; enName: string; faName: string }>): void {
  const prefixed = (symbol: string) => /^\d+[kKmMbB]_/i.test(symbol);
  nobitexFirst = rows
    .map((row) => ({ symbol: row.symbol.trim(), enName: row.enName.trim(), faName: row.faName.trim() }))
    .filter((row) => row.symbol && hasPersian(row.faName))
    .sort((left, right) => Number(prefixed(right.symbol)) - Number(prefixed(left.symbol)));
  cachedLexicon = null;
  cachedByName = null;
}

export function referencePath(): string {
  return join(process.cwd(), "data", "fa_names_reference.csv");
}

export function loadReference(): FaRef[] {
  if (!cachedRows) cachedRows = parseReferenceCsv(readFileSync(referencePath(), "utf8"));
  return cachedRows;
}

function learnedLexicon(): Map<string, string> {
  if (!cachedLexicon) {
    const csv = learnLexicon(priorityRows(loadReference()));
    const nobitex = learnLexicon(
      nobitexFirst.map((row) => ({ symbol: row.symbol.toUpperCase(), enName: row.enName, faName: row.faName })),
    );
    cachedLexicon = new Map(csv);
    for (const [word, fa] of nobitex) cachedLexicon.set(word, fa);
  }
  return cachedLexicon;
}

function bySymbol(): Map<string, FaRef> {
  if (!cachedBySymbol) cachedBySymbol = new Map(priorityRows(loadReference()).map((row) => [row.symbol, row]));
  return cachedBySymbol;
}

function byName(): Map<string, string> {
  if (!cachedByName) {
    cachedByName = new Map();
    for (const row of priorityRows(loadReference())) {
      const key = normEn(row.enName);
      if (key && !cachedByName.has(key)) cachedByName.set(key, row.faName);
    }
    for (const row of nobitexFirst) {
      const key = normEn(row.enName);
      const fa = row.faName.replace(/^\d+[kKmMbB]_/, "").trim();
      if (key && fa) cachedByName.set(key, fa);
    }
  }
  return cachedByName;
}

export function referenceFor(symbol: string): FaRef | null {
  return bySymbol().get(symbol.trim().toUpperCase()) ?? null;
}

/** Add the reference row when that exchange is missing from the live cache. */
export function withReference<T extends { exchange: string; symbol: string; faName: string; faSymbol: string; enName: string }>(
  canonical: string,
  hits: T[],
): T[] {
  const ref = referenceFor(canonical);
  if (!ref) return hits;
  const symbol = canonical.trim().toUpperCase();
  const covered = hits.some(
    (hit) => hit.exchange === ref.source && hit.symbol.trim().toUpperCase() === symbol && hasPersian(hit.faName),
  );
  if (covered) return hits;
  return [...hits, { exchange: ref.source, symbol, faName: ref.faName, faSymbol: "", enName: ref.enName } as T];
}

/**
 * Live catalog wins. A ticker in the reference dataset keeps that exchange as
 * `fa_source`. Anything else is `generated`. `fa_symbol` is the spelled ticker
 * unless a catalog actually published a Persian one (none do today).
 */
export function resolveFa(input: {
  canonical: string;
  onchainName: string;
  liveName: string;
  liveSymbol: string;
  liveSource: string;
  liveEn: string;
  verifiedName?: string;
}): FaChoice {
  const canonical = input.canonical.trim().toUpperCase();
  const nonLatin = isNonLatinTicker(canonical);
  const candidateRef = referenceFor(canonical);
  const verified = input.verifiedName?.trim();
  const ref = !verified || normEn(candidateRef?.enName ?? "") === normEn(verified) ? candidateRef : null;
  const matchingLive = !verified || normEn(input.liveEn) === normEn(verified);
  // A non-Latin ticker is not an English name. Use only names we already collected.
  const enName = verified || (nonLatin
    ? englishText(input.liveEn) || englishText(ref?.enName) || englishText(input.onchainName)
    : (input.liveEn.trim().toUpperCase() !== canonical ? input.liveEn.trim() : "") ||
      ref?.enName || englishText(input.onchainName) || input.liveEn.trim());
  let faName = "";
  let faSource = "generated";
  if (matchingLive && hasPersian(input.liveName)) {
    faName = input.liveName.trim();
    faSource = input.liveSource;
  } else if (ref && hasPersian(ref.faName)) {
    faName = ref.faName;
    faSource = ref.source;
  } else if (nonLatin) {
    if (enName) {
      faName = byName().get(normEn(enName)) || generateFaName(enName, enName);
      faSource = "generated";
    }
  } else {
    const english = verified || input.onchainName.trim() || enName || canonical;
    faName = byName().get(normEn(english)) || generateFaName(english, canonical);
  }
  const publishedSymbol = matchingLive && hasPersian(input.liveSymbol);
  return {
    faName,
    faSymbol: publishedSymbol ? input.liveSymbol.trim() : nonLatin ? "" : spellSymbol(canonical),
    faSource,
    faSymbolSource: publishedSymbol ? input.liveSource : "generated",
    enName,
  };
}
