# token-listing-tracker

Listing Desk is a cross-exchange map of where a token trades. A TypeScript collector takes a daily snapshot of public markets. A Next.js site shows one row per token, a column per exchange and market, and a filter that combines conditions with AND.

Standalone CLI (separate package, not part of this Next.js app): [listing-cli/README.md](listing-cli/README.md).

Markets covered: spot, USDT-margined futures (Bybit linear is stored as `futures`), margin (leveraged spot borrowing, Persian تعهدی — not futures), Binance Alpha, Bybit Alpha, Tabdeal Tdex (stored as `alpha`), and convert/OTC where a public catalog exists.

## Exchanges

| Tier | Exchange | Markets |
| --- | --- | --- |
| 1 | Binance | spot, futures, alpha |
| 1 | OKX | spot, futures |
| 1 | Bybit | spot, futures (linear), alpha |
| 1 | Coinbase | spot, futures |
| 2 | CoinEx, LBank, Ourbit, Bitunix | spot, futures |
| Local | Tabdeal | spot, futures (اهرم حرفه‌ای), alpha (Tdex), margin (اهرم کلاسیک), convert (خرید آسان) |
| Local | Bitpin | spot, margin (تعهدی), convert |
| Local | Wallex | spot, margin (تعهدی), convert |
| Local | Nobitex | spot, margin (تعهدی) |

Binance is never read from `api.binance.com`. That host returns 451 from US regions, which is where Vercel functions run by default. Spot uses `data-api.binance.vision`. Futures try the vision host, then `www.binance.com/fapi`. Alpha comes from the public Binance token list (`listingTime`, `volume24h`).

Bybit spot and linear use `v5/market/instruments-info` (`launchTime`) plus tickers (`turnover24h`) on `api.bybit.com`, then `api.bytick.com`. Bybit Alpha's documented list is signed: set `BYBIT_API_KEY` and `BYBIT_API_SECRET` and the collector calls `POST /v5/alpha/trade/biz-token-list` and the price list for `vol24h`. Public Alpha URLs are tried first.

Coinbase spot and futures use the public Advanced Trade catalog `GET https://api.coinbase.com/api/v3/brokerage/market/products` with `limit=1000` and no API key. Spot keeps `status=online` pairs that are not disabled. Futures keep non-disabled crypto contracts and skip `CDE*` equity, metal, index, and energy roots such as `CDEAAPL`. The futures base comes from `future_product_details.contract_root_unit`, then `base_currency_id`.

The deployment is pinned to Frankfurt (`fra1`) in `vercel.json` so Bybit's edge does not reject the caller. Bybit returns 403 from the default US region. A Vercel plan that can deploy functions outside the US is required for that pin to take effect; if the project stays in the US, Bybit spot and linear fail and every other source still saves. The Binance mirror hosts stay in place in either region, because `api.binance.com` is blocked in the US.

Wallex convert is `GET https://api.wallex.ir/v1/otc/markets`. Nobitex was probed for a separate convert catalog and those paths 404, so the run records a skip. Bitpin convert is `GET https://api.bitpin.ir/v5/mkt/markets/?limit=2000` (`otc_tradable`). Margin catalogs, kept separate from futures: Nobitex `GET https://apiv2.nobitex.ir/margin/markets/list`, Wallex `GET https://api.wallex.ir/margin-trade/v1/public/markets`, Bitpin `GET https://api.bitpin.ir/v1/mrg/margin/markets/`. Tabdeal اهرم کلاسیک is `GET https://api-web.tabdeal.org/margin/isolated-margin-config/` (`leverage` is the maximum). Tabdeal خرید آسان is `GET https://api-web.tabdeal.org/swap/currencies/v2/`: a coin is listed against IRT and USDT only when that quote's genre can pay for it. Tabdeal Tdex is `GET https://api1.tabdeal.org/r/swap/dex_swap_prices/` and is stored as Tabdeal `alpha`. Tabdeal futures stays `GET https://api1.tabdeal.org/r/fapi/v1/exchangeInfo` (اهرم حرفه‌ای, perpetual). The signed isolated-margin account calls stay unused. These calls stay inside the listing cron. The same cron also fetches the Nobitex content catalog (`nobitex-content-api`, `https://content.nobitex.ir/api/currencies`, paged with `pagination[limit]=500`) into `v3.nobitex_content`. That list is the official token list used for the “already on Nobitex” check.

