import { EXCHANGES } from "../columns";
import type { AnnouncementCategory } from "./rules";

const CATEGORIES = new Set<AnnouncementCategory>(["delisting", "rebrand", "market_change", "other"]);

export type AnnouncementFilter = {
  exchanges: string[];
  excludeExchanges: string[];
  category: AnnouncementCategory | null;
  token: string | null;
  from: string | null;
  to: string | null;
  listedExchange: string | null;
  listedMarket: string | null;
  all: boolean;
  page: number;
};

export const PAGE_SIZE = 30;

export function defaultAnnouncementFilter(): AnnouncementFilter {
  return {
    exchanges: [],
    excludeExchanges: ["Nobitex"],
    category: null,
    token: null,
    from: null,
    to: null,
    listedExchange: "Nobitex",
    listedMarket: null,
    all: false,
    page: 1,
  };
}

function day(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return value;
}

function names(value: string | null): string[] {
  if (!value) return [];
  const allowed = new Set(EXCHANGES);
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => allowed.has(item));
}

export function isDefaultAnnouncementFilter(filter: AnnouncementFilter): boolean {
  return (
    !filter.all &&
    filter.exchanges.length === 0 &&
    filter.excludeExchanges.length === 1 &&
    filter.excludeExchanges[0] === "Nobitex" &&
    filter.category == null &&
    filter.token == null &&
    filter.from == null &&
    filter.to == null &&
    filter.listedExchange === "Nobitex" &&
    filter.listedMarket == null
  );
}

export function parseAnnouncementQuery(params: URLSearchParams): AnnouncementFilter {
  const page = Number(params.get("page") ?? "1");
  const explicit = ["exchange", "exclude", "category", "token", "from", "to", "listed", "listedExchange", "listedMarket", "all"].some(
    (key) => params.has(key),
  );
  if (!explicit) {
    return { ...defaultAnnouncementFilter(), page: Number.isFinite(page) && page > 0 ? Math.floor(page) : 1 };
  }
  const categoryRaw = params.get("category");
  const category = categoryRaw && CATEGORIES.has(categoryRaw as AnnouncementCategory) ? (categoryRaw as AnnouncementCategory) : null;
  const listedParam = params.get("listed");
  const listedExchangeParam = params.get("listedExchange");
  const listedMarketParam = params.get("listedMarket");
  let listed = listedParam ?? "";
  if (!listed && listedExchangeParam) {
    const market = listedMarketParam && listedMarketParam !== "any" ? listedMarketParam : "";
    listed = market ? `${listedExchangeParam}:${market}` : listedExchangeParam;
  }
  const [listedExchangeRaw, listedMarketRaw] = listed.split(":");
  const listedExchange = names(listedExchangeRaw ?? "")[0] ?? null;
  const listedMarket = listedMarketRaw && ["spot", "futures", "margin", "alpha", "convert"].includes(listedMarketRaw) ? listedMarketRaw : null;
  const token = (params.get("token") ?? "").trim().toUpperCase();
  return {
    exchanges: names(params.get("exchange")),
    excludeExchanges: params.has("exclude") ? names(params.get("exclude")) : [],
    category,
    token: token || null,
    from: day(params.get("from")),
    to: day(params.get("to")),
    listedExchange,
    listedMarket: listedExchange ? listedMarket : null,
    all: params.get("all") === "1",
    page: Number.isFinite(page) && page > 0 ? Math.floor(page) : 1,
  };
}

export function serializeAnnouncementQuery(filter: AnnouncementFilter): string {
  if (isDefaultAnnouncementFilter(filter) && filter.page === 1) return "exclude=Nobitex&listed=Nobitex";
  const params = new URLSearchParams();
  if (filter.all && filter.exchanges.length === 0 && filter.excludeExchanges.length === 0 && !filter.category && !filter.token && !filter.from && !filter.to && !filter.listedExchange) {
    params.set("all", "1");
  } else {
    if (filter.exchanges.length) params.set("exchange", filter.exchanges.join(","));
    if (filter.excludeExchanges.length) params.set("exclude", filter.excludeExchanges.join(","));
    if (filter.category) params.set("category", filter.category);
    if (filter.token) params.set("token", filter.token);
    if (filter.from) params.set("from", filter.from);
    if (filter.to) params.set("to", filter.to);
    if (filter.listedExchange) {
      params.set("listed", filter.listedMarket ? `${filter.listedExchange}:${filter.listedMarket}` : filter.listedExchange);
    }
  }
  if (filter.page > 1) params.set("page", String(filter.page));
  if ([...params.keys()].length === 0) params.set("all", "1");
  return params.toString();
}
