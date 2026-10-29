import { presentedAnnouncementCategory, storedAnnouncementCategory } from "./category";
import { getPool } from "../db";
import { NOBITEX_LISTED_MARKETS, PAGE_SIZE, announcementKindClause, type AnnouncementFilter } from "./filter";

/** Chips, token search, the Nobitex filter, and the unlinked count ignore low. */
export const VISIBLE_CONFIDENCE_SQL = "t.confidence IN ('high', 'medium')";

export type AnnouncementTokenView = {
  canonical: string;
  symbolAsWritten: string;
  market: string | null;
  matchConfidence: string;
  logoPart: "png" | "svg" | null;
  onNobitex: boolean;
};

export type AnnouncementView = {
  id: string;
  exchange: string;
  sourceUrl: string;
  title: string;
  publishedAt: string | null;
  category: string;
  subcategory: string | null;
  sourceCategory: string | null;
  language: string;
  excerpt: string;
  tokens: AnnouncementTokenView[];
};

type AnnouncementRow = {
  id: string;
  exchange: string;
  source_url: string;
  title: string;
  published_at: Date | null;
  category: string;
  subcategory: string | null;
  source_category: string | null;
  language: string;
  raw_excerpt: string;
};

function toViews(rows: AnnouncementRow[], tokens: Map<string, AnnouncementTokenView[]>): AnnouncementView[] {
  return rows.map((row) => ({
    id: row.id,
    exchange: row.exchange,
    sourceUrl: row.source_url,
    title: row.title,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    category: presentedAnnouncementCategory(row.category),
    subcategory: row.subcategory,
    sourceCategory: row.source_category,
    language: row.language,
    excerpt: row.raw_excerpt,
    tokens: tokens.get(row.id) ?? [],
  }));
}

export async function loadAnnouncements(filter: AnnouncementFilter): Promise<{
  total: number;
  unlinked: number;
  page: number;
  pageSize: number;
  items: AnnouncementView[];
}> {
  return loadAnnouncementsV3(filter);
}

