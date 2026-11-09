import { canonicalBase } from "./aliases";
import { useNobitexNames as setNobitexNames } from "../alpha/fa-generate";
import { getPool } from "../db";
import { CollectError, getJson, num, obj, text } from "./http";
import type { SourceResult } from "./types";

/** Daily-job label. v3 maps it to data_source `nobitex-content-api`, not the market source `nobitex`. */
export const NOBITEX_CONTENT_SOURCE = "Nobitex content";

const ENDPOINT = "https://content.nobitex.ir/api/currencies";
const FIELDS = ["name", "symbol", "altSymbol", "faName", "listingDate", "keywords", "toBeListed", "category"] as const;
const PAGE_LIMIT = 500;
const MAX_PAGES = 20;

const MULTIPLIERS: Array<{ re: RegExp; factor: number }> = [
  { re: /^100k_(.+)$/i, factor: 100_000 },
  { re: /^1b_(.+)$/i, factor: 1_000_000_000 },
  { re: /^1m_(.+)$/i, factor: 1_000_000 },
  { re: /^1k_(.+)$/i, factor: 1_000 },
];

const FA_PREFIX = /^(?:100k_|1b_|1m_|1k_)/i;

export type NobitexClass =
  | { kind: "plain" }
  | { kind: "multiplier"; factor: number; base: string }
  | { kind: "quote"; alt: string }
  | { kind: "mismatch"; prefixBase: string; alt: string };

export type NobitexContentRow = {
  symbol: string;
  canonical: string;
  name: string;
  altSymbol: string | null;
  faName: string;
  listingAt: string | null;
  keywords: string | null;
  toBeListed: boolean;
  categories: string[];
};

export function classifyNobitexSymbol(symbol: string, altSymbol: string | null | undefined): NobitexClass {
  const alt = (altSymbol ?? "").trim().toLowerCase();
  if (symbol.trim().toLowerCase() === "rls" && alt === "irt") return { kind: "quote", alt: "irt" };
  for (const { re, factor } of MULTIPLIERS) {
    const match = re.exec(symbol.trim());
    if (!match?.[1]) continue;
    const base = match[1].toLowerCase();
    if (alt === base) return { kind: "multiplier", factor, base: base.toUpperCase() };
    return { kind: "mismatch", prefixBase: base.toUpperCase(), alt: alt.toUpperCase() };
  }
  if (alt && alt !== symbol.trim().toLowerCase()) {
    return { kind: "mismatch", prefixBase: symbol.trim().toUpperCase(), alt: alt.toUpperCase() };
  }
  return { kind: "plain" };
}

/** Canonical ticker. A prefix is folded only when altSymbol is that base. `rls` stays RLS. */
export function nobitexCanonical(symbol: string, altSymbol: string | null | undefined): string {
  const classified = classifyNobitexSymbol(symbol, altSymbol);
  if (classified.kind === "mismatch") return symbol.trim().toUpperCase();
  return canonicalBase(symbol);
}

/**
 * Persian name stored on the asset. Other exchanges store the base project's
 * name (`شیبا`), and the `1k_` / `1m_` factor lives on `exchange_ticker.multiplier`.
 * Nobitex publishes `1k_شیبا`; the prefix is removed here.
 */
export function nobitexDisplayFaName(faName: string): string {
  const trimmed = faName.trim();
  const stripped = trimmed.replace(FA_PREFIX, "").trim();
  return stripped || trimmed;
}

function contentUrl(start: number): string {
  const fields = FIELDS.map((field, index) => `fields[${index}]=${encodeURIComponent(field)}`).join("&");
  return `${ENDPOINT}?${fields}&pagination[start]=${start}&pagination[limit]=${PAGE_LIMIT}`;
}

function categoriesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    } else if (item && typeof item === "object") {
      out.push(JSON.stringify(item));
    }
  }
  return out;
}

