import { messageOf } from "../collector/http";
import { classifyAnnouncement } from "./classify";
import { ANNOUNCEMENT_SOURCES } from "./sources";
import {
  finishAnnouncementRun,
  loadCursor,
  loadKnownUrls,
  loadKnownCanonicals,
  openAnnouncementRun,
  reclassifyStored,
  storeSource,
} from "./store";
import type { AnnouncementSource, CursorState, RawNotice } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 90;

function budgetMs(): number {
  const parsed = Number(process.env.ANNOUNCEMENTS_BUDGET_MS ?? "48000");
  return Number.isFinite(parsed) && parsed > 5000 ? parsed : 48_000;
}

function pageCap(source: AnnouncementSource): number {
  const parsed = Number(process.env.ANNOUNCEMENTS_MAX_PAGES ?? "");
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return source.maxPages;
}

async function pullPaged(
  source: AnnouncementSource,
  cursor: CursorState,
  known: Set<string>,
  cutoff: Date,
  deadline: number,
): Promise<{ notices: RawNotice[]; cursor: CursorState; pages: number }> {
  const next = { ...cursor };
  const notices: RawNotice[] = [];
  let page = next.backfillDone ? 1 : Math.max(1, next.nextPage);
  let pages = 0;
  const cap = pageCap(source);
  while (pages < cap && Date.now() < deadline) {
    const batch = await source.fetchPage!(page);
    pages += 1;
    if (batch.notices.length === 0) {
      next.backfillDone = true;
      next.nextPage = 1;
      break;
    }
    let crossed = false;
    let caughtUp = false;
    for (const item of batch.notices) {
      if (item.publishedAt && item.publishedAt.getTime() < cutoff.getTime()) {
        crossed = true;
        break;
      }
      if (next.backfillDone && known.has(item.sourceUrl)) {
        caughtUp = true;
        break;
      }
      if (!next.backfillDone && known.has(item.sourceUrl)) continue;
      notices.push(item);
      known.add(item.sourceUrl);
    }
    if (crossed || caughtUp || !batch.hasMore) {
      next.backfillDone = true;
      next.nextPage = 1;
      break;
    }
    page += 1;
    if (!next.backfillDone) next.nextPage = page;
  }
  return { notices, cursor: next, pages };
}

async function collectSource(
  source: AnnouncementSource,
  cutoff: Date,
  deadline: number,
  canonicals: Set<string>,
): Promise<{ status: "ok" | "fail"; rowCount: number | null; detail: string | null }> {
  const cursor = await loadCursor(source.name);
  const known = await loadKnownUrls(source.exchange);
  try {
    let notices: RawNotice[] = [];
    let next = cursor;
    let pages = 0;
    if (source.fetchOnce) {
      notices = await source.fetchOnce(known, cutoff, deadline);
      next = { nextPage: 1, backfillDone: true };
      pages = 1;
    } else {
      const pulled = await pullPaged(source, cursor, known, cutoff, deadline);
      notices = pulled.notices;
      next = pulled.cursor;
      pages = pulled.pages;
    }
    const stored = await storeSource({
      source: source.name,
      broad: source.broad,
      notices,
      cursor: next,
      canonicals,
    });
    const state = next.backfillDone ? "caught up" : `next page ${next.nextPage}`;
    return { status: "ok", rowCount: stored.kept, detail: `${stored.kept} kept, ${pages} page(s), ${state}` };
  } catch (error) {
    const detail = messageOf(error).slice(0, 500);
    return { status: "fail", rowCount: null, detail };
  }
}

export async function runAnnouncements(): Promise<{
  okSources: number;
  failedSources: number;
  stored: number;
  results: { source: string; status: "ok" | "fail"; rowCount: number | null; detail: string | null }[];
}> {
  const started = Date.now();
  const deadline = started + budgetMs();
  const cutoff = new Date(started - WINDOW_DAYS * DAY_MS);
  const runId = await openAnnouncementRun();
  const canonicals = await loadKnownCanonicals();
  const slice = Math.max(3500, Math.floor(budgetMs() / ANNOUNCEMENT_SOURCES.length));
  const results: { source: string; status: "ok" | "fail"; rowCount: number | null; detail: string | null }[] = [];

  for (const source of ANNOUNCEMENT_SOURCES) {
    if (Date.now() >= deadline) {
      results.push({ source: source.name, status: "ok", rowCount: 0, detail: "paused: time budget" });
      continue;
    }
    const sourceDeadline = Math.min(deadline, Date.now() + slice);
    const result = await collectSource(source, cutoff, sourceDeadline, canonicals);
    results.push({ source: source.name, ...result });
    const label = result.status === "ok" ? "ok" : "fail";
    console.log(`[${label}] ${source.name.padEnd(24)} ${result.detail ?? ""}`);
  }

  const pending = results
    .map((result, index) => ({ result, source: ANNOUNCEMENT_SOURCES[index]! }))
    .filter((item) => item.result.detail?.includes("next page"));
  for (const item of pending) {
    if (Date.now() >= deadline) break;
    const again = await collectSource(item.source, cutoff, deadline, canonicals);
    item.result.status = again.status;
    item.result.rowCount = (item.result.rowCount ?? 0) + (again.rowCount ?? 0);
    item.result.detail = again.detail;
    console.log(`[more] ${item.source.name.padEnd(24)} ${again.detail ?? ""}`);
  }

  await reclassifyStored();
  const stored = results.reduce((sum, result) => sum + (result.rowCount ?? 0), 0);
  const okSources = results.filter((result) => result.status === "ok").length;
  const failedSources = results.filter((result) => result.status === "fail").length;
  await finishAnnouncementRun(runId, results);
  console.log(`[done] announcements stored ${stored}, ok=${okSources} fail=${failedSources}`);
  return { okSources, failedSources, stored, results };
}
