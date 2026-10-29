import assert from "node:assert/strict";
import test from "node:test";

import { listedPairs } from "../announcements/text";
import { categoryHashtag, escapeHtml, formatTelegramMessage, shortTitle, statedUtcTime } from "./format";
import { claimDecision, shouldPostAnnouncement } from "./select";

const spot = { confidence: "high", nobitexMarkets: ["spot"] };

test("only english non-nobitex posts with a high-confidence nobitex link are sent", () => {
  assert.equal(shouldPostAnnouncement({ exchange: "Binance", language: "en", links: [spot] }), true);
  assert.equal(shouldPostAnnouncement({ exchange: "Nobitex", language: "en", links: [spot] }), false);
  assert.equal(shouldPostAnnouncement({ exchange: "Binance", language: "fa", links: [spot] }), false);
  assert.equal(
    shouldPostAnnouncement({
      exchange: "Binance",
      language: "en",
      links: [{ confidence: "low", nobitexMarkets: ["spot", "margin"] }],
    }),
    false,
  );
  assert.equal(
    shouldPostAnnouncement({
      exchange: "Binance",
      language: "en",
      links: [{ confidence: "medium", nobitexMarkets: ["convert"] }],
    }),
    false,
  );
  assert.equal(
    shouldPostAnnouncement({
      exchange: "Binance",
      language: "en",
      links: [{ confidence: "high", nobitexMarkets: ["futures"] }],
    }),
    false,
  );
  assert.equal(shouldPostAnnouncement({ exchange: "OKX", language: "en", links: [] }), false);
});

test("a pending or sent announcement is not claimed again", () => {
  assert.equal(claimDecision(null), "send");
  assert.equal(claimDecision({ status: "pending" }), "skip");
  assert.equal(claimDecision({ status: "sent" }), "skip");
  assert.equal(claimDecision({ status: "error" }), "send");
});

test("hashtags follow the stored kind", () => {
  assert.equal(categoryHashtag("listing", null), "#listing");
  assert.equal(categoryHashtag("delisting", "spot_delisting"), "#delisting");
  assert.equal(categoryHashtag("delisting", "futures_delisting"), "#delisting");
  assert.equal(categoryHashtag("market_condition", "wallet_maintenance"), "#wallet");
  assert.equal(categoryHashtag("market_condition", "deposit_withdrawal"), "#wallet");
  assert.equal(categoryHashtag("market_condition", "network_upgrade"), "#network_upgrade");
  assert.equal(categoryHashtag("market_condition", "hard_fork"), "#network_upgrade");
  assert.equal(categoryHashtag("rebrand", "token_swap"), "#rebrand");
  assert.equal(categoryHashtag("rebrand", "rename"), "#rebrand");
  assert.equal(categoryHashtag("market_condition", "leverage"), "#leverage");
  assert.equal(categoryHashtag("market_condition", "trading_halt"), "#market_change");
  assert.equal(categoryHashtag("other", null), "#other");
});

