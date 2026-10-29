import { EXCHANGES } from "../columns";
import { announcementKindOf, type AnnouncementKind } from "../announcements/filter";
import { listedPairs } from "../announcements/text";

const KIND_EMOJI: Record<AnnouncementKind, string> = {
  listing: "🟢",
  delisting: "🔴",
  futures: "📉",
  deposit_withdrawal: "🔧",
  market_change: "📊",
  rebrand: "🔁",
  pair_removal: "✂️",
  other: "📣",
};

const MARKET_ORDER = ["spot", "margin", "convert"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const MONTH_INDEX: Record<string, number> = {
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3, may: 4, june: 5, jun: 5,
  july: 6, jul: 6, august: 7, aug: 7, september: 8, sep: 8, sept: 8, october: 9, oct: 9, november: 10, nov: 10,
  december: 11, dec: 11,
};

const TITLE_CAP = 80;

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

/** One channel tag for the stored kind. Futures delistings stay #delisting. */
export function categoryHashtag(category: string, subcategory: string | null): string {
  const sub = subcategory ?? "";
  const presented = category === "market_condition" ? "market_change" : category;
  if (sub === "leverage") return "#leverage";
  if (sub === "network_upgrade" || sub === "hard_fork") return "#network_upgrade";
  if (sub === "wallet_maintenance" || sub === "deposit_withdrawal") return "#wallet";
  if (sub === "pair_removal") return "#pair_removal";
  if (sub === "token_swap" || sub === "rename" || presented === "rebrand") return "#rebrand";
  if (sub === "futures_delisting" || presented === "delisting") return "#delisting";
  if (presented === "listing") return "#listing";
  if (presented === "market_change") return "#market_change";
  return "#other";
}

export function exchangeHashtag(exchange: string): string {
  const slug = exchange.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return slug ? `#${slug}` : "";
}

export function tokenHashtag(symbol: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9]{0,20}$/.test(symbol)) return null;
  return `#${symbol.toUpperCase()}`;
}

const TRAILING_DATE = /\s+[-–—]\s+\d{4}[-./]\d{1,2}[-./]\d{1,2}\s*$|\s+\(\d{4}-\d{2}-\d{2}\)\s*$|\s+\([A-Za-z]+\s+\d{1,2}(?:,\s*\d{4})?\)\s*$/;
const TRAILING_KEEP = /\s+[-–—]\s+\d{4}[-./]\d{1,2}[-./]\d{1,2}\s*$|\s+\([^()]{1,48}\)\s*$/;

function clipHead(text: string, max: number): string {
  if (text.length <= max) return text.trimEnd();
  const slice = text.slice(0, max + 1);
  const space = slice.lastIndexOf(" ");
  const head = (space >= 12 ? slice.slice(0, space) : text.slice(0, max)).trimEnd();
  return head.replace(/(?:\s*[&,，、])+\s*$/g, "").trimEnd();
}

function capTitle(text: string): string {
  if (text.length <= TITLE_CAP) return text;
  const suffix = text.match(TRAILING_KEEP)?.[0] ?? "";
  if (!suffix || suffix.length > 36) return `${clipHead(text, TITLE_CAP - 1)}…`;
  const room = TITLE_CAP - suffix.length - 1;
  if (room < 12) return `${clipHead(text, TITLE_CAP - 1)}…`;
  return `${clipHead(text, room)}…${suffix}`;
}

/** Drop the exchange name. Keep the title's own casing, and keep a trailing date unless the body named an event time. */
export function shortTitle(title: string, exchange: string, options?: { dropDate?: boolean }): string {
  let text = title.replace(/\s+/g, " ").trim();
  const names = [...new Set([exchange, ...EXCHANGES])].filter(Boolean).sort((a, b) => b.length - a.length);
  const name = names.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  let changed = true;
  while (changed) {
    const next = text.replace(/^(?:Announcement Regarding|Announcement on|Notice of)\s+/i, "").replace(new RegExp(`^(?:${name})\\s+`, "i"), "");
    changed = next !== text;
    text = next.trim();
  }
  text = text.replace(/^[a-z]/, (letter) => letter.toUpperCase());
  if (options?.dropDate) text = text.replace(TRAILING_DATE, "").trim();
  return capTitle(text);
}

