import assert from "node:assert/strict";
import test from "node:test";

import { presentedAnnouncementCategory, storedAnnouncementCategory } from "./category";
import { classifyAnnouncement } from "./classify";
import { announcementKindClause, parseAnnouncementQuery, serializeAnnouncementQuery } from "./filter";
import { pickOkxTradingType } from "./sources";
import { extractTokens } from "./tokens";

test("stored market_change is market_condition", () => {
  assert.equal(storedAnnouncementCategory("market_change"), "market_condition");
  assert.equal(storedAnnouncementCategory("delisting"), "delisting");
  assert.equal(presentedAnnouncementCategory("market_condition"), "market_change");
  assert.equal(presentedAnnouncementCategory("listing"), "listing");
});

test("english and persian delistings stay out of the futures market type", () => {
  assert.equal(classifyAnnouncement("Binance Futures Will Delist PTBUSDT Perpetual Contracts").category, "delisting");
  assert.equal(classifyAnnouncement("Binance Futures Will Delist PTBUSDT Perpetual Contracts").subcategory, "futures_delisting");
  assert.equal(classifyAnnouncement("حذف (دی‌لیست شدن) Storj").category, "delisting");
  assert.equal(classifyAnnouncement("Notice of Removal of Spot Trading Pairs - 2026-10-23").category, "delisting");
});

test("rebrands, halts, and leverage are not delistings", () => {
  assert.equal(classifyAnnouncement("CoinEx Will Support BB Smart Contract Swap").category, "rebrand");
  assert.equal(classifyAnnouncement("تغییر نام توکن OM").subcategory, "rename");
  assert.equal(classifyAnnouncement("LBank has suspended Deposit and Withdrawal of TIA").subcategory, "deposit_withdrawal");
  assert.equal(classifyAnnouncement("توقف واریز و برداشت تتر").subcategory, "deposit_withdrawal");
  assert.equal(classifyAnnouncement("Adjustment to Risk Limits of ESPUSDT Perpetual Futures").subcategory, "leverage");
  assert.equal(classifyAnnouncement("افزایش اهرم بیت‌کوین").category, "market_change");
});

test("an explainer or a new listing is not an announcement", () => {
  assert.equal(classifyAnnouncement("تفاوت Diversification و Hedging چیست؟").category, "other");
  assert.equal(classifyAnnouncement("What is leverage in futures trading").category, "other");
  assert.equal(classifyAnnouncement("چک‌لیست هشت مرحله‌ای حذف یک ارز از سبد").category, "other");
  assert.equal(
    classifyAnnouncement("LBank Futures Will Launch PAPER USDT-Margined Perpetual Contract", "up to 50x leverage").category,
    "other",
  );
  assert.equal(classifyAnnouncement("Binance Alpha Will Remove SUP and CUDIS (2026-10-21)").category, "delisting");
});

test("tickers match the known book and persian names do too", () => {
  const known = new Set(["PTB", "MITO", "STORJ", "BTC", "PEPE", "FOR"]);
  const delist = extractTokens("Binance Futures Will Delist PTBUSDT and MITOUSDT", "", known);
  assert.deepEqual(delist.map((hit) => hit.canonical).sort(), ["MITO", "PTB"]);
  assert.equal(delist[0]?.market, "futures");
  assert.equal(delist.every((hit) => hit.matchConfidence === "high"), true);
  const persian = extractTokens("افزایش اهرم بیت‌کوین", "", known);
  assert.equal(persian[0]?.canonical, "BTC");
  assert.equal(persian[0]?.matchConfidence, "medium");
  const stopped = extractTokens("FOR the new listing", "", known);
  assert.equal(stopped.length, 0);
  const pair = extractTokens("Delist FORUSDT", "", known);
  assert.equal(pair[0]?.canonical, "FOR");
  const multiplier = extractTokens("Delist 1000PEPEUSDT", "", known);
  assert.equal(multiplier[0]?.canonical, "PEPE");
  const prose = extractTokens(
    "Bitunix to Delist PTBUSDT, MITOUSDT Perpetual Futures Trading Pair",
    "Users should be on the based index.",
    new Set(["PTB", "MITO", "PAIR", "ON", "BE", "BASED"]),
  );
  assert.deepEqual(prose.map((hit) => hit.canonical).sort(), ["MITO", "PTB"]);
});

test("the default filter is every source, limited to tokens on a Nobitex market", () => {
  const parsed = parseAnnouncementQuery(new URLSearchParams("exclude=Nobitex&listed=Nobitex"));
  assert.deepEqual(parsed.excludeExchanges, ["Nobitex"]);
  assert.equal(parsed.listedExchange, "Nobitex");
  assert.equal(serializeAnnouncementQuery(parsed), "exclude=Nobitex&listed=Nobitex");
  const empty = parseAnnouncementQuery(new URLSearchParams(""));
  assert.equal(empty.listedExchange, "Nobitex");
  assert.equal(empty.excludeExchanges.length, 0);
  assert.equal(serializeAnnouncementQuery(empty), "listed=Nobitex");
  const lower = parseAnnouncementQuery(new URLSearchParams("listed=nobitex"));
  assert.equal(lower.listedExchange, "Nobitex");
  assert.equal(lower.listedMarket, null);
  assert.equal(serializeAnnouncementQuery(lower), "listed=Nobitex");
  const kind = parseAnnouncementQuery(new URLSearchParams("kind=futures&listed=nobitex"));
  assert.equal(kind.kind, "futures");
  assert.match(announcementKindClause("futures"), /futures_delisting/);
  assert.match(announcementKindClause("maintenance"), /deposit_withdrawal/);
  const cleared = parseAnnouncementQuery(new URLSearchParams("all=1"));
  assert.equal(cleared.all, true);
  assert.equal(cleared.listedExchange, null);
  assert.equal(serializeAnnouncementQuery(cleared), "all=1");
  const listed = parseAnnouncementQuery(new URLSearchParams("listed=Wallex:margin"));
  assert.equal(listed.listedExchange, "Wallex");
  assert.equal(listed.listedMarket, "margin");
  const alias = parseAnnouncementQuery(new URLSearchParams("listedExchange=Nobitex"));
  assert.equal(alias.listedExchange, "Nobitex");
  assert.equal(alias.listedMarket, null);
  assert.equal(alias.excludeExchanges.length, 0);
  const aliasMarket = parseAnnouncementQuery(new URLSearchParams("listedExchange=Wallex&listedMarket=spot"));
  assert.equal(aliasMarket.listedExchange, "Wallex");
  assert.equal(aliasMarket.listedMarket, "spot");
  const listedWins = parseAnnouncementQuery(new URLSearchParams("listed=Wallex&listedExchange=Nobitex"));
  assert.equal(listedWins.listedExchange, "Wallex");
});

test("OKX trading updates follow the type list for that host", () => {
  assert.equal(
    pickOkxTradingType([
      { annType: "announcements-delistings", annTypeDesc: "Delistings" },
      { annType: "trading-updates-us-aus", annTypeDesc: "Trading updates" },
    ]),
    "trading-updates-us-aus",
  );
  assert.equal(
    pickOkxTradingType([
      { annType: "announcements-delistings", annTypeDesc: "Delistings" },
      { annType: "announcements-trading-updates", annTypeDesc: "Trading updates" },
    ]),
    "announcements-trading-updates",
  );
  assert.equal(pickOkxTradingType([{ annType: "announcements-api", annTypeDesc: "API" }]), null);
});
