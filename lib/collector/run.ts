import { readFileSync } from "node:fs";

import { CollectError, Unavailable, messageOf, num, parseDay } from "./http";
import { PriceBook } from "./pricing";
import { collectNobitexContent } from "./nobitex-content";
import { SOURCES, buildPriceBook } from "./sources";
import { storeRun } from "./store";
import type { CollectSummary, Listing, SourceResult } from "./types";

const SOURCE_DEADLINE_MS = 50_000;

function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CollectError(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function collectAll(when: Date): Promise<{ rows: Listing[]; results: SourceResult[] }> {
  const settled = await Promise.all(
    SOURCES.map(async (source) => {
      try {
        const got = await withDeadline(source.run(when), SOURCE_DEADLINE_MS, source.name);
        console.log(`[ok]   ${source.name.padEnd(22)} ${String(got.length).padStart(6)} rows`);
        return {
          rows: got,
          result: { source: source.name, status: "ok" as const, rowCount: got.length, detail: null },
        };
      } catch (error) {
        if (error instanceof Unavailable) {
          const detail = error.message.slice(0, 500);
          console.log(`[skip] ${source.name.padEnd(22)} ${detail}`);
          return {
            rows: [] as Listing[],
            result: { source: source.name, status: "ok" as const, rowCount: 0, detail },
          };
        }
        const detail = messageOf(error).slice(0, 500);
        console.log(`[fail] ${source.name.padEnd(22)} ${detail}`);
        return {
          rows: [] as Listing[],
          result: { source: source.name, status: "fail" as const, rowCount: null, detail },
        };
      }
    }),
  );
  return {
    rows: settled.flatMap((item) => item.rows),
    results: settled.map((item) => item.result),
  };
}

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((cells) => {
    const record: Record<string, string> = {};
    header.forEach((key, index) => {
      record[key] = cells[index] ?? "";
    });
    return record;
  });
}

export function loadSeed(csvText: string, fallback: Date): Listing[] {
  return parseCsv(csvText).map((item) => {
    const raw = item.fetched_at ?? "";
    const parsed = new Date(raw);
    const fetchedAt = Number.isNaN(parsed.getTime()) ? fallback : parsed;
    return {
      exchange: (item.exchange ?? "").trim(),
      market: (item.market ?? "").trim(),
      symbol: (item.symbol ?? "").trim(),
      base: (item.base ?? "").toUpperCase().trim(),
      quote: (item.quote ?? "").toUpperCase().trim(),
      listingDate: parseDay(item.listing_date),
      volumeQuote: num(item.volume_24h_quote || item.volume_24h),
      maxLeverage: null,
      fetchedAt,
      seenOn: fetchedAt.toISOString().slice(0, 10),
    };
  });
}

function reportUnpriced(rows: Listing[], book: PriceBook): void {
  const missing = new Map<string, number>();
  for (const row of rows) {
    if (row.volumeQuote == null) continue;
    if (book.toUsd(row.quote, row.volumeQuote) == null) {
      missing.set(row.quote, (missing.get(row.quote) ?? 0) + 1);
    }
  }
  if (!missing.size) return;
  const top = [...missing.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([quote, count]) => `${quote}=${count}`)
    .join(", ");
  console.log(`[warn] quote volume left unpriced: ${top}`);
}

function summarize(kind: CollectSummary["kind"], stored: number, results: SourceResult[], notes: string[]): CollectSummary {
  return {
    kind,
    stored,
    okSources: results.filter((item) => item.status === "ok").length,
    failedSources: results.filter((item) => item.status === "fail").length,
    results,
    notes,
  };
}

async function priceBook(): Promise<PriceBook> {
  try {
    return await buildPriceBook();
  } catch (error) {
    const book = new PriceBook();
    book.notes.push(`price book failed: ${messageOf(error)}`);
    return book;
  }
}

export async function runCollect(): Promise<CollectSummary> {
  const when = new Date();
  const [book, collected, content] = await Promise.all([priceBook(), collectAll(when), collectNobitexContent()]);
  collected.results.push(content);
  const contentMark = content.status === "ok" ? "ok" : "fail";
  console.log(`[${contentMark}]   ${content.source.padEnd(22)} ${String(content.rowCount ?? "").padStart(6)} rows`);
  for (const note of book.notes) console.log(`[fx]   ${note}`);
  reportUnpriced(collected.rows, book);
  const stored = await storeRun(collected.rows, book, "collect", collected.results);
  const summary = summarize("collect", stored, collected.results, book.notes);
  console.log(`[done] stored ${stored} instruments, sources ok=${summary.okSources} fail=${summary.failedSources}`);
  return summary;
}

export async function runSeed(filePath: string): Promise<CollectSummary> {
  const when = new Date();
  const [book, rows] = await Promise.all([priceBook(), Promise.resolve(loadSeed(readFileSync(filePath, "utf8"), when))]);
  for (const note of book.notes) console.log(`[fx]   ${note}`);
  const results: SourceResult[] = [{ source: "seed csv", status: "ok", rowCount: rows.length, detail: filePath }];
  reportUnpriced(rows, book);
  const stored = await storeRun(rows, book, "seed", results);
  const summary = summarize("seed", stored, results, book.notes);
  console.log(`[done] stored ${stored} instruments from ${filePath}`);
  return summary;
}
