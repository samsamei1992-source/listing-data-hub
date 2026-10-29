import { storedAnnouncementCategory } from "./category";
import { getPool } from "../db";
import { languageOf, outOfScopeTitle } from "./classify";
import { excerptRefreshIds } from "./excerpts";
import { planAnnouncementTag, type PlannedTag, type RetagExample } from "./retag";
import { preferDelistings } from "../v3/delist";
import { attachRunSources } from "../v3/runs";
import { NEWER_TICKER, labelSource } from "../../scripts/migrate-v3/rules";
import { ANNOUNCEMENT_SOURCES } from "./sources";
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

export type ExcerptLookup = (row: { url: string; exchange: string; title: string; excerpt: string | null }) => Promise<
  { excerpt: string } | { error: string } | null
>;

export type RetagReport = {
  scanned: number;
  categoryChanges: number;
  subcategoryChanges: number;
  linksAdded: number;
  linksRemoved: number;
  confidenceChanges: number;
  removedAnnouncements: number;
  excerptChanges: number;
  excerptUnreachable: { url: string; title: string; error: string }[];
  unchanged: number;
  examples: RetagExample[];
};

type StoredAnnouncement = {
  id: string;
  exchange: string;
  url: string;
  title: string;
  excerpt: string | null;
  category: string;
  subcategory: string | null;
  source_category: string | null;
};

type StoredLink = {
  announcement_id: string;
  canonical: string;
  matched: string;
  confidence: string;
};

function linkKey(canonical: string, confidence: string, matched: string): string {
  return matched.toUpperCase() === canonical ? `${canonical} ${confidence}` : `${canonical} ${confidence} (${matched})`;
}

