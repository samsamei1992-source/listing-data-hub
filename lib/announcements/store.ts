import { storedAnnouncementCategory } from "./category";
import { getPool } from "../db";
import { classifyAnnouncement, languageOf, outOfScopeTitle } from "./classify";
import { preferDelistings } from "../v3/delist";
import { attachRunSources } from "../v3/runs";
import { NEWER_TICKER, labelSource } from "../../scripts/migrate-v3/rules";
import { ANNOUNCEMENT_SOURCES } from "./sources";
import { extractTokens } from "./tokens";
import type { CursorState, RawNotice } from "./types";

const BROAD_ONLY_EXCHANGES = new Set(
  [...new Set(ANNOUNCEMENT_SOURCES.map((source) => source.exchange))].filter(
    (exchange) => ANNOUNCEMENT_SOURCES.filter((source) => source.exchange === exchange).every((source) => source.broad),
  ),
);

const CATEGORIES = new Set(["delisting", "rebrand", "market_condition", "listing", "other"]);

export async function loadKnownCanonicals(): Promise<Set<string>> {
  const [assets, aliases] = await Promise.all([
    getPool().query<{ symbol: string }>("SELECT symbol FROM v3.asset"),
    getPool().query<{ alias: string }>(`
      SELECT alias.symbol AS alias
      FROM v3.review_item r
      CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.payload->'aliases', '[]'::jsonb)) AS alias(symbol)
      WHERE r.kind = 'asset_alias' AND r.status = 'resolved'
    `),
  ]);
  const known = new Set(assets.rows.map((row) => row.symbol));
  for (const row of aliases.rows) known.add(row.alias);
  for (const alias of Object.keys(NEWER_TICKER)) known.add(alias);
  return known;
}

async function assetForSymbol(client: import("pg").PoolClient, symbol: string): Promise<string | null> {
  const result = await client.query<{ id: string }>(
    `SELECT a.id::text
     FROM v3.asset a
     WHERE a.symbol = $1
        OR a.symbol = $2
        OR a.symbol = (
          SELECT r.payload->>'winner'
          FROM v3.review_item r
          CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.payload->'aliases', '[]'::jsonb)) AS alias(symbol)
          WHERE r.kind = 'asset_alias' AND r.status = 'resolved' AND alias.symbol = $1
          LIMIT 1
        )
     ORDER BY a.id
     LIMIT 1`,
    [symbol, NEWER_TICKER[symbol] ?? symbol],
  );
  return result.rows[0]?.id ?? null;
}

export async function loadKnownUrls(exchange: string): Promise<Set<string>> {
  const result = await getPool().query<{ url: string }>(
    `SELECT a.url
     FROM v3.announcement a
     JOIN v3.exchange e ON e.id = a.exchange_id
     WHERE e.name = $1`,
    [exchange],
  );
  return new Set(result.rows.map((row) => row.url));
}

export async function loadCursor(source: string): Promise<CursorState> {
  const code = labelSource(source);
  if (!code) return { nextPage: 1, backfillDone: false };
  const result = await getPool().query<{ cursor: string; backfill_done: boolean }>(
    `SELECT c.cursor, c.backfill_done
     FROM v3.source_cursor c
     JOIN v3.data_source s ON s.id = c.data_source_id
     WHERE s.code = $1 AND c.job = 'announcements' AND c.feed = $2`,
    [code, source],
  );
  const row = result.rows[0];
  const page = Number(row?.cursor ?? "1");
  return { nextPage: Number.isFinite(page) && page > 0 ? page : 1, backfillDone: row?.backfill_done ?? false };
}

