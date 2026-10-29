import assert from "node:assert/strict";
import test from "node:test";

import { presentedAnnouncementCategory, storedAnnouncementCategory } from "./category";
import { classificationFromSource, classifyAnnouncement } from "./classify";
import {
  announcementDetailLabel,
  announcementKindClause,
  announcementKindLabel,
  parseAnnouncementQuery,
  serializeAnnouncementQuery,
} from "./filter";
import { planAnnouncementTag } from "./retag";
import { pickOkxTradingType } from "./sources";
import { extractTokens, isVisibleConfidence } from "./tokens";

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
  assert.match(announcementKindClause("deposit_withdrawal"), /wallet_maintenance/);
  assert.match(announcementKindClause("deposit_withdrawal"), /network_upgrade/);
  assert.match(announcementKindClause("market_change"), /market_condition/);
  assert.equal(announcementKindClause("other").includes("market_condition"), false);
  const maintenanceAlias = parseAnnouncementQuery(new URLSearchParams("kind=maintenance&all=1"));
  assert.equal(maintenanceAlias.kind, "deposit_withdrawal");
  assert.equal(serializeAnnouncementQuery(maintenanceAlias), "kind=deposit_withdrawal");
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

const BOOK = new Set([
  "ETH", "WALLET", "NETWORK", "MAINTENANCE", "UPGRADE", "FIL", "VELODROME", "AERO", "MU", "TIA", "STORJ", "BTC", "FOR",
  "PTB", "PEPE", "USDT", "IOTX", "RONIN", "STG", "ZRO",
]);

test("wallet maintenance names the network asset and not the English words", () => {
  const title = "Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28";
  const planned = planAnnouncementTag(title, "", BOOK, "Maintenance Updates");
  assert.equal(planned.category, "market_condition");
  assert.equal(planned.subcategory, "wallet_maintenance");
  assert.deepEqual(
    planned.tokens.map((hit) => hit.canonical),
    ["ETH"],
  );
  assert.equal(planned.tokens[0]?.matchConfidence, "high");
  assert.equal(announcementKindLabel("market_condition", planned.subcategory), "Deposit & withdrawal");
  assert.equal(announcementDetailLabel("market_condition", planned.subcategory), null);
  assert.equal(classificationFromSource("Maintenance Updates"), null);
});

test("network upgrades, token merges, and dividends keep their own kinds", () => {
  const fork = planAnnouncementTag(
    "Binance Will Support the Filecoin (FIL) Network Upgrade & Hard Fork - 2026-10-19",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(fork.subcategory, "network_upgrade");
  assert.deepEqual(fork.tokens.map((hit) => hit.canonical), ["FIL"]);
  assert.equal(announcementKindLabel(fork.category, fork.subcategory), "Deposit & withdrawal");

  const merge = planAnnouncementTag(
    "Binance Will Support the Velodrome Finance (VELODROME) Token Merge to Aerodrome (AERO) and the AERO Contract Swap",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(merge.category, "rebrand");
  assert.equal(merge.subcategory, "token_swap");
  assert.deepEqual(merge.tokens.map((hit) => hit.canonical).sort(), ["AERO", "VELODROME"]);
  assert.equal(merge.tokens.every((hit) => hit.matchConfidence === "high"), true);

  const dividend = planAnnouncementTag(
    "Binance Will Support Micron Technology (MU) Cash Dividend Distribution via bStocks",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(dividend.category, "other");
  assert.deepEqual(dividend.tokens.map((hit) => hit.canonical), ["MU"]);

  const stock = planAnnouncementTag(
    "Binance Will Support Scheduled Upgrade for Stock Trading Services - 2026-10-10",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(stock.category, "other");
  assert.equal(stock.tokens.length, 0);

  const iotx = planAnnouncementTag("Binance Will Support the IoTeX (IOTX) Network Upgrade & Hard Fork - 2026-10-19", "", BOOK);
  assert.deepEqual(iotx.tokens.map((hit) => hit.canonical), ["IOTX"]);
  const ronin = planAnnouncementTag("Binance Will Support the Ronin (RONIN) Network Upgrade & Hard Fork - 2026-10-07", "", BOOK);
  assert.deepEqual(ronin.tokens.map((hit) => hit.canonical), ["RONIN"]);
});

test("a deposit notice keeps an explicit ticker and a source catalog can fill a blank title", () => {
  const suspended = planAnnouncementTag("LBank has suspended Deposit and Withdrawal of TIA", "", BOOK);
  assert.equal(suspended.subcategory, "deposit_withdrawal");
  assert.equal(suspended.tokens.find((hit) => hit.canonical === "TIA")?.matchConfidence, "high");
  assert.equal(suspended.tokens.some((hit) => hit.canonical === "DEPOSIT"), false);

  const named = classifyAnnouncement("Service notice", "", "Deposit & Withdrawal");
  assert.equal(named.subcategory, "deposit_withdrawal");
  const catalog = classifyAnnouncement("Notice of the pair adjustment", "", "Delistings");
  assert.equal(catalog.category, "delisting");
  assert.equal(classifyAnnouncement("What is a hard fork", "", "Delistings").category, "other");
  assert.equal(classificationFromSource("Trading updates"), null);
  assert.equal(classificationFromSource("delistings")?.category, "delisting");
  assert.equal(classificationFromSource("New Cryptocurrency Listing")?.category, "listing");
});

test("a title-case name is low confidence and stays off the visible chips", () => {
  const storj = extractTokens("حذف (دی‌لیست شدن) Storj", "", new Set(["STORJ"]));
  assert.equal(storj[0]?.canonical, "STORJ");
  assert.equal(storj[0]?.matchConfidence, "low");
  assert.equal(isVisibleConfidence("low"), false);
  assert.equal(isVisibleConfidence("high"), true);
  const dollar = extractTokens("Listing $WALLET today", "", new Set(["WALLET"]));
  assert.equal(dollar[0]?.matchConfidence, "high");
});