A source that fails is logged and the rest of the run continues. Iranian exchanges sometimes refuse a Frankfurt IP, and Bybit refuses some other regions. Either outcome leaves the previous snapshot for that market in place.

Contract addresses are a second job, `GET /api/cron/networks` at 04:40 UTC, also capped at 60 seconds. It reads Binance Alpha, Gate currencies, and Bitget public coins, then CoinGecko only if time remains. Whatever time is left in that same job reads token decimals from the chain (EVM `decimals()`, Solana mint accounts, Tron, Sui, Aptos, TON) and caches them. It does not run inside the listing collect. New rows land in `v3.asset_contract` for assets already stored. An address that is already there is not replaced. OKX currencies need a key, and MEXC, Ourbit, CoinEx, and LBank do not offer a public bulk contract list this job can finish in time.

## What a row means

For each `(exchange, market, base)` the database keeps `first_seen` and `last_seen`. Each cell shows the exchange date when the API provides one (`onboardDate`, `listTime`, `launchTime`, `listingTime`, `createTime`), labeled `exchange`. Otherwise it shows `first_seen`, labeled `first seen`. Bybit `launchTime` is that exchange date when the Bybit host answers. A geo-block leaves the previous snapshot and, if no exchange date was ever stored, the label stays `first seen`.

Multiplier tickers map onto the underlying token before rows are grouped. `1000PEPE`, `1K_SHIB`, `1M_PEPE`, and `100K_FLOKI` become PEPE, SHIB, PEPE, and FLOKI. Names that only look numeric, such as `1INCH` and `0G`, stay as they are. The map lives in `lib/collector/aliases.ts`.

24h quote volume is converted to USD. USDT and other stables count as one dollar. IRT and TMN use the Wallex USDT-TMN price when it is available, otherwise the Nobitex USDT-RLS rate divided by 10. RLS and IRR use the Nobitex USDT-RLS rate. Other quotes use the Binance vision USDT price (OKX if Binance is down). A quote with no price is stored and left as a blank volume.

A source that fails does not move `last_seen`. The site treats a market as listed when its `last_seen` equals the newest `last_seen` for that exchange and market, so a geo-block keeps yesterday's column instead of marking every token delisted.

## Local setup

Postgres 14 or newer. Scripts read `DATABASE_URL` from the environment, then `.env.local`, then `.env`.

```bash
npm install
cp .env.example .env.local
# edit DATABASE_URL

npm run db:migrate       # ensure schema v3 and reference rows
npm run db:seed          # optional sample in data/tokens.csv, skipped when v3.listing has rows
npm run collect          # live snapshot of every reachable source, written to v3
npm run networks         # contract addresses; separate from the listing cron
npm run announcements    # announcement crawl; separate cron
npm run dev
```

The dev server defaults to port 3000. This repo's local demo uses port 43123:

```bash
npx next dev --hostname 0.0.0.0 --port 43123
```