export async function openAnnouncementRun(): Promise<string> {
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO v3.run (job, status, started_at) VALUES ('announcements', 'running', NOW()) RETURNING id::text`,
  );
  return result.rows[0]!.id;
}

export async function finishAnnouncementRun(
  runId: string,
  results: { source: string; status: "ok" | "fail"; rowCount: number | null; detail: string | null }[],
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const ok = results.filter((result) => result.status === "ok").length;
    const failed = results.filter((result) => result.status === "fail").length;
    const status = failed > 0 && ok > 0 ? "partial" : failed > 0 ? "failed" : "ok";
    await client.query(
      `UPDATE v3.run SET finished_at = NOW(), status = $2::v3.run_status WHERE id = $1`,
      [runId, status],
    );
    await attachRunSources(client, runId, results);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Apply the current keyword file to rows already stored, and drop listings that a broad feed kept. */
export async function reclassifyStored(): Promise<{ updated: number; removed: number }> {
  const pool = getPool();
  const canonicals = await loadKnownCanonicals();
  const rows = await pool.query<{ id: string; exchange: string; title: string; excerpt: string | null }>(
    `SELECT a.id::text, e.name AS exchange, a.title, a.excerpt
     FROM v3.announcement a
     JOIN v3.exchange e ON e.id = a.exchange_id`,
  );
  let updated = 0;
  let removed = 0;
  for (const row of rows.rows) {
    const classified = classifyAnnouncement(row.title, row.excerpt ?? "");
    if (classified.category === "other" && (BROAD_ONLY_EXCHANGES.has(row.exchange) || outOfScopeTitle(row.title))) {
      await pool.query("DELETE FROM v3.announcement WHERE id = $1", [row.id]);
      removed += 1;
      continue;
    }
    const category = storedCategory(classified.category);
    const result = await pool.query(
      `UPDATE v3.announcement
       SET category = $2::v3.ann_category, subcategory = $3
       WHERE id = $1
         AND (category IS DISTINCT FROM $2::v3.ann_category OR subcategory IS DISTINCT FROM $3)`,
      [row.id, category, classified.subcategory],
    );
    updated += result.rowCount ?? 0;
    await pool.query("DELETE FROM v3.announcement_asset WHERE announcement_id = $1", [row.id]);
    const client = await pool.connect();
    try {
      for (const token of extractTokens(row.title, row.excerpt ?? "", canonicals)) {
        await linkToken(client, row.id, token.canonical, token.symbolAsWritten, token.market, token.matchConfidence);
      }
    } finally {
      client.release();
    }
  }
  if (updated || removed) console.log(`[reclassify] updated ${updated}, removed ${removed}`);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await preferDelistings(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { updated, removed };
}

function storedCategory(category: string): string {
  const stored = storedAnnouncementCategory(category);
  return CATEGORIES.has(stored) ? stored : "other";
}

async function linkToken(
  client: import("pg").PoolClient,
  announcementId: string,
  canonical: string,
  matched: string,
  market: string | null,
  confidence: string,
): Promise<void> {
  if (confidence !== "high" && confidence !== "medium") return;
  const assetId = await assetForSymbol(client, canonical);
  if (!assetId) return;
  const marketType = market === "spot" || market === "futures" || market === "margin" ? market : null;
  await client.query(
    `INSERT INTO v3.announcement_asset (announcement_id, asset_id, market_type, matched_text, confidence)
     VALUES ($1, $2, $3::v3.market_type, $4, $5::v3.match_confidence)
     ON CONFLICT (announcement_id, asset_id) DO UPDATE SET
       matched_text = EXCLUDED.matched_text,
       market_type = COALESCE(EXCLUDED.market_type, v3.announcement_asset.market_type),
       confidence = EXCLUDED.confidence`,
    [announcementId, assetId, marketType, matched, confidence],
  );
}

export async function storeSource(input: {
  source: string;
  broad: boolean;
  notices: RawNotice[];
  cursor: CursorState;
  canonicals: Set<string>;
}): Promise<{ kept: number }> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    let kept = 0;
    const seen = new Set<string>();
    for (const item of input.notices) {
      if (seen.has(item.sourceUrl)) continue;
      seen.add(item.sourceUrl);
      const classified = classifyAnnouncement(item.title, item.excerpt);
      if (input.broad && classified.category === "other") continue;
      const language = languageOf(item.title);
      const saved = await client.query<{ id: string }>(
        `INSERT INTO v3.announcement (
           exchange_id, url, title, published_at, category, subcategory, language, excerpt, fetched_at
         )
         SELECT e.id, $2, $3, $4, $5::v3.ann_category, $6, $7, $8, NOW()
         FROM v3.exchange e
         WHERE e.name = $1
         ON CONFLICT (url) DO UPDATE SET
           title = EXCLUDED.title,
           published_at = COALESCE(EXCLUDED.published_at, v3.announcement.published_at),
           category = EXCLUDED.category,
           subcategory = EXCLUDED.subcategory,
           language = EXCLUDED.language,
           excerpt = EXCLUDED.excerpt,
           fetched_at = EXCLUDED.fetched_at
         RETURNING id::text`,
        [
          item.exchange,
          item.sourceUrl,
          item.title,
          item.publishedAt,
          storedCategory(classified.category),
          classified.subcategory,
          language === "fa" ? "fa" : "en",
          item.excerpt,
        ],
      );
      const id = saved.rows[0]?.id;
      if (!id) continue;
      kept += 1;
      await client.query("DELETE FROM v3.announcement_asset WHERE announcement_id = $1", [id]);
      for (const token of extractTokens(item.title, item.excerpt, input.canonicals)) {
        await linkToken(client, id, token.canonical, token.symbolAsWritten, token.market, token.matchConfidence);
      }
    }
    const code = labelSource(input.source);
    if (code) {
      await client.query(
        `INSERT INTO v3.source_cursor (data_source_id, job, feed, cursor, backfill_done, updated_at)
         SELECT s.id, 'announcements', $2, $3, $4, NOW()
         FROM v3.data_source s
         WHERE s.code = $1
         ON CONFLICT (data_source_id, job, feed) DO UPDATE SET
           cursor = EXCLUDED.cursor,
           backfill_done = EXCLUDED.backfill_done,
           updated_at = EXCLUDED.updated_at`,
        [code, input.source, String(input.cursor.nextPage), input.cursor.backfillDone],
      );
    }
    await preferDelistings(client);
    await client.query("COMMIT");
    return { kept };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
