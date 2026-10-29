import { CollectError, HTTP_TIMEOUT_MS, arr, getJson, obj, text } from "../collector/http";
import { bybitArticleUrl, fetchBinanceExcerpt, fetchBybitExcerpt, fetchOurbitExcerpt } from "./bodies";
import { classifyAnnouncement, outOfScopeTitle } from "./classify";
import { excerptIsTitleOnly } from "./excerpts";
import { fetchLbankExcerpt, plainLbankBody } from "./lbank";
import { excerptOf, isoTime, metaContent, msTime, plainText } from "./text";
import type { AnnouncementSource, PageBatch, RawNotice } from "./types";

const PAGE = 20;

function notice(input: {
  exchange: string;
  sourceUrl: string;
  title: string;
  publishedAt: Date | null;
  excerpt?: string;
  sourceCategory?: string | null;
}): RawNotice | null {
  const sourceUrl = input.sourceUrl.trim();
  const title = plainText(input.title);
  if (!sourceUrl || !title) return null;
  return {
    exchange: input.exchange,
    sourceUrl,
    title,
    publishedAt: input.publishedAt,
    excerpt: excerptOf(input.excerpt || title),
    sourceCategory: input.sourceCategory?.trim() || null,
  };
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Public JSON, with a browser user agent when the tracker agent is rejected. */
async function announcementJson(url: string, params?: Record<string, string | number>): Promise<unknown> {
  try {
    return await getJson(url, params);
  } catch (error) {
    if (!(error instanceof CollectError) || !error.message.includes("HTTP 403")) throw error;
    const target = new URL(url);
    if (params) {
      for (const [key, value] of Object.entries(params)) target.searchParams.set(key, String(value));
    }
    const response = await fetch(target, {
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const body = await response.text();
    const snippet = body.replace(/\s+/g, " ").slice(0, 180);
    if (!response.ok) throw new CollectError(`HTTP ${response.status} from ${target}: ${snippet}`);
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new CollectError(`Invalid JSON from ${target}: ${snippet}`);
    }
  }
}

async function getText(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; token-listing-tracker/1.0)",
        Accept: "text/html,application/xml,application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new CollectError(`${message} (${url})`);
  }
  if (!response.ok) throw new CollectError(`HTTP ${response.status} from ${url}`);
  return response.text();
}

async function attachBody(made: RawNotice | null, load: (() => Promise<string | null>) | null): Promise<RawNotice | null> {
  if (!made || !load || outOfScopeTitle(made.title)) return made;
  const thin = excerptIsTitleOnly(made.title, made.excerpt);
  if (!thin && /UTC/i.test(made.excerpt)) return made;
  try {
    const excerpt = await load();
    if (excerpt) made.excerpt = excerpt;
  } catch {
    // The list blurb stays when the article body cannot be read.
  }
  return made;
}

async function binanceCatalog(catalogId: number, page: number): Promise<PageBatch> {
  const payload = await announcementJson(
    "https://www.binance.com/bapi/composite/v1/public/cms/article/list/query",
    { type: 1, catalogId, pageNo: page, pageSize: PAGE },
  );
  const catalog = obj(arr(obj(obj(payload).data).catalogs)[0]);
  const articles = arr(catalog.articles);
  const notices = [];
  for (const item of articles) {
    const row = obj(item);
    const code = text(row.code);
    const made = await attachBody(
      notice({
        exchange: "Binance",
        sourceUrl: code ? `https://www.binance.com/en/support/announcement/${code}` : "",
        title: text(row.title),
        publishedAt: msTime(row.releaseDate),
        sourceCategory: text(catalog.catalogName),
      }),
      code ? () => fetchBinanceExcerpt(code) : null,
    );
    if (made) notices.push(made);
  }
  const total = Number(catalog.total ?? 0);
  return { notices, hasMore: Number.isFinite(total) && page * PAGE < total };
}

/** Regional hosts publish different ids for the same "Trading updates" feed. */
export function pickOkxTradingType(types: { annType: string; annTypeDesc: string }[]): string | null {
  const described = types.find((type) => type.annTypeDesc.trim().toLowerCase() === "trading updates");
  if (described?.annType) return described.annType;
  const named = types.find((type) => /trading-updates/i.test(type.annType));
  return named?.annType ?? null;
}

let okxTradingType: Promise<string> | null = null;

function okxTradingAnnType(): Promise<string> {
  if (!okxTradingType) {
    okxTradingType = announcementJson("https://www.okx.com/api/v5/support/announcement-types")
      .then((payload) => {
        const types = arr(obj(payload).data).map((item) => {
          const row = obj(item);
          return { annType: text(row.annType), annTypeDesc: text(row.annTypeDesc) };
        });
        const chosen = pickOkxTradingType(types);
        if (!chosen) throw new CollectError("OKX published no trading-updates announcement type");
        return chosen;
      })
      .catch((error: unknown) => {
        okxTradingType = null;
        throw error;
      });
  }
  return okxTradingType;
}

