import assert from "node:assert/strict";
import test from "node:test";

import { CollectError } from "../collector/http";
import { statedUtcTime } from "../telegram/format";
import {
  binanceArticleCode,
  binanceBodyText,
  bybitArticleUrl,
  bybitContentFromPage,
  fetchAnnouncementExcerpt,
  isRetryableCollectError,
  ourbitArticleId,
  retryAsync,
} from "./bodies";
import { excerptIsTitleOnly, excerptLooksTruncated, excerptRefreshIds } from "./excerpts";
import { excerptOf, listedPairs, plainText } from "./text";

test("article urls stay on the exchange host", () => {
  assert.equal(
    binanceArticleCode("https://www.binance.com/en/support/announcement/6d453d371099439a8d25ec1c1d28e5f4"),
    "6d453d371099439a8d25ec1c1d28e5f4",
  );
  assert.equal(binanceArticleCode("https://www.binance.com/en/support/announcement/detail/abc123"), "abc123");
  assert.equal(binanceArticleCode("https://support.bitunix.com/hc/en-us/articles/63671238470553-update"), null);
  assert.equal(ourbitArticleId("https://www.ourbit.com/support/articles/17827791513885"), "17827791513885");
  assert.equal(ourbitArticleId("https://www.lbank.com/support/articles/2114925564996354048"), null);
  assert.equal(
    bybitArticleUrl("https://announcements.bybit.com/en/article/bybit-will-support-the-aerodrome-aero-token-migration--art01f028b44dd4/"),
    "https://announcements.bybit.com/en/article/bybit-will-support-the-aerodrome-aero-token-migration--art01f028b44dd4/",
  );
  assert.equal(
    bybitArticleUrl("/article/bybit-will-support-the-aerodrome-aero-token-migration--art01f028b44dd4/"),
    "https://announcements.bybit.com/article/bybit-will-support-the-aerodrome-aero-token-migration--art01f028b44dd4/",
  );
  assert.equal(bybitArticleUrl("https://evil.example/article/nope"), null);
});