test("short titles keep original casing and a trailing date until an event time is known", () => {
  assert.equal(
    shortTitle("Announcement Regarding Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28", "Binance"),
    "Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28",
  );
  assert.equal(
    shortTitle("Announcement Regarding Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28", "Binance", { dropDate: true }),
    "Wallet Maintenance for Ethereum Network (ETH)",
  );
  assert.equal(
    shortTitle("Bybit Will Support the Aerodrome (AERO) token migration", "Bybit"),
    "Will Support the Aerodrome (AERO) token migration",
  );
  assert.equal(
    shortTitle("Bybit to End Token Deposits and Withdrawals via Select Networks (Nov 6, 2026)", "Bybit"),
    "To End Token Deposits and Withdrawals via Select Networks (Nov 6, 2026)",
  );
  assert.equal(
    shortTitle("Bybit Supports the Aerodrome (AERO) token migration", "Bybit"),
    "Supports the Aerodrome (AERO) token migration",
  );
  const ourbit = shortTitle(
    "Ourbit Will Temporarily Adjust Maximum Leverage Multipliers for SKHY & SKHYNIX Futures Pair (October 27)",
    "Ourbit",
  );
  assert.equal(ourbit.length <= 80, true);
  assert.equal(ourbit.endsWith("(October 27)"), true);
  assert.match(ourbit, /^Will Temporarily Adjust/);
  assert.doesNotMatch(ourbit, /…\S/);
  assert.equal(
    shortTitle(
      "Ourbit Will Temporarily Adjust Maximum Leverage Multipliers for SKHY & SKHYNIX Futures Pair (October 27)",
      "Ourbit",
      { dropDate: true },
    ).endsWith("(October 27)"),
    false,
  );
  assert.equal(shortTitle("Notice of Removal of Spot Trading Pairs - 2026-10-30", "Binance"), "Removal of Spot Trading Pairs - 2026-10-30");
  assert.equal(shortTitle("LBank has suspended Deposit and Withdrawal of TIA", "LBank"), "Has suspended Deposit and Withdrawal of TIA");
  const dated = `Bybit Will Support ${"the token ".repeat(12)}(AERO) - 2026-10-28`;
  const kept = shortTitle(dated, "Bybit");
  assert.equal(kept.length <= 80, true);
  assert.equal(kept.includes("…"), true);
  assert.equal(kept.endsWith("- 2026-10-28"), true);
  assert.match(kept.slice(0, kept.indexOf("…")), /(?:token|the)$/);
  assert.doesNotMatch(kept, /tok…|toke…/);
  const dangling = shortTitle(`${"Ab ".repeat(23)}& Longword continues past the cap`, "Binance");
  assert.equal(dangling.includes("…"), true);
  assert.doesNotMatch(dangling, /[&,]\s*…/);
  assert.equal(listedPairs("ETH/USDS, AVNT/U, 币安人生/U").includes("币安人生/U"), true);
  const dropped = shortTitle(dated, "Bybit", { dropDate: true });
  assert.equal(dropped.includes("2026-10-28"), false);
  assert.equal(dropped.endsWith("(AERO)"), true);
});

test("a UTC clock time in the body beats the published time", () => {
  const published = new Date("2026-10-27T08:30:00Z");
  const stated = statedUtcTime(
    "Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28",
    "LBank will suspend services at 05:30 (UTC) on October 28, 2026.",
  );
  assert.equal(stated?.toISOString(), "2026-10-28T05:30:00.000Z");
  assert.equal(statedUtcTime("", "Wallet maintenance at 2026-10-24 02:00 (UTC).").toISOString(), "2026-10-24T02:00:00.000Z");
  assert.equal(
    statedUtcTime(
      "Binance wallet maintenance",
      "maintenance for Ethereum Network (ETH) at 2026-10-28 06:00 (UTC). suspended starting from 2026-10-28 05:55 (UTC).",
    )?.toISOString(),
    "2026-10-28T06:00:00.000Z",
  );
  assert.equal(
    statedUtcTime("", "Effective Time: Oct 27 2026, 23:00 (UTC) Restoration Time: Oct 28, 2026, 01:00 (UTC)")?.toISOString(),
    "2026-10-27T23:00:00.000Z",
  );
  assert.equal(statedUtcTime("", "expected to take place on Oct 28, 2026, 02:15PM UTC.")?.toISOString(), "2026-10-28T14:15:00.000Z");
  assert.equal(
    statedUtcTime(
      "Bybit Will Support the Aerodrome (AERO) Token Migration",
      "Suspension: At 2026-11-03 08:00 AM UTC, deposits will be suspended. Resumption: resume at 2026-11-06 08:00 AM UTC. Delisted at Oct 27, 2026, 9:00 AM UTC.",
    )?.toISOString(),
    "2026-11-03T08:00:00.000Z",
  );
  assert.equal(statedUtcTime("", "At 2026-11-03 08:00 PM UTC.").toISOString(), "2026-11-03T20:00:00.000Z");
  assert.equal(statedUtcTime("", "deposits end at 2026-11-6 08:00 (UTC).").toISOString(), "2026-11-06T08:00:00.000Z");
  assert.equal(statedUtcTime("", "at 2026-1-6 08:00 (UTC).").toISOString(), "2026-01-06T08:00:00.000Z");
  assert.equal(statedUtcTime("Delist ABC - 2026-10-28", "No clock here."), null);
  const message = formatTelegramMessage({
    exchange: "LBank",
    category: "market_condition",
    subcategory: "wallet_maintenance",
    title: "Announcement Regarding Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28",
    excerpt: "Services stop at 05:30 (UTC) on October 28, 2026. This excerpt must not appear.",
    url: "https://www.lbank.com/support/articles/1?x=1&y=2",
    publishedAt: published,
    tokens: [{ symbol: "ETH", markets: ["spot", "margin"] }],
  });
  assert.equal(message.split("\n").length, 3);
  assert.match(message, /Oct 28 05:30 UTC/);
  assert.doesNotMatch(message, /posted /);
  assert.doesNotMatch(message, /excerpt must not appear/);
  assert.doesNotMatch(message, /2026-10-27/);
  const posted = formatTelegramMessage({
    exchange: "Bybit",
    category: "rebrand",
    subcategory: "token_swap",
    title: "Bybit Will Support the Aerodrome (AERO) token migration - 2026-11-03",
    excerpt: "",
    url: "https://announcements.bybit.com/en/article/example",
    publishedAt: new Date("2026-10-27T02:00:00Z"),
    tokens: [{ symbol: "AERO", markets: ["spot"] }],
  });
  assert.match(posted, /Will Support the Aerodrome \(AERO\) token migration - 2026-11-03/);
  assert.match(posted, /posted Oct 27 02:00 UTC/);
});

