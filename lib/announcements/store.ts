import { getPool } from "../db";
import { classifyAnnouncement, languageOf, outOfScopeTitle } from "./classify";
import { ANNOUNCEMENT_SOURCES } from "./sources";
import { extractTokens } from "./tokens";
import type { CursorState, RawNotice } from "./types";

const BROAD_ONLY_EXCHANGES = new Set(
  [...new Set(ANNOUNCEMENT_SOURCES.map((source) => source.exchange))].filter(
    (exchange) => ANNOUNCEMENT_SOURCES.filter((source) => source.exchange === exchange).every((source) => source.broad),
  ),
);

export async function loadKnownCanonicals(): Promise<Set<string>> {
  const result = await getPool().query<{ canonical: string }>("SELECT DISTINCT canonical FROM instruments");
  return new Set(result.rows.map((row) => row.canonical));
}

export async function loadKnownUrls(exchange: string): Promise<Set<string>> {
  const result = await getPool().query<{ source_url: string }>(
    "SELECT source_url FROM announcements WHERE exchange = $1",
    [exchange],
  );
  return new Set(result.rows.map((row) => row.source_url));
}

export async function loadCursor(source: string): Promise<CursorState> {
  const result = await getPool().query<{ next_page: number; backfill_done: boolean }>(
    "SELECT next_page, backfill_done FROM announcement_cursors WHERE source = $1",
    [source],
  );
  const row = result.rows[0];
  return { nextPage: row?.next_page ?? 1, backfillDone: row?.backfill_done ?? false };
}

export async function openAnnouncementRun(): Promise<string> {
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO runs (started_at, kind, ok_sources, failed_sources) VALUES (NOW(), 'announcements', 0, 0) RETURNING id::text`,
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
    for (const result of results) {
      await client.query(
        `INSERT INTO source_results (run_id, source, status, row_count, detail)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (run_id, source) DO UPDATE SET
           status = EXCLUDED.status,
           row_count = EXCLUDED.row_count,
           detail = EXCLUDED.detail`,
        [runId, result.source, result.status, result.rowCount, result.detail],
      );
    }
    const ok = results.filter((result) => result.status === "ok").length;
    const failed = results.filter((result) => result.status === "fail").length;
    await client.query(
      `UPDATE runs SET finished_at = NOW(), ok_sources = $2, failed_sources = $3 WHERE id = $1`,
      [runId, ok, failed],
    );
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
  const rows = await pool.query<{ id: string; exchange: string; title: string; raw_excerpt: string | null }>(
    "SELECT id::text, exchange, title, raw_excerpt FROM announcements",
  );
  let updated = 0;
  let removed = 0;
  for (const row of rows.rows) {
    const classified = classifyAnnouncement(row.title, row.raw_excerpt ?? "");
    if (classified.category === "other" && (BROAD_ONLY_EXCHANGES.has(row.exchange) || outOfScopeTitle(row.title))) {
      await pool.query("DELETE FROM announcements WHERE id = $1", [row.id]);
      removed += 1;
      continue;
    }
    const result = await pool.query(
      `UPDATE announcements
       SET category = $2, subcategory = $3
       WHERE id = $1
         AND (category IS DISTINCT FROM $2 OR subcategory IS DISTINCT FROM $3)`,
      [row.id, classified.category, classified.subcategory],
    );
    updated += result.rowCount ?? 0;
    await pool.query("DELETE FROM announcement_tokens WHERE announcement_id = $1", [row.id]);
    for (const token of extractTokens(row.title, row.raw_excerpt ?? "", canonicals)) {
      await pool.query(
        `INSERT INTO announcement_tokens (announcement_id, canonical, symbol_as_written, market, match_confidence)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (announcement_id, canonical) DO NOTHING`,
        [row.id, token.canonical, token.symbolAsWritten, token.market, token.matchConfidence],
      );
    }
  }
  if (updated || removed) console.log(`[reclassify] updated ${updated}, removed ${removed}`);
  return { updated, removed };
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
      const saved = await client.query<{ id: string }>(
        `INSERT INTO announcements (
           exchange, source_url, title, published_at, category, subcategory, language, raw_excerpt, fetched_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (exchange, source_url) DO UPDATE SET
           title = EXCLUDED.title,
           published_at = COALESCE(EXCLUDED.published_at, announcements.published_at),
           category = EXCLUDED.category,
           subcategory = EXCLUDED.subcategory,
           language = EXCLUDED.language,
           raw_excerpt = EXCLUDED.raw_excerpt,
           fetched_at = EXCLUDED.fetched_at
         RETURNING id::text`,
        [
          item.exchange,
          item.sourceUrl,
          item.title,
          item.publishedAt,
          classified.category,
          classified.subcategory,
          languageOf(item.title),
          item.excerpt,
        ],
      );
      const id = saved.rows[0]?.id;
      if (!id) continue;
      kept += 1;
      await client.query("DELETE FROM announcement_tokens WHERE announcement_id = $1", [id]);
      const tokens = extractTokens(item.title, item.excerpt, input.canonicals);
      for (const token of tokens) {
        await client.query(
          `INSERT INTO announcement_tokens (announcement_id, canonical, symbol_as_written, market, match_confidence)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (announcement_id, canonical) DO UPDATE SET
             symbol_as_written = EXCLUDED.symbol_as_written,
             market = EXCLUDED.market,
             match_confidence = EXCLUDED.match_confidence`,
          [id, token.canonical, token.symbolAsWritten, token.market, token.matchConfidence],
        );
      }
    }
    await client.query(
      `INSERT INTO announcement_cursors (source, next_page, backfill_done, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (source) DO UPDATE SET
         next_page = EXCLUDED.next_page,
         backfill_done = EXCLUDED.backfill_done,
         updated_at = EXCLUDED.updated_at`,
      [input.source, input.cursor.nextPage, input.cursor.backfillDone],
    );
    await client.query("COMMIT");
    return { kept };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
