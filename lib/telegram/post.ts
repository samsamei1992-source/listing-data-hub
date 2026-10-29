import { NOBITEX_LISTED_MARKETS, announcementKindOf } from "../announcements/filter";
import { getPool } from "../db";
import { formatTelegramMessage, type TelegramChip } from "./format";

const DAY_MS = 24 * 60 * 60 * 1000;
const BACKFILL_DAYS = 7;
const GAP_MS = 3_200;
const RUN_BUDGET_MS = 48_000;
const DEFAULT_CAP = 12;

export type TelegramConfig = { token: string; chatId: string };

export function telegramConfig(): TelegramConfig | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = process.env.TELEGRAM_CHANNEL_ID?.trim() ?? "";
  if (!token || !chatId) return null;
  return { token, chatId };
}

export function postsPerRun(): number {
  const parsed = Number(process.env.TELEGRAM_MAX_PER_RUN ?? DEFAULT_CAP);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_CAP;
  return Math.min(30, Math.floor(parsed));
}

type QueueRow = {
  id: string;
  exchange: string;
  title: string;
  url: string;
  published_at: Date | null;
  category: string;
  subcategory: string | null;
  excerpt: string;
};

type TokenRow = {
  announcement_id: string;
  symbol: string;
  market: string;
};

export type TelegramPreview = {
  mode: "backfill" | "incremental" | "skipped";
  note: string;
  count: number;
  messages: { id: string; publishedAt: string | null; text: string }[];
};

type StateRow = {
  window_start: Date | null;
  window_end: Date | null;
  backfill_done: boolean;
};

const SELECT_SQL = `
SELECT a.id::text, e.name AS exchange, a.title, a.url, a.published_at,
       a.category::text AS category, a.subcategory, COALESCE(a.excerpt, '') AS excerpt
FROM v3.announcement a
JOIN v3.exchange e ON e.id = a.exchange_id
WHERE e.name <> 'Nobitex'
  AND a.language = 'en'
  AND a.published_at >= $1
  AND ($2::timestamptz IS NULL OR a.published_at <= $2)
  /*POSTED*/
  AND EXISTS (
    SELECT 1
    FROM v3.announcement_asset t
    WHERE t.announcement_id = a.id
      AND t.confidence = 'high'
      AND t.asset_id IN (
        SELECT ticker.asset_id
        FROM v3.listing l
        JOIN v3.market m ON m.id = l.market_id
        JOIN v3.exchange listed_exchange ON listed_exchange.id = l.exchange_id
        JOIN v3.exchange_ticker ticker ON ticker.id = l.exchange_ticker_id
        WHERE l.status = 'active'
          AND listed_exchange.name = 'Nobitex'
          AND m.type = ANY($3::v3.market_type[])
      )
  )
ORDER BY a.published_at ASC, a.id ASC
LIMIT $4
`;