To hit the same route Vercel Cron calls:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:43123/api/cron
```

`CRON_SECRET` must be present when the dev server starts. A missing or wrong secret returns 401. The route returns 200 when at least one source succeeds and 500 when every source fails or Postgres cannot be reached. Per-source errors are stored on the run and shown on the site.

Tests:

```bash
npx tsx --test lib/collector/normalize.test.ts lib/collector/networks.test.ts lib/collector/decimals.test.ts lib/collector/local-markets.test.ts lib/collector/coinbase.test.ts lib/filter.test.ts lib/links.test.ts lib/db.test.ts lib/announcements/classify.test.ts lib/logos/logos.test.ts lib/alpha/text.test.ts lib/alpha/bundle.test.ts lib/v3/cmc-ucid.test.ts lib/data-transfer.test.ts
```

## Vercel

### Keeping Neon transfer low

Data APIs use fresh, targeted database reads (`Cache-Control: no-store`), without
application caches or shared CDN caches. The board keeps a complete lightweight
index so search, filters, score sorting, selection and CSV export still cover all
tokens. Its contract query returns chain flags and the selected Binance Alpha
trade link instead of every contract/source/decimal/review-note row. Full network
details are fetched only for the requested token on its detail page.

Scores use two weekly volume totals per token calculated in Postgres. Sparklines
fetch fourteen-day arrays only for the virtual table's visible tokens, with at
most 100 tokens per request. Postgres returns one array per token rather than
fourteen rows repeating the token and date. Missing days and unknown volumes stay
null, and score sorting covers all tokens even before charts have loaded.

Board queries fetch only the three displayed rate settings and metadata for
listed tokens. The overview selects the latest successful run per source label
inside Postgres instead of downloading all run logs. Checklist reads share
results within each request; after a batch, only the affected contracts are
reloaded. Setting maps are restricted to the selection's keys. Rango reads only
the batch contracts and quote destinations, not its entire catalog. Image bytes
retain ordinary private browser caching for one hour.

After deploying and restoring database access, compare daily network transfer in
Neon's **Review usage** over several normal days, including scheduled jobs. These
query changes reduce fresh-read transfer but cannot restore an exhausted quota
or guarantee a fixed monthly total independently of traffic.

Production deploys from `main`. On the Vercel project, set `DATABASE_URL` and `CRON_SECRET`. `BYBIT_API_KEY` and `BYBIT_API_SECRET` are optional and only needed for Bybit Alpha. Import the repo, leave the root directory as `.`, and set these environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. Include `sslmode=require` when the host asks for TLS. The pooled Neon host is fine for pages and for crons. |
| `CRON_SECRET` | yes | Shared secret. Vercel sends `Authorization: Bearer <CRON_SECRET>` on the cron request. The route rejects the call when this is unset or the header does not match. |
| `BYBIT_API_KEY` | no | Bybit v5 key. Spot and linear work without it. Alpha's documented list does not. |
| `BYBIT_API_SECRET` | no | HMAC secret paired with `BYBIT_API_KEY`. |
| `TELEGRAM_BOT_TOKEN` | no | Bot token for the Nobitex-token announcement channel. If this or the channel id is empty, `GET /api/cron/telegram` records a skip and does not send. |
| `COINGECKO_API_KEY` | no | Demo key for the logo fetch. A public-API 429 is retried and does not mark the token missing. |
| `CDN_LOGO_BASE_URL` | no | Folder URL for `scripts/import-cdn-logos.ts --apply`. The script is a dry run without `--apply`. |
| `TELEGRAM_CHANNEL_ID` | no | `@channelname` or a numeric id such as `-100…`. |

`DATABASE_URL` must be available to the Vercel build, which is the default, not a runtime-only variable. `vercel-build` ensures schema `v3` and, when `v3.listing` is empty, loads `data/tokens.csv`. The same ensure runs again at the start of `GET /api/cron`. Both steps are safe to repeat. A Neon pooled URL with `sslmode=require` is supported; `channel_binding=require` is stripped because `pg` cannot combine it with unverified TLS.

`READ_SCHEMA` and `V3_MIGRATION_DATABASE_URL` are unused. Remove them from the Vercel project after this code is the production deployment. The archive of the old public tables, and the rollback at each step, is in `docs/data-model-v3/MIGRATION.md`.

`vercel.json` schedules `GET /api/cron` every day at 04:20 UTC (`20 4 * * *`), `GET /api/cron/networks` at 04:40 UTC, `GET /api/cron/announcements` at 05:10 UTC, `GET /api/cron/telegram` at 05:25 UTC, and `GET /api/cron/logos` at 05:40 UTC. The logo job stores 256×256 PNGs in `v3.logo_file` for the next unchecked assets and, on Sunday, retries misses older than seven days. Announcements are collected once a day. Hobby cron expressions cannot run more than once a day; a plan that allows tighter crons can move the telegram job to hourly (`25 * * * *`) so a capped batch continues the same day. The jobs are spaced so they do not share one 60 second budget. The project region is `fra1`, and the functions set `maxDuration` to 60 seconds. Listing sources run in parallel, each with its own timeout, so one blocked host does not consume the whole budget. A full collect from a blocked region finished in about 24 seconds, inside that limit. Bybit pagination from Frankfurt can take longer. If the function is still running at 60 seconds, Vercel stops it and an open database transaction rolls back. Hobby plans cannot raise the limit. On a plan that allows a longer function, raise `maxDuration` in `vercel.json` and on the route together.

Crons write schema `v3` in the same request that fetched the data. There is no second refresh and no pooler refusal. A collect that is still inside the 60 second limit is the whole job. If the function is killed mid-transaction, that transaction rolls back. Frozen `alpha_batch_item` rows are not rewritten by the listing cron. `npm run db:migrate-v3` has been removed: a full copy from `public` is not a repair once `public` is no longer the source. An empty database gets reference rows from `ensureV3` and then fills forward from the crons. It does not reconstruct historical `first_seen_on`.

Announcements are a third daily job, not every six hours, because Hobby plans allow one cron invocation a day and cap how many jobs a project can declare. Each invocation gives every announcement source a slice of the 60 seconds and stores a page cursor, so a 90-day backfill continues on later days. A higher plan can move that schedule to `10 */6 * * *`. If Hobby rejects the third job, trigger it with the same bearer token:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<their-domain>/api/cron/announcements"
```