test("telegram html escapes title text and the link", () => {
  assert.equal(escapeHtml(`A & B <C>`), "A &amp; B &lt;C&gt;");
  const message = formatTelegramMessage({
    exchange: "Binance",
    category: "market_condition",
    subcategory: "wallet_maintenance",
    title: "Wallet <ETH> & friends",
    excerpt: "at 08:30 UTC on October 28, 2026",
    url: "https://www.binance.com/en/support/announcement/a?x=1&y=2",
    publishedAt: new Date("2026-10-28T08:30:00Z"),
    tokens: [{ symbol: "ETH", markets: ["convert", "spot"] }],
  });
  assert.match(message, /^🔧 <b>Binance<\/b> · Wallet &lt;ETH&gt; &amp; friends$/m);
  assert.match(message, /\$ETH · spot, convert · Oct 28 08:30 UTC · <a href="https:\/\/www\.binance\.com\/en\/support\/announcement\/a\?x=1&amp;y=2">Original<\/a>/);
  assert.match(message, /#wallet #binance #ETH/);
  assert.doesNotMatch(message, /<ETH>/);
  assert.equal(message.split("\n").length, 3);
});

test("a pair removal shows the pairs and not a delisting of the base", () => {
  assert.equal(categoryHashtag("market_condition", "pair_removal"), "#pair_removal");
  const message = formatTelegramMessage({
    exchange: "Binance",
    category: "market_condition",
    subcategory: "pair_removal",
    title: "Notice of Removal of Margin Trading Pairs - 2026-10-30",
    excerpt: "Binance will remove ETH/USDS and AVNT/U. USDT remains the settlement asset.",
    url: "https://www.binance.com/en/support/announcement/margin-pairs",
    publishedAt: new Date("2026-10-27T02:00:00Z"),
    tokens: [
      { symbol: "ETH", markets: ["spot", "margin"] },
      { symbol: "AVNT", markets: ["spot"] },
    ],
  });
  assert.match(message, /ETH\/USDS, AVNT\/U/);
  assert.match(message, /#pair_removal #binance/);
  assert.doesNotMatch(message, /#delisting/);
  assert.doesNotMatch(message, /#ETH/);
  assert.doesNotMatch(message, /\$ETH/);
  assert.match(message, /Oct 30 06:00 UTC|posted Oct 27 02:00 UTC/);
});