async function tableExists(name: "telegram_post" | "telegram_state"): Promise<boolean> {
  const result = await getPool().query<{ present: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS present`, [`v3.${name}`]);
  return Boolean(result.rows[0]?.present);
}

async function loadState(): Promise<StateRow | null> {
  if (!(await tableExists("telegram_state"))) return null;
  const result = await getPool().query<StateRow>(
    `SELECT window_start, window_end, backfill_done FROM v3.telegram_state WHERE id = true`,
  );
  return result.rows[0] ?? null;
}

async function noteState(note: string): Promise<void> {
  await getPool().query(
    `INSERT INTO v3.telegram_state (id, last_note, last_run_at)
     VALUES (true, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET last_note = EXCLUDED.last_note, last_run_at = EXCLUDED.last_run_at`,
    [note],
  );
}

function windowFor(state: StateRow | null, now: Date): { start: Date; end: Date | null; mode: "backfill" | "incremental" } {
  if (!state?.backfill_done) {
    return {
      start: state?.window_start ?? new Date(now.getTime() - BACKFILL_DAYS * DAY_MS),
      end: state?.window_end ?? now,
      mode: "backfill",
    };
  }
  return { start: state.window_end ?? now, end: null, mode: "incremental" };
}

async function chipsFor(ids: string[]): Promise<Map<string, TelegramChip[]>> {
  const map = new Map<string, TelegramChip[]>();
  if (!ids.length) return map;
  const result = await getPool().query<TokenRow>(
    `SELECT t.announcement_id::text, asset.symbol, m.type::text AS market
     FROM v3.announcement_asset t
     JOIN v3.asset asset ON asset.id = t.asset_id
     JOIN v3.exchange_ticker ticker ON ticker.asset_id = asset.id
     JOIN v3.listing l ON l.exchange_ticker_id = ticker.id AND l.status = 'active'
     JOIN v3.market m ON m.id = l.market_id
     JOIN v3.exchange listed_exchange ON listed_exchange.id = l.exchange_id
     WHERE t.announcement_id = ANY($1::bigint[])
       AND t.confidence = 'high'
       AND listed_exchange.name = 'Nobitex'
       AND m.type = ANY($2::v3.market_type[])
     ORDER BY asset.symbol, m.type`,
    [ids, [...NOBITEX_LISTED_MARKETS]],
  );
  const grouped = new Map<string, Map<string, Set<string>>>();
  for (const row of result.rows) {
    const bySymbol = grouped.get(row.announcement_id) ?? new Map<string, Set<string>>();
    const markets = bySymbol.get(row.symbol) ?? new Set<string>();
    markets.add(row.market);
    bySymbol.set(row.symbol, markets);
    grouped.set(row.announcement_id, bySymbol);
  }
  for (const [id, bySymbol] of grouped) {
    map.set(
      id,
      [...bySymbol.entries()].map(([symbol, markets]) => ({ symbol, markets: [...markets] })),
    );
  }
  return map;
}

async function queueSql(): Promise<string> {
  const posted = (await tableExists("telegram_post"))
    ? `AND NOT EXISTS (
        SELECT 1 FROM v3.telegram_post p
        WHERE p.announcement_id = a.id AND p.status IN ('pending', 'sent')
      )`
    : "";
  return SELECT_SQL.replace("/*POSTED*/", posted);
}

async function loadQueue(limit: number): Promise<{ mode: "backfill" | "incremental"; rows: QueueRow[]; chips: Map<string, TelegramChip[]> }> {
  const state = await loadState();
  const bounds = windowFor(state, new Date());
  const rows = await getPool().query<QueueRow>(await queueSql(), [bounds.start, bounds.end, [...NOBITEX_LISTED_MARKETS], limit]);
  const chips = await chipsFor(rows.rows.map((row) => row.id));
  return { mode: bounds.mode, rows: rows.rows, chips };
}

export async function previewTelegram(limit = 50): Promise<TelegramPreview> {
  const queue = await loadQueue(limit);
  const missing = telegramConfig() ? "" : " TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is unset; nothing will be sent.";
  return {
    mode: queue.mode,
    note:
      (queue.mode === "backfill" ? `last ${BACKFILL_DAYS} days, oldest first` : "announcements published after the backfill window") +
      missing,
    count: queue.rows.length,
    messages: queue.rows.map((row) => ({
      id: row.id,
      publishedAt: row.published_at ? row.published_at.toISOString() : null,
      text: formatTelegramMessage({
        exchange: row.exchange,
        category: row.category,
        subcategory: row.subcategory,
        title: row.title,
        excerpt: row.excerpt,
        url: row.url,
        publishedAt: row.published_at,
        tokens: queue.chips.get(row.id) ?? [],
      }),
    })),
  };
}

type SendResult = { messageId: number } | { retryAfter: number } | { error: string };

async function sendMessage(config: TelegramConfig, html: string): Promise<SendResult> {
  const response = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json()) as {
    ok?: boolean;
    description?: string;
    parameters?: { retry_after?: number };
    result?: { message_id?: number };
  };
  if (response.status === 429) return { retryAfter: Number(body.parameters?.retry_after ?? 1) };
  if (!response.ok || !body.ok || !body.result?.message_id) return { error: body.description || `HTTP ${response.status}` };
  return { messageId: body.result.message_id };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function claim(id: string, chatId: string): Promise<boolean> {
  const result = await getPool().query(
    `INSERT INTO v3.telegram_post (announcement_id, chat_id, status)
     VALUES ($1, $2, 'pending')
     ON CONFLICT (announcement_id) DO UPDATE
       SET status = 'pending', error = NULL, chat_id = EXCLUDED.chat_id, message_id = NULL, posted_at = NULL
       WHERE v3.telegram_post.status = 'error'
     RETURNING announcement_id`,
    [id, chatId],
  );
  return (result.rowCount ?? 0) > 0;
}

async function release(id: string): Promise<void> {
  await getPool().query(`DELETE FROM v3.telegram_post WHERE announcement_id = $1 AND status = 'pending'`, [id]);
}

async function markSent(id: string, messageId: number): Promise<void> {
  await getPool().query(
    `UPDATE v3.telegram_post
     SET status = 'sent', message_id = $2, posted_at = NOW(), error = NULL
     WHERE announcement_id = $1`,
    [id, messageId],
  );
}

async function markError(id: string, error: string): Promise<void> {
  await getPool().query(
    `UPDATE v3.telegram_post SET status = 'error', error = $2 WHERE announcement_id = $1 AND status = 'pending'`,
    [id, error.slice(0, 500)],
  );
}

async function openWindow(): Promise<void> {
  const now = new Date();
  await getPool().query(
    `INSERT INTO v3.telegram_state (id, window_start, window_end, backfill_done, last_run_at)
     VALUES (true, $1, $2, false, NOW())
     ON CONFLICT (id) DO UPDATE SET
       window_start = COALESCE(v3.telegram_state.window_start, EXCLUDED.window_start),
       window_end = COALESCE(v3.telegram_state.window_end, EXCLUDED.window_end),
       last_run_at = EXCLUDED.last_run_at`,
    [new Date(now.getTime() - BACKFILL_DAYS * DAY_MS), now],
  );
}

async function finishBackfillIfDrained(): Promise<void> {
  const state = await loadState();
  if (!state || state.backfill_done) return;
  const left = await getPool().query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM (${await queueSql()}) q`,
    [state.window_start, state.window_end, [...NOBITEX_LISTED_MARKETS], 1],
  );
  if (Number(left.rows[0]?.n ?? 0) > 0) return;
  await getPool().query(`UPDATE v3.telegram_state SET backfill_done = true, last_note = 'backfill complete' WHERE id = true`);
}

export async function postTelegramQueue(): Promise<{
  skipped: boolean;
  note: string;
  sent: number;
  failed: number;
  mode: string;
}> {
  const config = telegramConfig();
  if (!config) {
    const note = "TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is unset";
    try {
      await noteState(note);
    } catch (error) {
      console.error(`[telegram] ${note}; state was not saved`);
      console.error(error instanceof Error ? error.message : error);
    }
    return { skipped: true, note, sent: 0, failed: 0, mode: "skipped" };
  }
  await openWindow();
  const deadline = Date.now() + RUN_BUDGET_MS;
  const queue = await loadQueue(postsPerRun());
  let sent = 0;
  let failed = 0;
  for (const row of queue.rows) {
    if (Date.now() >= deadline) break;
    const owned = await claim(row.id, config.chatId);
    if (!owned) continue;
    const html = formatTelegramMessage({
      exchange: row.exchange,
      category: row.category,
      subcategory: row.subcategory,
      title: row.title,
      excerpt: row.excerpt,
      url: row.url,
      publishedAt: row.published_at,
      tokens: queue.chips.get(row.id) ?? [],
    });
    try {
      let result = await sendMessage(config, html);
      if ("retryAfter" in result) {
        const wait = Math.max(1, result.retryAfter) * 1000;
        if (Date.now() + wait + 4_000 >= deadline) {
          await release(row.id);
          break;
        }
        await sleep(wait);
        result = await sendMessage(config, html);
      }
      if ("messageId" in result) {
        await markSent(row.id, result.messageId);
        sent += 1;
      } else if ("retryAfter" in result) {
        await release(row.id);
        break;
      } else {
        await markError(row.id, result.error);
        failed += 1;
      }
    } catch (error) {
      await release(row.id);
      console.error(`[telegram] ${error instanceof Error ? error.message : error}`);
      break;
    }
    if (Date.now() + GAP_MS < deadline) await sleep(GAP_MS);
  }
  await finishBackfillIfDrained();
  const note = `${queue.mode}: sent ${sent}, failed ${failed}`;
  await noteState(note);
  console.log(`[telegram] ${note} kind-sample ${queue.rows[0] ? announcementKindOf(queue.rows[0].category, queue.rows[0].subcategory) : "none"}`);
  return { skipped: false, note, sent, failed, mode: queue.mode };
}