test("binance body json and a bybit article page keep the first event time", () => {
  const binance = binanceBodyText(
    JSON.stringify({
      node: "root",
      child: [
        { node: "text", text: "Binance will perform wallet maintenance for Ethereum Network (ETH) at " },
        { node: "text", text: "2026-10-28 06:00 (UTC)" },
        { node: "text", text: ". Deposits will be suspended starting from 2026-10-28 05:55 (UTC)." },
      ],
    }),
  );
  assert.equal(statedUtcTime("Wallet Maintenance for Ethereum Network (ETH)", binance)?.toISOString(), "2026-10-28T06:00:00.000Z");

  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        articleDetail: {
          content_html:
            "<p>Suspension: At 2026-11-03 08:00 AM UTC, deposits will be suspended. Resumption at 2026-11-06 08:00 AM UTC.</p>",
        },
      },
    },
  })}</script>`;
  const bybit = bybitContentFromPage(html);
  assert.equal(statedUtcTime("Bybit Will Support the Aerodrome (AERO) Token Migration", bybit ?? "")?.toISOString(), "2026-11-03T08:00:00.000Z");

  const ourbit = excerptOf(
    plainText(
      "<p>Effective Time: Oct 27 2026, 23:00 (UTC)</p><p>Restoration Time: Oct 28, 2026, 01:00 (UTC)</p>",
    ),
  );
  assert.equal(statedUtcTime("SKHY leverage (October 27)", ourbit)?.toISOString(), "2026-10-27T23:00:00.000Z");
});

test("empty and title-only binance, bybit, and ourbit excerpts are refreshed", () => {
  const shared = "Dear LBank users, this same summary was copied onto two different notices by the list endpoint.";
  const ids = excerptRefreshIds([
    { id: "binance-empty", exchange: "Binance", title: "Wallet Maintenance for Ethereum Network (ETH)", excerpt: "" },
    { id: "binance-title", exchange: "Binance", title: "Wallet Maintenance for Ethereum Network (ETH)", excerpt: "Wallet Maintenance for Ethereum Network (ETH)" },
    { id: "binance-body", exchange: "Binance", title: "Wallet Maintenance", excerpt: "Maintenance at 2026-10-28 06:00 (UTC). This body is already stored." },
    { id: "bybit-title", exchange: "Bybit", title: "Bybit Will Support the Aerodrome (AERO) Token Migration", excerpt: "Bybit Will Support the Aerodrome (AERO) Token Migration" },
    { id: "ourbit-empty", exchange: "Ourbit", title: "SKHY leverage", excerpt: null },
    { id: "coinex-title", exchange: "CoinEx", title: "Delist ABC", excerpt: "Delist ABC" },
    { id: "lbank-a", exchange: "LBank", title: "One", excerpt: shared },
    { id: "lbank-b", exchange: "LBank", title: "Two", excerpt: shared },
  ]);
  assert.equal(excerptIsTitleOnly("Delist ABC", "Delist ABC"), true);
  assert.equal(excerptIsTitleOnly("Delist ABC", "Delist ABC on 2026-10-28 02:00 (UTC)."), false);
  assert.deepEqual(
    [...ids].sort(),
    ["binance-empty", "binance-title", "bybit-title", "lbank-a", "lbank-b", "ourbit-empty"],
  );
});

test("a long body keeps pairs and the clock time past the cut", () => {
  const filler = "Fellow Binancians, this notice repeats boilerplate. ".repeat(8);
  const body = `${filler}Pairs removed: ETH/USDS, AVNT/U, 币安人生/U. Effective at 2026-10-30 06:00 (UTC).`;
  const excerpt = excerptOf(body, 120);
  assert.match(excerpt, /ETH\/USDS/);
  assert.match(excerpt, /AVNT\/U/);
  assert.match(excerpt, /币安人生\/U/);
  assert.match(excerpt, /2026-10-30 06:00 \(UTC\)/);
  assert.deepEqual(listedPairs("Remove ETH/USDS and 币安人生/U."), ["ETH/USDS", "币安人生/U"]);
  assert.equal(excerptLooksTruncated("opening text…"), true);
  const ids = excerptRefreshIds([
    { id: "cut", exchange: "Binance", title: "Removal of Spot Trading Pairs", excerpt: `${"x".repeat(40)}…` },
    { id: "full", exchange: "Binance", title: "Removal of Spot Trading Pairs", excerpt: "The pairs are ETH/USDS and the time is included." },
  ]);
  assert.equal(ids.has("cut"), true);
  assert.equal(ids.has("full"), false);
  assert.ok(plainText("<p>ETH/USDS</p>").includes("ETH/USDS"));
});

test("a flaky binance detail call is retried, and a 404 is not", async () => {
  assert.equal(isRetryableCollectError(new CollectError("HTTP 503 from binance")), true);
  assert.equal(isRetryableCollectError(new CollectError("HTTP 429 from binance")), true);
  assert.equal(isRetryableCollectError(new CollectError("The operation was aborted (binance)")), true);
  assert.equal(isRetryableCollectError(new CollectError("HTTP 404 from binance")), false);
  let calls = 0;
  const value = await retryAsync(async () => {
    calls += 1;
    if (calls < 3) throw new CollectError("HTTP 503 from binance");
    return "body";
  }, [0, 0]);
  assert.equal(value, "body");
  assert.equal(calls, 3);
  let denied = 0;
  await assert.rejects(
    retryAsync(async () => {
      denied += 1;
      throw new CollectError("HTTP 404 from binance");
    }, [0, 0]),
    /HTTP 404/,
  );
  assert.equal(denied, 1);
});

test("a binance or bybit row with no article url is unreachable, and other exchanges are skipped", async () => {
  assert.equal(await fetchAnnouncementExcerpt({ url: "https://www.binance.com/en/markets", exchange: "Binance" }), "");
  assert.equal(await fetchAnnouncementExcerpt({ url: "https://www.bybit.com/trade", exchange: "Bybit" }), "");
  assert.equal(await fetchAnnouncementExcerpt({ url: "https://www.okx.com/help/a", exchange: "OKX" }), null);
});