function utcDate(year: number, month: number, day: number, hour: number, minute: number): Date | null {
  if (month < 0 || month > 11 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const date = new Date(Date.UTC(year, month, day, hour, minute));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date;
}

/** `(UTC)` is not a word, so a trailing `\b` never matches it. `UTC` still needs a boundary. */
const UTC_MARK = String.raw`(?:\(UTC\)|UTC(?![A-Za-z]))`;

type FoundTime = { at: number; date: Date; relevant: boolean };

function hour24(hour: number, ampm: string | undefined): number {
  if (!ampm) return hour;
  const pm = ampm.toUpperCase() === "PM";
  if (hour === 12) return pm ? 12 : 0;
  return pm ? hour + 12 : hour;
}

function consider(found: FoundTime[], text: string, at: number, date: Date | null) {
  if (!date) return;
  const before = text.slice(Math.max(0, at - 80), at);
  const relevant = /maint|suspend|start|upgrade|effective|take place|resum|migrat/i.test(before);
  found.push({ at, date, relevant });
}

/** The first maintenance, suspension, or start time. A bare date is not enough. */
export function statedUtcTime(title: string, excerpt: string): Date | null {
  const text = `${title}\n${excerpt}`.replace(/\s+/g, " ");
  const found: FoundTime[] = [];
  const iso = new RegExp(
    String.raw`(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?\s*${UTC_MARK}`,
    "gi",
  );
  for (const match of text.matchAll(iso)) {
    consider(
      found,
      text,
      match.index ?? 0,
      utcDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour24(Number(match[4]), match[6]), Number(match[5])),
    );
  }
  const clockOn = new RegExp(String.raw`\bat\s+(\d{1,2}):(\d{2})\s*(?:${UTC_MARK})\s+on\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})`, "gi");
  for (const match of text.matchAll(clockOn)) {
    const month = MONTH_INDEX[match[3]!.toLowerCase()];
    consider(found, text, match.index ?? 0, month == null ? null : utcDate(Number(match[5]), month, Number(match[4]), Number(match[1]), Number(match[2])));
  }
  const onClock = new RegExp(String.raw`\bat\s+(\d{1,2}):(\d{2})\s+on\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\s*${UTC_MARK}`, "gi");
  for (const match of text.matchAll(onClock)) {
    const month = MONTH_INDEX[match[3]!.toLowerCase()];
    consider(found, text, match.index ?? 0, month == null ? null : utcDate(Number(match[5]), month, Number(match[4]), Number(match[1]), Number(match[2])));
  }
  const monthClock = new RegExp(String.raw`([A-Za-z]+)\s+(\d{1,2})(?:\s+|\s*,\s*)(\d{4}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)?\s*${UTC_MARK}`, "gi");
  for (const match of text.matchAll(monthClock)) {
    const month = MONTH_INDEX[match[1]!.toLowerCase()];
    consider(
      found,
      text,
      match.index ?? 0,
      month == null ? null : utcDate(Number(match[3]), month, Number(match[2]), hour24(Number(match[4]), match[6]), Number(match[5])),
    );
  }
  found.sort((a, b) => a.at - b.at);
  return (found.find((item) => item.relevant) ?? found[0])?.date ?? null;
}

export function formatUtc(value: Date | null): string {
  if (!value || Number.isNaN(value.getTime())) return "time unknown";
  const hh = String(value.getUTCHours()).padStart(2, "0");
  const mm = String(value.getUTCMinutes()).padStart(2, "0");
  return `${MONTHS[value.getUTCMonth()]} ${value.getUTCDate()} ${hh}:${mm} UTC`;
}

export { listedPairs } from "../announcements/text";

export type TelegramChip = {
  symbol: string;
  markets: string[];
};

export function formatTelegramMessage(input: {
  exchange: string;
  category: string;
  subcategory: string | null;
  title: string;
  excerpt: string;
  url: string;
  publishedAt: Date | null;
  tokens: TelegramChip[];
}): string {
  const kind = announcementKindOf(input.category, input.subcategory);
  const stated = statedUtcTime(input.title, input.excerpt);
  const timeLabel = stated ? formatUtc(stated) : input.publishedAt ? `posted ${formatUtc(input.publishedAt)}` : "time unknown";
  const pairs = kind === "pair_removal" ? listedPairs(`${input.title}\n${input.excerpt}`) : [];
  const chips = pairs.length
    ? escapeHtml(pairs.join(", "))
    : input.tokens
        .map((token) => {
          const markets = [...token.markets].filter((market) => MARKET_ORDER.includes(market));
          markets.sort((a, b) => MARKET_ORDER.indexOf(a) - MARKET_ORDER.indexOf(b));
          const book = markets.length ? ` · ${markets.join(", ")}` : "";
          return `$${escapeHtml(token.symbol)}${book}`;
        })
        .join(" · ");
  const tags = [
    categoryHashtag(input.category, input.subcategory),
    exchangeHashtag(input.exchange),
    ...(pairs.length ? [] : input.tokens.map((token) => tokenHashtag(token.symbol)).filter((tag): tag is string => tag != null)),
  ].filter((tag, index, all) => tag && all.indexOf(tag) === index);
  const line2 = [chips, timeLabel, `<a href="${escapeAttr(input.url)}">Original</a>`].filter(Boolean).join(" · ");
  return [
    `${KIND_EMOJI[kind]} <b>${escapeHtml(input.exchange)}</b> · ${escapeHtml(shortTitle(input.title, input.exchange, { dropDate: Boolean(stated) }))}`,
    line2,
    tags.join(" "),
  ].join("\n");
}
