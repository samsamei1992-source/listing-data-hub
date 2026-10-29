# Announcements feed

## User story

As the PM of Alpha, I want a feed of exchange announcements about delistings, ticker changes, and market-condition changes, matched to tokens we already track, so I can see what is happening to tokens Nobitex lists before I open each exchange’s support site.

## Acceptance criteria

- `GET /api/cron/announcements` collects public announcements for every tracked exchange, deduped by exchange + URL, and stays inside a 60 second run by paging a slice of each source.
- The first runs walk backward about 90 days. A cursor remembers the next page when the time budget runs out, and later runs continue. Once a source is caught up, a run only reads new pages until it hits a URL already stored.
- Each row has a `source_url` that opens the original announcement. Tokens are matched against canonicals already in `instruments`. Keyword rules for English and Persian live in `lib/announcements/rules.ts`.
- `/announcements` is newest first and pages through every stored row. The default, `listed=Nobitex`, keeps notices that name an asset with an active Nobitex spot, margin, or convert listing. The exchange name is case-insensitive. `all=1` is every stored announcement, including ones with no linked token. `kind` is listing, delisting, futures (`futures_delisting`), deposit & withdrawal (`wallet_maintenance`, `network_upgrade`, `hard_fork`, `deposit_withdrawal`), market change, rebrand, or other. `kind=maintenance` is the old name for deposit & withdrawal. Low-confidence token links are stored and hidden from chips, token search, and the Nobitex filter.
- A token page links to `?token=`. `/overview` shows an Announcements (7d) count per exchange.
- The schema is created by the same migration as the rest of the desk.

## Design

### Data model

`announcements`: `id`, `exchange`, `source_url` (required, unique with exchange), `title`, `published_at`, `category` (`delisting`, `rebrand`, `market_change`, `other`), `subcategory`, `language` (`en` or `fa`), `raw_excerpt`, `fetched_at`.

`announcement_tokens`: `announcement_id`, `canonical`, `symbol_as_written`, `market` (spot, futures, or margin when the title says so), `match_confidence` (`high`, `medium`, or `low`). `low` is kept and hidden. `announcement.source_category` is the exchange's own catalog or annType when the collector saw it.

`announcement_cursors`: per source, `next_page` and `backfill_done`.

A delisting catalog stores every article in the window, including ones the keywords miss (`other`). Broader feeds (news, maintenance, blogs) store a row only when a keyword matches.

### Classification

Rules are ordered. The first match wins, and the title is classified before the body. A token merge or contract swap stays a rebrand even when the body says the old contract will be delisted. Removing margin or spot trading pairs is `pair_removal`, not a delisting of either asset. Delisting still beats a rebrand in the same title. Wallet maintenance, network upgrade, and hard fork are deposit & withdrawal, not market change. Titles that read like an explainer (`چیست`, `what is`, `how to`, `چک‌لیست`) or a new listing (`will launch`, `will list`) stay `other` unless the title itself has a delist or halt verb. A broad feed then drops those rows. When the title has no rule, a single-purpose source category can fill it: a delisting catalog, a new-listing catalog, or a deposit-and-withdrawal section. Mixed catalogs such as Binance "Maintenance Updates" and OKX "Trading updates" do not force a kind.

A body excerpt only adds a token from an explicit base slot: `TICKER/QUOTE`, `(TICKER)`, `TICKERUSDT`, or the token named by `merger into ZRO`. The quote (USDT, USDC, USDS, USD1, BBSOL, or SOL on the right of a pair), fiat, a Bybit Alpha settlement-currency list, and a network name such as `Hedera Network (HBAR)` or `Berachain(BERA)` are not linked. A body-only link is medium confidence, so it does not by itself qualify a Telegram post, and a comma list longer than 15 tickers is skipped. The title can still name the same asset at high confidence. Stored excerpts keep about 2,000 characters, and a pair list or clock time past that cut is appended. A truncated Binance, Bybit, or Ourbit excerpt is fetched again on the next retag.

Persian names for the largest assets (بیت‌کوین, اتریوم, تتر, and the same kind of name) map to canonicals only when that canonical is already in the book. Explicit tickers are `(ETH)`, a pair such as `FORUSDT`, and `$TICKER`. A bare word counts only when it is already uppercase. Common English words (`WALLET`, `NETWORK`, `MAINTENANCE`, `UPGRADE`, `SPOT`, `FUTURES`, `NEW`, `AI`, `ONE`) are not linked. A title-case name such as `Storj` is stored as `low` and hidden. A deposit or network notice links the network asset (the parenthetical ticker, or Ethereum → ETH) and does not link the surrounding English words.

