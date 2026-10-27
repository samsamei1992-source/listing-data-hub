import { presentedAnnouncementCategory, storedAnnouncementCategory } from "./category";
import { getPool } from "../db";
import { PAGE_SIZE, type AnnouncementFilter } from "./filter";
import { readSchema } from "../read-schema";

/** Official Nobitex token list. Null when the table is missing or still empty, so the check stays on market snapshots. */
async function nobitexCatalogCanonicals(): Promise<string[] | null> {
  const pool = getPool();
  const reg = await pool.query<{ name: string | null }>("SELECT to_regclass('public.nobitex_content')::text AS name");
  if (!reg.rows[0]?.name) return null;
  const count = await pool.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM nobitex_content");
  if (Number(count.rows[0]?.n ?? 0) === 0) return null;
  const rows = await pool.query<{ canonical: string }>(
    "SELECT DISTINCT canonical FROM nobitex_content WHERE symbol <> 'rls'",
  );
  return rows.rows.map((row) => row.canonical);
}

export type AnnouncementTokenView = {
  canonical: string;
  symbolAsWritten: string;
  market: string | null;
  matchConfidence: string;
};

export type AnnouncementView = {
  id: string;
  exchange: string;
  sourceUrl: string;
  title: string;
  publishedAt: string | null;
  category: string;
  subcategory: string | null;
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
    language: row.language,
    excerpt: row.raw_excerpt,
    tokens: tokens.get(row.id) ?? [],
  }));
}

export async function loadAnnouncements(filter: AnnouncementFilter): Promise<{
  total: number;
  page: number;
  pageSize: number;
  items: AnnouncementView[];
}> {
  if ((await readSchema()) === "v3") return loadAnnouncementsV3(filter);
  return loadAnnouncementsPublic(filter);
}

async function loadAnnouncementsPublic(filter: AnnouncementFilter): Promise<{
  total: number;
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
    where.push(`a.exchange = ANY(${add(filter.exchanges)}::text[])`);
  } else if (filter.excludeExchanges.length && !filter.all) {
    where.push(`NOT (a.exchange = ANY(${add(filter.excludeExchanges)}::text[]))`);
  }
  if (filter.category) where.push(`a.category = ${add(filter.category)}`);
  if (filter.token) {
    where.push(
      `EXISTS (SELECT 1 FROM announcement_tokens t WHERE t.announcement_id = a.id AND t.canonical = ${add(filter.token)})`,
    );
  }
  if (filter.from) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date >= ${add(filter.from)}::date`);
  }
  if (filter.to) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date <= ${add(filter.to)}::date`);
  }
  if (filter.listedExchange && !filter.all) {
    const catalog = filter.listedExchange === "Nobitex" && !filter.listedMarket ? await nobitexCatalogCanonicals() : null;
    if (catalog) {
      where.push(`EXISTS (
        SELECT 1 FROM announcement_tokens t
        WHERE t.announcement_id = a.id
          AND t.canonical = ANY(${add(catalog)}::text[])
      )`);
    } else {
      const exchange = add(filter.listedExchange);
      const marketClause = filter.listedMarket ? `AND i.market = ${add(filter.listedMarket)}` : "";
      where.push(`EXISTS (
        SELECT 1 FROM announcement_tokens t
        WHERE t.announcement_id = a.id
          AND t.canonical IN (
            SELECT DISTINCT i.canonical
            FROM instruments i
            JOIN (
              SELECT exchange, market, MAX(last_seen) AS last_seen
              FROM instruments
              GROUP BY exchange, market
            ) fresh
              ON fresh.exchange = i.exchange
             AND fresh.market = i.market
             AND fresh.last_seen = i.last_seen
            WHERE i.exchange = ${exchange}
            ${marketClause}
          )
      )`);
    }
  }

  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const count = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM announcements a ${clause}`, params);
  const limit = add(PAGE_SIZE);
  const offset = add((filter.page - 1) * PAGE_SIZE);
  const rows = await pool.query<AnnouncementRow>(
    `SELECT id::text, exchange, source_url, title, published_at, category, subcategory, language, raw_excerpt
     FROM announcements a
     ${clause}
     ORDER BY published_at DESC NULLS LAST, id DESC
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
    }>(
      `SELECT announcement_id::text, canonical, symbol_as_written, market, match_confidence
       FROM announcement_tokens
       WHERE announcement_id = ANY($1::bigint[])
       ORDER BY canonical`,
      [ids],
    );
    for (const row of tokenRows.rows) {
      const list = tokens.get(row.announcement_id) ?? [];
      list.push({
        canonical: row.canonical,
        symbolAsWritten: row.symbol_as_written,
        market: row.market,
        matchConfidence: row.match_confidence,
      });
      tokens.set(row.announcement_id, list);
    }
  }
  return {
    total: Number(count.rows[0]?.n ?? 0),
    page: filter.page,
    pageSize: PAGE_SIZE,
    items: toViews(rows.rows, tokens),
  };
}