`GET /api/cron/telegram` runs at 05:25 UTC, after that collect. It posts English announcements from other exchanges that have a high-confidence link to an asset on an active Nobitex spot, margin, or convert market. The first run sends the previous 7 days, oldest first, then only newer ones. A run sends at most 12 messages, about 3.2 seconds apart, and the next day continues the rest. Preview without sending:

```bash
npx tsx scripts/telegram-preview.ts
npx tsx scripts/telegram-preview.ts --send
```

The same fallback applies to networks:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<their-domain>/api/cron/networks"
```

Trigger the first live collect after the production deploy is ready. Replace the host with the Vercel domain and use the `CRON_SECRET` set on the project:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<their-domain>/api/cron"
```

Hobby plans allow one cron invocation per day, which matches this schedule. The manual curl counts toward that daily invocation.

## Using the site

The desk has one column group per exchange. A cell shows USD volume, the listing date with its source (`exchange` or `first seen`), max leverage when the catalog publishes it (`5×`), and a Trade link when that venue’s URL pattern is verified in `lib/links.ts`. Margin columns are subtitled تعهدی. Tabdeal futures is subtitled اهرم حرفه‌ای and Tabdeal alpha is labeled Tdex. The token name opens `/token/[token]`, which lists chains and contracts and links to that token’s announcements. `/overview` is the exchange-by-market counts, including a Margin column, with 7-day and 30-day new listings, an Announcements (7d) count per exchange, and the last successful collect time. Each cell's large number is distinct tokens. The smaller gray number beside it, and beside the 7-day and 30-day counts, is markets (pairs). The desk header uses those same two numbers. Pages read schema `v3`. A cell there links back to the desk filter `listed:{exchange}:{market}`, for example `listed:Wallex:margin`. The announcements count links to `/announcements?exchange=Binance`.

`/announcements` is newest first and pages through every stored row. The shareable default is `listed=Nobitex`: notices that name an asset with an active Nobitex spot, margin, or convert market. `listed=nobitex` is the same filter. `all=1` is every announcement, including ones with no linked token. `listed=Wallex:margin` still keeps notices whose tokens are listed on that market. Dates in the feed are Tehran time, and each title opens the original `source_url`. Keyword rules for English and Persian live in `lib/announcements/rules.ts`. Source notes and the gaps (Bybit’s geo-block, Wallex and Tabdeal blogs) are in `docs/features/announcements.md`.

Sort by newest listing, the listing date on the first listed filter, highest volume, or ticker.

The filter builder adds conditions that all have to match:

- Listed on an exchange, optionally one market
- Listed on an exchange within N days (`within:Binance:alpha:7`)
- On a chain (`chain:BSC`), including ambiguous contract matches
- Not listed on an exchange or market
- 24h USD volume on an exchange or market above a number

Two saved examples:

1. Listed on Binance Alpha, volume above $100k on LBank and on Ourbit, not listed on Nobitex. “Not listed on Nobitex” uses the content list once it has been fetched, and the market snapshot until then. This matches the sample snapshot.
2. Listed on Binance Alpha and Bybit Alpha, volume above $100k on CoinEx and on LBank, not listed on Nobitex. Bybit Alpha stays empty until an API key is set, and CoinEx turnover is often zero from an Iran-region host.