Re-tag rows already stored with `npx tsx scripts/retag-announcements.ts`. That is a dry-run. `npx tsx scripts/retag-announcements.ts --apply` writes. It does not delete announcements. The same pass refreshes a reused LBank summary, and fills an empty or title-only Binance, Bybit, or Ourbit excerpt from the article body.

### Schedule

`vercel.json` runs `GET /api/cron/announcements` daily at 05:10 UTC, after the listing and network jobs. Hobby plans allow one cron invocation a day and cap how many jobs a project can declare, so this is daily rather than every 6 hours. The route is the same bearer-token call and can be triggered by hand. Each invocation gives every source a slice of the 60 second budget so a long Binance backfill cannot skip Tabdeal.

### Sources

| Exchange | Endpoint | What is collected |
| --- | --- | --- |
| Binance | `GET https://www.binance.com/bapi/composite/v1/public/cms/article/list/query` catalogs 161 Delisting, 157 Maintenance Updates, 49 Latest Binance News, then `article/detail/query?articleCode=` | Delisting catalog kept whole. Maintenance and news kept when a keyword matches. The detail `body` JSON is the excerpt. A failed detail call is retried twice. Article URL `https://www.binance.com/en/support/announcement/{code}`. |
| OKX | `GET https://www.okx.com/api/v5/support/announcements` | `announcements-delistings` kept whole. Trading updates use the `annType` whose description is "Trading updates" on that host (`announcements-trading-updates` in the EEA, `trading-updates-us-aus` on the global host). The hardcoded US id is rejected with `Parameter annType error` from EEA. |
| Bybit | `GET https://api.bybit.com/v5/announcements/index` then `api.bytick.com`. Body from the article page `__NEXT_DATA__` `content_html`. | Types `delistings`, `maintenance_updates`, `latest_bybit_news`. This host receives HTTP 403 (Bybit’s US/cloud block). The failure is stored and the cursor does not advance. |
| CoinEx | Zendesk `https://coinex-announcement.zendesk.com/api/v2/help_center/en-us/sections/{id}/articles.json` | Delisting `14108182730900`, Project Maintenance `14108132956692`, Market Updates `360003738652`. Public page `https://www.coinex.com/announcements/detail/{id}`. |
| LBank | `GET https://ccapi.lbank.com/huamao-media-center/notice-classify/page` then `GET https://ccapi.lbank.com/huamao-media-center/notice/content/{noticeCode}` | One newest-first list. Category filters on that path are ignored, so the collector keeps keyword matches only. The list `summary` is a stale snippet and is reused across unrelated notices. The body is the URL in `noticeContent.content` (an `lbank.com` `.stxt` file). |
| Ourbit | `GET https://www.ourbit.com/help/announce/api/en-US/section/{id}/articles` and `.../article/{id}` for the body | Crypto Delisting, Spot, Futures, Deposit & Withdrawal, Maintenance. Parent section list: `.../section/360000254192/sections`. |
| Bitunix | `GET https://support.bitunix.com/api/v2/help_center/en-us/sections/{id}/articles.json` | Delisting `47601070306585`, Maintenance `13762058994073`, Derivatives `17983093824153`. Category `13760946490649` is Announcements. |
| Nobitex | `GET https://content.nobitex.ir/api/announcements` | `delisted-coins` kept whole. `updates` keyword-filtered. Page `https://nobitex.ir/announcement/{type}/{documentId}/`. The list has no body, so the excerpt is the title. |
| Wallex | `GET https://wallex.ir/blog/wp-json/wp/v2/posts` | Category `اطلاعیه` (id 359) plus title search. There is no delisting API. Keyword filter drops ordinary blog posts. |
| Bitpin | Academy sitemap `https://bitpin.ir/academy/post-sitemap1.xml` and the academy homepage | Posts whose slug is `announcement` plus a date. Official delist notes live there. English news posts that merely contain the word announcement are skipped. |
| Tabdeal | `GET https://tabdeal.org/academy/wp-json/wp/v2/posts?search=` | Academy search for حذف، توقف معاملات، تغییر نام، اهرم. No announcement category. Keyword misses are dropped. |

### Page

`/announcements` shows the Tehran time, the source exchange, our kind, the exchange's own category when it was stored, the title (new tab), and token chips with a logo and a Nobitex badge when that asset has an active Nobitex spot, margin, or convert market. A chip opens `/token/{canonical}`. Filters: Only tokens Nobitex has, source exchange, type (including Deposit & withdrawal), token search, and a Tehran date range. The summary counts notices that name no visible token. Empty, loading, and error states are on the page. Older and Newer walk every stored row, 30 at a time.

The default query is shareable: `/announcements?listed=Nobitex`. `all=1` is the full list.