/** Re-classify and re-link stored announcements. Dry-run reads only, except excerpt lookups the caller asks for. */
export async function retagStored(options: {
  apply: boolean;
  dropOutOfScope?: boolean;
  fetchExcerpt?: ExcerptLookup;
}): Promise<RetagReport> {
  const pool = getPool();
  const canonicals = await loadKnownCanonicals();
  const column = await pool.query(
    `SELECT 1
     FROM information_schema.columns
     WHERE table_schema = 'v3' AND table_name = 'announcement' AND column_name = 'source_category'`,
  );
  const hasSourceCategory = (column.rowCount ?? 0) > 0;
  const sourceCategorySql = hasSourceCategory ? "a.source_category" : "NULL::text";
  const rows = await pool.query<StoredAnnouncement>(
    `SELECT a.id::text, e.name AS exchange, a.url, a.title, a.excerpt,
            a.category::text AS category, a.subcategory, ${sourceCategorySql} AS source_category
     FROM v3.announcement a
     JOIN v3.exchange e ON e.id = a.exchange_id
     ORDER BY a.published_at DESC NULLS LAST, a.id DESC`,
  );
  const links = await pool.query<StoredLink>(
    `SELECT t.announcement_id::text, asset.symbol AS canonical, t.matched_text AS matched, t.confidence::text AS confidence
     FROM v3.announcement_asset t
     JOIN v3.asset asset ON asset.id = t.asset_id`,
  );
  const linksByAnnouncement = new Map<string, StoredLink[]>();
  for (const link of links.rows) {
    const list = linksByAnnouncement.get(link.announcement_id) ?? [];
    list.push(link);
    linksByAnnouncement.set(link.announcement_id, list);
  }

  const report: RetagReport = {
    scanned: rows.rows.length,
    categoryChanges: 0,
    subcategoryChanges: 0,
    linksAdded: 0,
    linksRemoved: 0,
    confidenceChanges: 0,
    removedAnnouncements: 0,
    excerptChanges: 0,
    excerptUnreachable: [],
    unchanged: 0,
    examples: [],
  };
  const refreshed = new Map<string, string>();
  if (options.fetchExcerpt) {
    const refresh = excerptRefreshIds(rows.rows);
    for (const row of rows.rows) {
      if (!refresh.has(row.id)) continue;
      let result: { excerpt: string } | { error: string } | null;
      try {
        result = await options.fetchExcerpt(row);
      } catch (error) {
        result = { error: error instanceof Error ? error.message : String(error) };
      }
      if (!result) continue;
      if ("error" in result) {
        report.excerptUnreachable.push({ url: row.url, title: row.title, error: result.error });
        continue;
      }
      if (result.excerpt && result.excerpt !== (row.excerpt ?? "")) refreshed.set(row.id, result.excerpt);
    }
  }
  report.excerptChanges = refreshed.size;
  const planned = new Map<string, PlannedTag>();
  const drop = new Set<string>();
  for (const row of rows.rows) {
    const next = planAnnouncementTag(row.title, refreshed.get(row.id) ?? row.excerpt ?? "", canonicals, row.source_category);
    planned.set(row.id, next);
    if (options.dropOutOfScope && next.category === "other" && (BROAD_ONLY_EXCHANGES.has(row.exchange) || outOfScopeTitle(row.title))) {
      drop.add(row.id);
    }
  }

  const client = options.apply ? await pool.connect() : null;
  try {
    if (client) await client.query("BEGIN");
    for (const row of rows.rows) {
      const next = planned.get(row.id)!;
      const currentLinks = linksByAnnouncement.get(row.id) ?? [];
      if (drop.has(row.id)) {
        report.removedAnnouncements += 1;
        pushExample(report, row, next, currentLinks, [], true);
        if (client) await client.query("DELETE FROM v3.announcement WHERE id = $1", [row.id]);
        continue;
      }
      const categoryChanged = row.category !== next.category;
      const subcategoryChanged = (row.subcategory ?? null) !== (next.subcategory ?? null);
      const before = new Map(currentLinks.map((link) => [link.canonical, link]));
      const after = new Map(next.tokens.map((token) => [token.canonical, token]));
      const removed = [...before.keys()].filter((canonical) => !after.has(canonical));
      const added = [...after.keys()].filter((canonical) => !before.has(canonical));
      const changed = [...after.keys()].filter((canonical) => {
        const previous = before.get(canonical);
        const token = after.get(canonical)!;
        return previous && (previous.confidence !== token.matchConfidence || previous.matched !== token.symbolAsWritten);
      });
      if (categoryChanged) report.categoryChanges += 1;
      if (subcategoryChanged) report.subcategoryChanges += 1;
      report.linksRemoved += removed.length;
      report.linksAdded += added.length;
      report.confidenceChanges += changed.length;
      const touched = categoryChanged || subcategoryChanged || removed.length > 0 || added.length > 0 || changed.length > 0;
      if (!touched && !refreshed.has(row.id)) report.unchanged += 1;
      else pushExample(report, row, next, currentLinks, next.tokens, false);
      const excerpt = refreshed.get(row.id);
      if (client && excerpt) {
        await client.query(`UPDATE v3.announcement SET excerpt = $2 WHERE id = $1 AND excerpt IS DISTINCT FROM $2`, [row.id, excerpt]);
      }
      if (!client || !touched) continue;
      if (categoryChanged || subcategoryChanged) {
        await client.query(
          `UPDATE v3.announcement
           SET category = $2::v3.ann_category, subcategory = $3
           WHERE id = $1`,
          [row.id, storedCategory(next.category), next.subcategory],
        );
      }
      if (removed.length || added.length || changed.length) {
        await client.query("DELETE FROM v3.announcement_asset WHERE announcement_id = $1", [row.id]);
        for (const token of next.tokens) {
          await linkToken(client, row.id, token.canonical, token.symbolAsWritten, token.market, token.matchConfidence);
        }
      }
    }
    if (client) {
      const dirty =
        report.categoryChanges +
        report.subcategoryChanges +
        report.linksAdded +
        report.linksRemoved +
        report.confidenceChanges +
        report.removedAnnouncements;
      if (dirty) await preferDelistings(client);
      await client.query("COMMIT");
    }
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    throw error;
  } finally {
    client?.release();
  }
  return report;
}

