import { EXCHANGES } from "../columns";
import { DEPOSIT_SUBCATEGORIES } from "./classify";
import type { AnnouncementCategory } from "./rules";

const CATEGORIES = new Set<AnnouncementCategory>(["delisting", "rebrand", "market_change", "listing", "other"]);

/** Grouping the page offers. Deposit and market change are separate. */
export type AnnouncementKind = "listing" | "delisting" | "futures" | "deposit_withdrawal" | "market_change" | "rebrand" | "pair_removal" | "other";

const KINDS = new Set<AnnouncementKind>(["listing", "delisting", "futures", "deposit_withdrawal", "market_change", "rebrand", "pair_removal", "other"]);

const KIND_LABEL: Record<AnnouncementKind, string> = {
  listing: "Listing",
  delisting: "Delisting",
  futures: "Futures",
  deposit_withdrawal: "Deposit & withdrawal",
  market_change: "Market change",
  rebrand: "Rebrand",
  pair_removal: "Pair removal",
  other: "Other",
};

export function announcementKindOf(category: string, subcategory: string | null): AnnouncementKind {
  const presented = category === "market_condition" ? "market_change" : category;
  const sub = subcategory ?? "";
  if (sub === "pair_removal") return "pair_removal";
  if (sub === "futures_delisting") return "futures";
  if ((DEPOSIT_SUBCATEGORIES as readonly string[]).includes(sub)) return "deposit_withdrawal";
  if (presented === "listing") return "listing";
  if (presented === "delisting") return "delisting";
  if (presented === "market_change") return "market_change";
  if (presented === "rebrand") return "rebrand";
  return "other";
}

export function announcementKindLabel(category: string, subcategory: string | null): string {
  return KIND_LABEL[announcementKindOf(category, subcategory)];
}

/** Subcategory text that adds something the kind label does not already say. */
export function announcementDetailLabel(category: string, subcategory: string | null): string | null {
  if (!subcategory) return null;
  const kind = announcementKindOf(category, subcategory);
  if (kind === "deposit_withdrawal" || kind === "futures" || kind === "listing" || kind === "pair_removal") return null;
  if (subcategory === "delisting" || subcategory === "rebrand") return null;
  return subcategory.replaceAll("_", " ");
}

export type AnnouncementFilter = {
  exchanges: string[];
  excludeExchanges: string[];
  category: AnnouncementCategory | null;
  kind: AnnouncementKind | null;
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
    excludeExchanges: [],
    category: null,
    kind: null,
    token: null,
    from: null,
    to: null,
    listedExchange: "Nobitex",
    listedMarket: null,
    all: false,
    page: 1,
  };
}

/** Spot, margin, and convert. Futures and alpha are different products. */
export const NOBITEX_LISTED_MARKETS = ["spot", "margin", "convert"] as const;

export function announcementKindClause(kind: AnnouncementKind): string {
  const deposit = DEPOSIT_SUBCATEGORIES.map((item) => `'${item}'`).join(", ");
  switch (kind) {
    case "listing":
      return "a.category = 'listing'";
    case "delisting":
      return "a.category = 'delisting' AND COALESCE(a.subcategory, '') <> 'futures_delisting'";
    case "futures":
      return "a.subcategory = 'futures_delisting'";
    case "deposit_withdrawal":
      return `a.subcategory IN (${deposit})`;
    case "market_change":
      return `a.category = 'market_condition' AND COALESCE(a.subcategory, '') NOT IN (${deposit}, 'pair_removal')`;
    case "pair_removal":
      return "a.subcategory = 'pair_removal'";
    case "rebrand":
      return "a.category = 'rebrand'";
    case "other":
      return "a.category = 'other'";
  }
}

function day(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return value;
}

function exchangeName(value: string): string | null {
  const needle = value.trim().toLowerCase();
  if (!needle) return null;
  return EXCHANGES.find((item) => item.toLowerCase() === needle) ?? null;
}

function names(value: string | null): string[] {
  if (!value) return [];
  const found: string[] = [];
  for (const item of value.split(",")) {
    const name = exchangeName(item);
    if (name && !found.includes(name)) found.push(name);
  }
  return found;
}

export function isDefaultAnnouncementFilter(filter: AnnouncementFilter): boolean {
  return (
    !filter.all &&
    filter.exchanges.length === 0 &&
    filter.excludeExchanges.length === 0 &&
    filter.category == null &&
    filter.kind == null &&
    filter.token == null &&
    filter.from == null &&
    filter.to == null &&
    filter.listedExchange === "Nobitex" &&
    filter.listedMarket == null
  );
}

export function parseAnnouncementQuery(params: URLSearchParams): AnnouncementFilter {
  const page = Number(params.get("page") ?? "1");
  const explicit = ["exchange", "exclude", "category", "kind", "token", "from", "to", "listed", "listedExchange", "listedMarket", "all"].some(
    (key) => params.has(key),
  );
  if (!explicit) {
    return { ...defaultAnnouncementFilter(), page: Number.isFinite(page) && page > 0 ? Math.floor(page) : 1 };
  }
  const categoryRaw = params.get("category");
  const category = categoryRaw && CATEGORIES.has(categoryRaw as AnnouncementCategory) ? (categoryRaw as AnnouncementCategory) : null;
  const kindRaw = params.get("kind");
  const kindNormalized = kindRaw === "maintenance" ? "deposit_withdrawal" : kindRaw;
  const kind = kindNormalized && KINDS.has(kindNormalized as AnnouncementKind) ? (kindNormalized as AnnouncementKind) : null;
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
    kind,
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
  if (isDefaultAnnouncementFilter(filter) && filter.page === 1) return "listed=Nobitex";
  const params = new URLSearchParams();
  if (filter.all && filter.exchanges.length === 0 && filter.excludeExchanges.length === 0 && !filter.category && !filter.kind && !filter.token && !filter.from && !filter.to && !filter.listedExchange) {
    params.set("all", "1");
  } else {
    if (filter.exchanges.length) params.set("exchange", filter.exchanges.join(","));
    if (filter.excludeExchanges.length) params.set("exclude", filter.excludeExchanges.join(","));
    if (filter.category) params.set("category", filter.category);
    if (filter.kind) params.set("kind", filter.kind);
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