The token cell has a checkbox. Select-all applies to the current filter, across pages, with no package cap. The selection is stored in `v3.alpha_batch` and the desk URL keeps `sel=<id>`, which a later database-script export can read with `GET /api/selections/<id>`. Find logos checks Trust Wallet, the Binance asset catalog, OKX’s icon URL, and CoinGecko, eight tokens at a time, and keeps going until the selection is done. It also reads `decimals()` (or the chain’s equivalent) for those contracts when the value is not cached. Symbols already in `data/cdn_logos.csv` show On CDN. Rasters are not traced into SVGs. Decimals come from the chain and stay blank, with a reason on the token page, when the chain cannot be read. Details are in `docs/features/logo-export.md`.

The same selection opens an Alpha checklist at `/alpha?sel=<id>`. Each network and contract is one row: on-chain name, symbol, and decimals, a Persian name and Persian symbol, the logo status, a Rango and Kyber route check, and DexScreener liquidity for that chain. The Persian name is the one Nobitex, Wallex, Bitpin, or Tabdeal publish for that ticker, and a generated reading in the same style when they do not. The Persian symbol is the letter-by-letter reading of the Latin ticker. Run checks walks the rows a few at a time. The page shows how many tokens are ready for listing and why the rest are not. Download batch folder (`GET /api/alpha/batch?sel=<id>`) exports only ready tokens as a ZIP with `tokens.csv`, `settings.yaml`, compact circular 256×256 PNG/SVG pairs in `logos/`, `DynamicTranslation.additions.json`, and export instructions. BILL's reviewed artwork rotates 90° clockwise. The translation additions merge into the CDN configuration without replacing existing sections. The same folder works with the market-listing and content-panel CLI scripts. It returns 409 when none are ready. Details are in `docs/features/alpha-checklist.md`.

To audit the entire current Binance Alpha set, run `npm run audit:binance-alpha`. Add `-- --apply --refresh-routes` to save verified identities/logos and retry route failures. Reports list readiness and blockers for every token under `data/alpha-audits/`; the apply run also prints the full-selection id. This updates desk metadata and checks. It does not create Nobitex currencies or markets. See the audit section in `docs/features/alpha-checklist.md`.

Named filters are stored in the browser. Export CSV downloads the rows that match the current filter and sort, not only the visible page. A link with `?q=` restores the same conditions, for example:

```text
/?q=listed:Binance:alpha,vol:LBank::100000,vol:Ourbit::100000,not:Nobitex:
```


### Nobitex Alpha file updates

Nobitex Alpha uses manually supplied responses from its private options API. It is a separate `alpha` market on the desk and overview (`listed:Nobitex:alpha`). Public collection does not call that API or advance the manual snapshot's last-seen date.

Import a complete JSON response (or an RTF wrapper on macOS) with its capture time:

```bash
npm run import:nobitex-alpha -- /path/to/Alpha.rtf --captured-at 2026-11-14T06:30:41Z --dry-run
npm run import:nobitex-alpha -- /path/to/Alpha.rtf --captured-at 2026-11-14T06:30:41Z
```

`--dry-run` validates without connecting to the database. The importer rejects failed, empty, paginated, malformed, duplicate-ID, unknown-network, and older snapshots. `marketId` identifies a market; base ticker, quote, network, and contract come from the response. Unavailable markets still present in the catalog remain listed. Markets missing from a later complete file are marked disappeared, including updates on the same day. Listing dates use first observation, never `priceUpdatedAt`; prices and order limits are not volume. Contracts pass through the existing identity review process. The source response and capture time are saved in `v3.app_setting` under `nobitex_alpha_snapshot`, in the same transaction as the listings and contracts. Regular collection preserves these manual Alpha listings. Future files should be full responses with `hasNext: false`.

The initial supplied response is archived at `data/nobitex-alpha/2026-11-14.json` (119 tokens/markets: ETH 52, BASE 14, BSC 50, ROBINHOOD 3). Its source RTF was saved at `2026-11-14T06:30:41Z`; this file time is used as the observation time because the response does not supply a snapshot timestamp. To apply the archived response after configuring `DATABASE_URL`:

```bash
npm run import:nobitex-alpha -- data/nobitex-alpha/2026-11-14.json --captured-at 2026-11-14T06:30:41Z
```