async function loadAnnouncementsV3(filter: AnnouncementFilter): Promise<{
  total: number;
  unlinked: number;
  page: number;
  pageSize: number;
  items: AnnouncementView[];
}> {
  const pool = getPool();
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filter.exchanges.length) {
    where.push(`e.name = ANY(${add(filter.exchanges)}::text[])`);
  } else if (filter.excludeExchanges.length && !filter.all) {
    where.push(`NOT (e.name = ANY(${add(filter.excludeExchanges)}::text[]))`);
  }
  if (filter.category) {
    where.push(`a.category = ${add(storedAnnouncementCategory(filter.category))}::v3.ann_category`);
  }
  if (filter.kind) {
    where.push(announcementKindClause(filter.kind));
  }
  if (filter.token) {
    const needle = add(`%${filter.token}%`);
    where.push(`EXISTS (
      SELECT 1
      FROM v3.announcement_asset t
      JOIN v3.asset asset ON asset.id = t.asset_id
      WHERE t.announcement_id = a.id
        AND ${VISIBLE_CONFIDENCE_SQL}
        AND (asset.symbol ILIKE ${needle} OR t.matched_text ILIKE ${needle})
    )`);
  }
  if (filter.from) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date >= ${add(filter.from)}::date`);
  }
  if (filter.to) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date <= ${add(filter.to)}::date`);
  }
  const sharedClause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const sharedParamCount = params.length;
  if (filter.listedExchange && !filter.all) {
    const exchange = add(filter.listedExchange);
    const marketClause = filter.listedMarket
      ? `AND m.type = ${add(filter.listedMarket)}::v3.market_type`
      : filter.listedExchange === "Nobitex"
        ? `AND m.type = ANY(${add([...NOBITEX_LISTED_MARKETS])}::v3.market_type[])`
        : "";
    where.push(`EXISTS (
      SELECT 1
      FROM v3.announcement_asset t
      JOIN v3.asset asset ON asset.id = t.asset_id
      WHERE t.announcement_id = a.id
        AND ${VISIBLE_CONFIDENCE_SQL}
        AND asset.id IN (
          SELECT t2.asset_id
          FROM v3.listing l
          JOIN v3.market m ON m.id = l.market_id
          JOIN v3.exchange listed_exchange ON listed_exchange.id = l.exchange_id
          JOIN v3.exchange_ticker t2 ON t2.id = l.exchange_ticker_id
          WHERE l.status = 'active'
            AND listed_exchange.name = ${exchange}
            ${marketClause}
        )
    )`);
  }

  const from = `FROM v3.announcement a JOIN v3.exchange e ON e.id = a.exchange_id`;
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const unlinkedClause = [
    sharedClause.replace(/^WHERE /, ""),
    `NOT EXISTS (SELECT 1 FROM v3.announcement_asset t WHERE t.announcement_id = a.id AND ${VISIBLE_CONFIDENCE_SQL})`,
  ]
    .filter(Boolean)
    .join(" AND ");
  const count = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n ${from} ${clause}`, params);
  const unlinked = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n ${from} WHERE ${unlinkedClause}`,
    params.slice(0, sharedParamCount),
  );
  const limit = add(PAGE_SIZE);
  const offset = add((filter.page - 1) * PAGE_SIZE);
  const rows = await pool.query<AnnouncementRow>(
    `SELECT a.id::text, e.name AS exchange, a.url AS source_url, a.title, a.published_at,
            a.category::text AS category, a.subcategory, a.source_category, a.language, COALESCE(a.excerpt, '') AS raw_excerpt
     ${from}
     ${clause}
     ORDER BY a.published_at DESC NULLS LAST, a.id DESC
     LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  const ids = rows.rows.map((row) => row.id);
  const tokens = new Map<string, AnnouncementTokenView[]>();
  if (ids.length) {
    const tokenRows = await pool.query<{
      announcement_id: string;
      canonical: string;
      symbol_as_written: string;
      market: string | null;
      match_confidence: string;
      logo_part: "png" | "svg" | null;
      on_nobitex: boolean;
    }>(
      `SELECT t.announcement_id::text, asset.symbol AS canonical, t.matched_text AS symbol_as_written,
              t.market_type::text AS market, t.confidence::text AS match_confidence,
              (
                SELECT CASE
                  WHEN bool_or(l.variant = 'png' AND l.logo_file_id IS NOT NULL) THEN 'png'
                  WHEN bool_or(l.variant = 'svg' AND l.logo_file_id IS NOT NULL) THEN 'svg'
                  ELSE NULL
                END
                FROM v3.logo l
                WHERE l.asset_id = asset.id
              ) AS logo_part,
              EXISTS (
                SELECT 1
                FROM v3.listing listed
                JOIN v3.exchange listed_exchange ON listed_exchange.id = listed.exchange_id
                JOIN v3.market listed_market ON listed_market.id = listed.market_id
                JOIN v3.exchange_ticker listed_ticker ON listed_ticker.id = listed.exchange_ticker_id
                WHERE listed_ticker.asset_id = asset.id
                  AND listed.status = 'active'
                  AND listed_exchange.name = 'Nobitex'
                  AND listed_market.type = ANY($2::v3.market_type[])
              ) AS on_nobitex
       FROM v3.announcement_asset t
       JOIN v3.asset asset ON asset.id = t.asset_id
       WHERE t.announcement_id = ANY($1::bigint[])
         AND ${VISIBLE_CONFIDENCE_SQL}
       ORDER BY asset.symbol`,
      [ids, [...NOBITEX_LISTED_MARKETS]],
    );
    for (const row of tokenRows.rows) {
      const list = tokens.get(row.announcement_id) ?? [];
      list.push({
        canonical: row.canonical,
        symbolAsWritten: row.symbol_as_written,
        market: row.market,
        matchConfidence: row.match_confidence,
        logoPart: row.logo_part,
        onNobitex: row.on_nobitex,
      });
      tokens.set(row.announcement_id, list);
    }
  }
  return {
    total: Number(count.rows[0]?.n ?? 0),
    unlinked: Number(unlinked.rows[0]?.n ?? 0),
    page: filter.page,
    pageSize: PAGE_SIZE,
    items: toViews(rows.rows, tokens),
  };
}