function pushExample(
  report: RetagReport,
  row: StoredAnnouncement,
  next: PlannedTag,
  before: StoredLink[],
  after: { canonical: string; matchConfidence: string; symbolAsWritten: string }[],
  removedAnnouncement: boolean,
) {
  const interesting = /wallet maintenance|network upgrade|hard fork|deposit and withdrawal/i.test(row.title);
  if (report.examples.length >= 8 && !interesting) return;
  if (report.examples.some((example) => example.url === row.url)) return;
  const beforeMap = new Map(before.map((link) => [link.canonical, link]));
  const afterMap = new Map(after.map((token) => [token.canonical, token]));
  const example: RetagExample = {
    title: row.title,
    url: row.url,
    categoryFrom: `${row.category}/${row.subcategory ?? ""}`,
    categoryTo: removedAnnouncement ? "removed" : `${next.category}/${next.subcategory ?? ""}`,
    removed: before.filter((link) => !afterMap.has(link.canonical)).map((link) => linkKey(link.canonical, link.confidence, link.matched)),
    added: after
      .filter((token) => !beforeMap.has(token.canonical))
      .map((token) => linkKey(token.canonical, token.matchConfidence, token.symbolAsWritten)),
    changed: after
      .filter((token) => {
        const previous = beforeMap.get(token.canonical);
        return previous && (previous.confidence !== token.matchConfidence || previous.matched !== token.symbolAsWritten);
      })
      .map((token) => {
        const previous = beforeMap.get(token.canonical)!;
        return `${token.canonical} ${previous.confidence} → ${token.matchConfidence}`;
      }),
  };
  if (interesting) report.examples.unshift(example);
  else report.examples.push(example);
  if (report.examples.length > 12) report.examples.length = 12;
}

/** Apply the current keyword file to rows already stored, and drop listings that a broad feed kept. */
export async function reclassifyStored(): Promise<{ updated: number; removed: number }> {
  const report = await retagStored({ apply: true, dropOutOfScope: true });
  if (report.categoryChanges || report.subcategoryChanges || report.removedAnnouncements || report.linksAdded || report.linksRemoved) {
    console.log(
      `[reclassify] category ${report.categoryChanges}, subcategory ${report.subcategoryChanges}, links +${report.linksAdded}/-${report.linksRemoved}, removed ${report.removedAnnouncements}`,
    );
  }
  return { updated: report.categoryChanges + report.subcategoryChanges, removed: report.removedAnnouncements };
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
  if (confidence !== "high" && confidence !== "medium" && confidence !== "low") return;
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
  sourceCategory?: string | null;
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
      const sourceCategory = (item.sourceCategory || input.sourceCategory || "").trim() || null;
      const classified = planAnnouncementTag(item.title, item.excerpt, input.canonicals, sourceCategory);
      if (input.broad && classified.category === "other") continue;
      const language = languageOf(item.title);
      const saved = await client.query<{ id: string }>(
        `INSERT INTO v3.announcement (
           exchange_id, url, title, published_at, category, subcategory, source_category, language, excerpt, fetched_at
         )
         SELECT e.id, $2, $3, $4, $5::v3.ann_category, $6, $7, $8, $9, NOW()
         FROM v3.exchange e
         WHERE e.name = $1
         ON CONFLICT (url) DO UPDATE SET
           title = EXCLUDED.title,
           published_at = COALESCE(EXCLUDED.published_at, v3.announcement.published_at),
           category = EXCLUDED.category,
           subcategory = EXCLUDED.subcategory,
           source_category = COALESCE(EXCLUDED.source_category, v3.announcement.source_category),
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
          sourceCategory,
          language === "fa" ? "fa" : "en",
          item.excerpt,
        ],
      );
      const id = saved.rows[0]?.id;
      if (!id) continue;
      kept += 1;
      await client.query("DELETE FROM v3.announcement_asset WHERE announcement_id = $1", [id]);
      for (const token of classified.tokens) {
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