async function loadAnnouncementsV3(filter: AnnouncementFilter): Promise<{
  total: number;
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
  if (filter.token) {
    where.push(`EXISTS (
      SELECT 1
      FROM v3.announcement_asset t
      JOIN v3.asset asset ON asset.id = t.asset_id
      WHERE t.announcement_id = a.id AND asset.symbol = ${add(filter.token)}
    )`);
  }
  if (filter.from) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date >= ${add(filter.from)}::date`);
  }
  if (filter.to) {
    where.push(`(a.published_at AT TIME ZONE 'Asia/Tehran')::date <= ${add(filter.to)}::date`);
  }
  if (filter.listedExchange && !filter.all) {
    const catalog = filter.listedExchange === "Nobitex" && !filter.listedMarket ? await nobitexCatalogCanonicals() : null;
    if (catalog) {
      where.push(`EXISTS (
        SELECT 1
        FROM v3.announcement_asset t
        JOIN v3.asset asset ON asset.id = t.asset_id
        WHERE t.announcement_id = a.id
          AND asset.symbol = ANY(${add(catalog)}::text[])
      )`);
    } else {
      const exchange = add(filter.listedExchange);
      const marketClause = filter.listedMarket ? `AND m.type = ${add(filter.listedMarket)}::v3.market_type` : "";
      where.push(`EXISTS (
        SELECT 1
        FROM v3.announcement_asset t
        JOIN v3.asset asset ON asset.id = t.asset_id
        WHERE t.announcement_id = a.id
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
  }

  const from = `FROM v3.announcement a JOIN v3.exchange e ON e.id = a.exchange_id`;
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const count = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n ${from} ${clause}`, params);
  const limit = add(PAGE_SIZE);
  const offset = add((filter.page - 1) * PAGE_SIZE);
  const rows = await pool.query<AnnouncementRow>(
    `SELECT a.id::text, e.name AS exchange, a.url AS source_url, a.title, a.published_at,
            a.category::text AS category, a.subcategory, a.language, COALESCE(a.excerpt, '') AS raw_excerpt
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
    }>(
      `SELECT t.announcement_id::text, asset.symbol AS canonical, t.matched_text AS symbol_as_written,
              t.market_type::text AS market, t.confidence::text AS match_confidence
       FROM v3.announcement_asset t
       JOIN v3.asset asset ON asset.id = t.asset_id
       WHERE t.announcement_id = ANY($1::bigint[])
       ORDER BY asset.symbol`,
      [ids],
    );
    for (const row of tokenRows.rows) {
      const list = tokens.get(row.announcement_id) ?? [];
      list.push({
        canonical: row.canonical,
        symbolAsWritten: row.symbol_as_written,
        market: row.market,
        matchConfidence: row.match_confidence,
      });
      tokens.set(row.announcement_id, list);
    }
  }
  return {
    total: Number(count.rows[0]?.n ?? 0),
    page: filter.page,
    pageSize: PAGE_SIZE,
    items: toViews(rows.rows, tokens),
  };
}