function listingAtOf(value: unknown): string | null {
  const raw = text(value).trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function parseNobitexContentPage(payload: unknown): { rows: NobitexContentRow[]; total: number; limit: number } {
  const root = obj(payload);
  const data = Array.isArray(root.data) ? root.data : [];
  const pagination = obj(obj(root.meta).pagination);
  const total = num(pagination.total) ?? data.length;
  const limit = num(pagination.limit) ?? num(pagination.pageSize) ?? PAGE_LIMIT;
  const rows: NobitexContentRow[] = [];
  for (const value of data) {
    const row = obj(value);
    const symbol = text(row.symbol).trim();
    if (!symbol) continue;
    const altRaw = text(row.altSymbol).trim();
    const altSymbol = altRaw || null;
    const name = text(row.name).trim();
    const faName = text(row.faName).trim();
    const keywords = text(row.keywords).trim();
    rows.push({
      symbol,
      canonical: nobitexCanonical(symbol, altSymbol),
      name: name || symbol,
      altSymbol,
      faName,
      listingAt: listingAtOf(row.listingDate),
      keywords: keywords || null,
      toBeListed: row.toBeListed === true || row.toBeListed === "true",
      categories: categoriesOf(row.category),
    });
  }
  return { rows, total, limit: limit > 0 ? limit : PAGE_LIMIT };
}

export async function fetchNobitexContent(get: typeof getJson = getJson): Promise<NobitexContentRow[]> {
  const all: NobitexContentRow[] = [];
  const seen = new Set<string>();
  let start = 0;
  let total = Number.POSITIVE_INFINITY;
  for (let page = 0; page < MAX_PAGES && start < total; page += 1) {
    const parsed = parseNobitexContentPage(await get(contentUrl(start), undefined, 20_000));
    total = parsed.total;
    if (!parsed.rows.length) break;
    let added = 0;
    for (const row of parsed.rows) {
      const key = row.symbol.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(row);
      added += 1;
    }
    if (!added) break;
    const step = parsed.rows.length;
    start += step;
    if (step < parsed.limit) break;
  }
  if (Number.isFinite(total) && all.length < total) {
    throw new CollectError(`Nobitex content returned ${all.length} of ${total}`);
  }
  return all;
}

export async function saveNobitexContent(rows: NobitexContentRow[]): Promise<void> {
  if (!rows.length) return;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM v3.nobitex_content");
    await client.query(
      `INSERT INTO v3.nobitex_content (
         symbol, canonical, name, alt_symbol, fa_name, listing_at, keywords, to_be_listed, categories, fetched_at
       )
       SELECT symbol, canonical, name, NULLIF(alt_symbol, ''), fa_name, listing_at, NULLIF(keywords, ''),
              to_be_listed, categories::jsonb, NOW()
       FROM unnest(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::text[], $8::boolean[], $9::text[]
       ) AS t(symbol, canonical, name, alt_symbol, fa_name, listing_at, keywords, to_be_listed, categories)`,
      [
        rows.map((row) => row.symbol),
        rows.map((row) => row.canonical),
        rows.map((row) => row.name),
        rows.map((row) => row.altSymbol ?? ""),
        rows.map((row) => row.faName),
        rows.map((row) => row.listingAt),
        rows.map((row) => row.keywords ?? ""),
        rows.map((row) => row.toBeListed),
        rows.map((row) => JSON.stringify(row.categories)),
      ],
    );
    await client.query(
      `INSERT INTO v3.exchange_asset_name (exchange_id, asset_id, en_name, fa_name, fa_symbol, origin, updated_at)
       SELECT e.id, a.id, NULLIF(row.en_name, ''), NULLIF(row.fa_name, ''), NULL, 'exchange', NOW()
       FROM unnest($1::text[], $2::text[], $3::text[]) AS row(symbol, fa_name, en_name)
       JOIN v3.exchange e ON e.code = 'nobitex'
       JOIN v3.asset a ON a.symbol = upper(row.symbol)
       ON CONFLICT (exchange_id, asset_id) DO UPDATE SET
         en_name = COALESCE(EXCLUDED.en_name, v3.exchange_asset_name.en_name),
         fa_name = COALESCE(EXCLUDED.fa_name, v3.exchange_asset_name.fa_name),
         origin = 'exchange',
         updated_at = NOW()`,
      [rows.map((row) => row.canonical), rows.map((row) => row.faName), rows.map((row) => row.name)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function rememberNobitexNames(rows: Array<{ symbol: string; name: string; faName: string }>): void {
  setNobitexNames(rows.map((row) => ({ symbol: row.symbol, enName: row.name, faName: row.faName })));
}

/** Fetch, replace `v3.nobitex_content` and the Nobitex Persian names, and teach the generator. */
export async function ingestNobitexContent(): Promise<NobitexContentRow[]> {
  const rows = await fetchNobitexContent();
  if (!rows.length) return [];
  await saveNobitexContent(rows);
  rememberNobitexNames(rows);
  return rows;
}

export async function primeNobitexLexicon(): Promise<void> {
  const pool = getPool();
  const reg = await pool.query<{ name: string | null }>("SELECT to_regclass('v3.nobitex_content')::text AS name");
  if (!reg.rows[0]?.name) return;
  const rows = await pool.query<{ symbol: string; name: string; fa_name: string }>(
    "SELECT symbol, name, fa_name FROM v3.nobitex_content",
  );
  if (!rows.rows.length) return;
  rememberNobitexNames(rows.rows.map((row) => ({ symbol: row.symbol, name: row.name, faName: row.fa_name })));
}

export async function collectNobitexContent(): Promise<SourceResult> {
  try {
    const rows = await ingestNobitexContent();
    if (!rows.length) {
      return { source: NOBITEX_CONTENT_SOURCE, status: "fail", rowCount: 0, detail: "empty catalog" };
    }
    const pending = rows.filter((row) => row.toBeListed).length;
    return {
      source: NOBITEX_CONTENT_SOURCE,
      status: "ok",
      rowCount: rows.length,
      detail: pending ? `toBeListed ${pending}` : null,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Nobitex content failed";
    return { source: NOBITEX_CONTENT_SOURCE, status: "fail", rowCount: null, detail: detail.slice(0, 500) };
  }
}