async function okxType(annType: string, page: number): Promise<PageBatch> {
  const payload = await announcementJson("https://www.okx.com/api/v5/support/announcements", { annType, page });
  const record = obj(arr(obj(payload).data)[0]);
  const notices = arr(record.details).flatMap((item) => {
    const row = obj(item);
    const made = notice({
      exchange: "OKX",
      sourceUrl: text(row.url),
      title: text(row.title),
      publishedAt: msTime(row.pTime || row.businessPTime),
    });
    return made ? [made] : [];
  });
  const totalPage = Number(record.totalPage ?? 1);
  return { notices, hasMore: page < totalPage };
}

const BYBIT_HOSTS = ["https://api.bybit.com", "https://api.bytick.com"];

async function bybitType(type: string, page: number): Promise<PageBatch> {
  let last = "Bybit announcements failed";
  for (const host of BYBIT_HOSTS) {
    try {
      const payload = await announcementJson(`${host}/v5/announcements/index`, {
        locale: "en-US",
        type,
        page,
        limit: PAGE,
      });
      const result = obj(obj(payload).result);
      const notices = [];
      for (const item of arr(result.list)) {
        const row = obj(item);
        const sourceUrl = text(row.url);
        const articleUrl = bybitArticleUrl(sourceUrl);
        const made = await attachBody(
          notice({
            exchange: "Bybit",
            sourceUrl,
            title: text(row.title),
            publishedAt: msTime(row.publishTime || row.dateTimestamp),
            excerpt: text(row.description),
          }),
          articleUrl ? () => fetchBybitExcerpt(articleUrl) : null,
        );
        if (made) notices.push(made);
      }
      const total = Number(result.total ?? 0);
      return { notices, hasMore: page * PAGE < total };
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
  }
  throw new CollectError(`geo-blocked or forbidden. ${last}`);
}

async function coinexSection(sectionId: string, page: number): Promise<PageBatch> {
  await pause(300);
  const payload = await announcementJson(
    `https://coinex-announcement.zendesk.com/api/v2/help_center/en-us/sections/${sectionId}/articles.json`,
    { per_page: PAGE, page, sort_by: "created_at", sort_order: "desc" },
  );
  const notices = arr(obj(payload).articles).flatMap((item) => {
    const row = obj(item);
    const id = text(row.id);
    const made = notice({
      exchange: "CoinEx",
      sourceUrl: id ? `https://www.coinex.com/announcements/detail/${id}` : "",
      title: text(row.title),
      publishedAt: isoTime(row.created_at),
      excerpt: text(row.body),
    });
    return made ? [made] : [];
  });
  return { notices, hasMore: Boolean(text(obj(payload).next_page)) };
}

async function lbankPage(page: number): Promise<PageBatch> {
  const payload = await announcementJson("https://ccapi.lbank.com/huamao-media-center/notice-classify/page", {
    pageNo: page,
    pageSize: PAGE,
  });
  const list = arr(obj(obj(payload).data).resultList);
  const notices = [];
  for (const item of list) {
    const row = obj(item);
    const title = text(row.articleTitle);
    const code = text(row.noticeCode);
    let excerpt = plainLbankBody(text(row.summary));
    // The list summary is a stale snippet shared across notices. The body file is the real text.
    if (code && classifyAnnouncement(plainLbankBody(title)).category !== "other") {
      try {
        excerpt = (await fetchLbankExcerpt(code)) || excerpt;
      } catch {
        // The list summary stays when the body file cannot be read.
      }
    }
    const made = notice({
      exchange: "LBank",
      sourceUrl: text(row.articleUrl),
      title,
      publishedAt: msTime(row.contentShowTime),
      excerpt,
    });
    if (made) notices.push(made);
  }
  return { notices, hasMore: list.length >= PAGE };
}

async function ourbitSection(sectionId: string, page: number): Promise<PageBatch> {
  const payload = await announcementJson(
    `https://www.ourbit.com/help/announce/api/en-US/section/${sectionId}/articles`,
    { page, perPage: PAGE },
  );
  const data = obj(obj(payload).data);
  const results = arr(data.results);
  const notices = [];
  for (const item of results) {
    const row = obj(item);
    const id = text(row.id);
    const made = await attachBody(
      notice({
        exchange: "Ourbit",
        sourceUrl: id ? `https://www.ourbit.com/support/articles/${id}` : "",
        title: text(row.title),
        publishedAt: isoTime(row.createdAt) ?? msTime(row.createdAt),
      }),
      id ? () => fetchOurbitExcerpt(id) : null,
    );
    if (made) notices.push(made);
  }
  const pageCount = Number(data.pageCount ?? 0);
  return { notices, hasMore: page < pageCount };
}

async function bitunixSection(sectionId: string, page: number): Promise<PageBatch> {
  await pause(300);
  const payload = await announcementJson(
    `https://support.bitunix.com/api/v2/help_center/en-us/sections/${sectionId}/articles.json`,
    { per_page: PAGE, page, sort_by: "created_at", sort_order: "desc" },
  );
  const notices = arr(obj(payload).articles).flatMap((item) => {
    const row = obj(item);
    const made = notice({
      exchange: "Bitunix",
      sourceUrl: text(row.html_url),
      title: text(row.title),
      publishedAt: isoTime(row.created_at),
      excerpt: text(row.body),
    });
    return made ? [made] : [];
  });
  return { notices, hasMore: Boolean(text(obj(payload).next_page)) };
}

async function nobitexType(type: string, page: number): Promise<PageBatch> {
  const payload = await announcementJson("https://content.nobitex.ir/api/announcements", {
    "filters[type][$eq]": type,
    sort: "publishedAt:DESC",
    "pagination[page]": page,
    "pagination[pageSize]": PAGE,
  });
  const rows = arr(obj(payload).data);
  const notices = rows.flatMap((item) => {
    const row = obj(item);
    const id = text(row.documentId);
    const made = notice({
      exchange: "Nobitex",
      sourceUrl: id ? `https://nobitex.ir/announcement/${type}/${id}/` : "",
      title: text(row.title),
      publishedAt: isoTime(row.publishedAt || row.createdAt),
      excerpt: text(row.summary) || text(row.title),
    });
    return made ? [made] : [];
  });
  const meta = obj(obj(payload).meta);
  const pageCount = Number(obj(meta.pagination).pageCount ?? 0);
  return { notices, hasMore: pageCount ? page < pageCount : rows.length >= PAGE };
}

async function wordpressPosts(url: string, exchange: string): Promise<RawNotice[]> {
  const payload = await announcementJson(url);
  return arr(payload).flatMap((item) => {
    const row = obj(item);
    const title = obj(row.title);
    const content = obj(row.content);
    const made = notice({
      exchange,
      sourceUrl: text(row.link),
      title: text(title.rendered),
      publishedAt: isoTime(row.date_gmt) ?? isoTime(row.date),
      excerpt: text(content.rendered),
    });
    return made ? [made] : [];
  });
}

async function wallexNotices(cutoff: Date): Promise<RawNotice[]> {
  const queries = [
    "https://wallex.ir/blog/wp-json/wp/v2/posts?categories=359&per_page=20&orderby=date&order=desc",
    "https://wallex.ir/blog/wp-json/wp/v2/posts?search=%D8%AD%D8%B0%D9%81&per_page=10&orderby=date&order=desc",
    "https://wallex.ir/blog/wp-json/wp/v2/posts?search=%D8%AA%D9%88%D9%82%D9%81%20%D9%85%D8%B9%D8%A7%D9%85%D9%84%D8%A7%D8%AA&per_page=10",
    "https://wallex.ir/blog/wp-json/wp/v2/posts?search=%D8%AA%D8%BA%DB%8C%DB%8C%D8%B1%20%D9%86%D8%A7%D9%85&per_page=10",
  ];
  const merged: RawNotice[] = [];
  for (const url of queries) {
    const rows = await wordpressPosts(url, "Wallex");
    merged.push(...rows.filter((row) => !row.publishedAt || row.publishedAt >= cutoff));
  }
  return merged;
}

async function tabdealSearch(cutoff: Date): Promise<RawNotice[]> {
  const terms = ["حذف رمزارز", "توقف معاملات", "دیلیست", "تغییر نام", "اهرم"];
  const merged: RawNotice[] = [];
  for (const term of terms) {
    const rows = await wordpressPosts(
      `https://tabdeal.org/academy/wp-json/wp/v2/posts?search=${encodeURIComponent(term)}&per_page=10&orderby=date&order=desc`,
      "Tabdeal",
    );
    merged.push(...rows.filter((row) => !row.publishedAt || row.publishedAt >= cutoff));
  }
  return merged;
}

function bitpinSlug(url: string): boolean {
  return /\/announcement\d/i.test(url);
}

async function bitpinNotices(known: Set<string>, cutoff: Date, deadline: number): Promise<RawNotice[]> {
  const found = new Map<string, Date | null>();
  const sitemap = await getText("https://bitpin.ir/academy/post-sitemap1.xml");
  for (const match of sitemap.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)) {
    const url = match[1] ?? "";
    const publishedAt = isoTime(match[2]);
    if (!bitpinSlug(url)) continue;
    if (publishedAt && publishedAt < cutoff) continue;
    found.set(url, publishedAt);
  }
  if (Date.now() < deadline) {
    const home = await getText("https://bitpin.ir/academy/");
    for (const match of home.matchAll(/https?:\/\/bitpin\.ir\/academy\/announcement\d[^"'<\s]*/gi)) {
      const url = match[0];
      if (!found.has(url)) found.set(url, null);
    }
  }
  const pending = [...found.entries()].filter(([url]) => !known.has(url)).slice(0, 8);
  const notices: RawNotice[] = [];
  for (const [url, publishedAt] of pending) {
    if (Date.now() >= deadline) break;
    const html = await getText(url);
    const title = metaContent(html, "og:title") || plainText(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "");
    const when = isoTime(metaContent(html, "article:published_time")) ?? publishedAt;
    const made = notice({
      exchange: "Bitpin",
      sourceUrl: url,
      title,
      publishedAt: when,
      excerpt: metaContent(html, "og:description") || plainText(html).slice(0, 1500),
    });
    if (made && (!made.publishedAt || made.publishedAt >= cutoff)) notices.push(made);
  }
  return notices;
}

function paged(
  name: string,
  exchange: string,
  broad: boolean,
  maxPages: number,
  sourceCategory: string,
  fetchPage: (page: number) => Promise<PageBatch>,
): AnnouncementSource {
  return { name, exchange, broad, maxPages, sourceCategory, fetchPage };
}

export const ANNOUNCEMENT_SOURCES: AnnouncementSource[] = [
  paged("Binance delisting", "Binance", false, 8, "Delisting", (page) => binanceCatalog(161, page)),
  paged("Binance maintenance", "Binance", true, 4, "Maintenance Updates", (page) => binanceCatalog(157, page)),
  paged("Binance news", "Binance", true, 4, "Latest Binance News", (page) => binanceCatalog(49, page)),
  paged("OKX delistings", "OKX", false, 6, "Delistings", (page) => okxType("announcements-delistings", page)),
  paged("OKX trading updates", "OKX", true, 3, "Trading updates", async (page) => okxType(await okxTradingAnnType(), page)),
  paged("Bybit delistings", "Bybit", false, 4, "delistings", (page) => bybitType("delistings", page)),
  paged("Bybit maintenance", "Bybit", true, 3, "maintenance_updates", (page) => bybitType("maintenance_updates", page)),
  paged("Bybit news", "Bybit", true, 2, "latest_bybit_news", (page) => bybitType("latest_bybit_news", page)),
  paged("CoinEx delisting", "CoinEx", false, 6, "Delisting", (page) => coinexSection("14108182730900", page)),
  paged("CoinEx maintenance", "CoinEx", true, 3, "Project Maintenance", (page) => coinexSection("14108132956692", page)),
  paged("CoinEx market updates", "CoinEx", true, 3, "Market Updates", (page) => coinexSection("360003738652", page)),
  paged("LBank notices", "LBank", true, 6, "", lbankPage),
  paged("Ourbit delisting", "Ourbit", false, 6, "Crypto Delisting", (page) => ourbitSection("15425930840736", page)),
  paged("Ourbit spot", "Ourbit", true, 2, "Spot", (page) => ourbitSection("15425930840733", page)),
  paged("Ourbit futures", "Ourbit", true, 2, "Futures", (page) => ourbitSection("15425930840734", page)),
  paged("Ourbit wallet", "Ourbit", true, 2, "Deposit & Withdrawal", (page) => ourbitSection("15425930840738", page)),
  paged("Ourbit maintenance", "Ourbit", true, 2, "Maintenance", (page) => ourbitSection("15425930840740", page)),
  paged("Bitunix delisting", "Bitunix", false, 6, "Delisting", (page) => bitunixSection("47601070306585", page)),
  paged("Bitunix maintenance", "Bitunix", true, 3, "Maintenance", (page) => bitunixSection("13762058994073", page)),
  paged("Bitunix derivatives", "Bitunix", true, 2, "Derivatives", (page) => bitunixSection("17983093824153", page)),
  paged("Nobitex delisted", "Nobitex", false, 6, "delisted-coins", (page) => nobitexType("delisted-coins", page)),
  paged("Nobitex updates", "Nobitex", true, 4, "updates", (page) => nobitexType("updates", page)),
  {
    name: "Wallex blog",
    exchange: "Wallex",
    broad: true,
    sourceCategory: "اطلاعیه",
    maxPages: 1,
    fetchOnce: (_known, cutoff) => wallexNotices(cutoff),
  },
  {
    name: "Bitpin academy",
    exchange: "Bitpin",
    broad: true,
    sourceCategory: "",
    maxPages: 1,
    fetchOnce: (known, cutoff, deadline) => bitpinNotices(known, cutoff, deadline),
  },
  {
    name: "Tabdeal academy",
    exchange: "Tabdeal",
    broad: true,
    sourceCategory: "",
    maxPages: 1,
    fetchOnce: (_known, cutoff) => tabdealSearch(cutoff),
  },
];
