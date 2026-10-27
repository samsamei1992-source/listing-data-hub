# token-listing-tracker

Listing Desk is a cross-exchange map of where a token trades. A TypeScript collector takes a daily snapshot of public markets. A Next.js site shows one row per token, a column per exchange and market, and a filter that combines conditions with AND.

Markets covered: spot, USDT-margined futures (Bybit linear is stored as `futures`), margin (leveraged spot borrowing, Persian تعهدی — not futures), Binance Alpha, Bybit Alpha, Tabdeal Tdex (stored as `alpha`), and convert/OTC where a public catalog exists.

## Exchanges

| Tier | Exchange | Markets |
| --- | --- | --- |
| 1 | Binance | spot, futures, alpha |
| 1 | OKX | spot, futures |
| 1 | Bybit | spot, futures (linear), alpha |
| 2 | CoinEx, LBank, Ourbit, Bitunix | spot, futures |
| Local | Tabdeal | spot, futures (اهرم حرفه‌ای), alpha (Tdex) |
| Local | Bitpin | spot, margin (تعهدی), convert |
| Local | Wallex | spot, margin (تعهدی), convert |
| Local | Nobitex | spot, margin (تعهدی) |

Binance is never read from `api.binance.com`. That host returns 451 from US regions, which is where Vercel functions run by default. Spot uses `data-api.binance.vision`. Futures try the vision host, then `www.binance.com/fapi`. Alpha comes from the public Binance token list (`listingTime`, `volume24h`).

Bybit spot and linear use `v5/market/instruments-info` (`launchTime`) plus tickers (`turnover24h`) on `api.bybit.com`, then `api.bytick.com`. Bybit Alpha's documented list is signed: set `BYBIT_API_KEY` and `BYBIT_API_SECRET` and the collector calls `POST /v5/alpha/trade/biz-token-list` and the price list for `vol24h`. Public Alpha URLs are tried first.

The deployment is pinned to Frankfurt (`fra1`) in `vercel.json` so Bybit's edge does not reject the caller. Bybit returns 403 from the default US region. A Vercel plan that can deploy functions outside the US is required for that pin to take effect; if the project stays in the US, Bybit spot and linear fail and every other source still saves. The Binance mirror hosts stay in place in either region, because `api.binance.com` is blocked in the US.

Wallex convert is `GET https://api.wallex.ir/v1/otc/markets`. Nobitex and Tabdeal were probed for a separate convert catalog and those paths 404, so the run records a skip. Bitpin convert is `GET https://api.bitpin.ir/v5/mkt/markets/?limit=2000` (`otc_tradable`). Margin catalogs, kept separate from futures: Nobitex `GET https://apiv2.nobitex.ir/margin/markets/list`, Wallex `GET https://api.wallex.ir/margin-trade/v1/public/markets`, Bitpin `GET https://api.bitpin.ir/v1/mrg/margin/markets/`. Tabdeal Tdex is `GET https://api1.tabdeal.org/r/swap/dex_swap_prices/` and is stored as Tabdeal `alpha`. Tabdeal futures stays `GET https://api1.tabdeal.org/r/fapi/v1/exchangeInfo` (اهرم حرفه‌ای, perpetual). Isolated margin on Tabdeal needs a trade key and is not collected. These calls stay inside the listing cron. The same cron also fetches the Nobitex content catalog (`nobitex-content-api`, `https://content.nobitex.ir/api/currencies`, paged with `pagination[limit]=500`) into `nobitex_content`. That list is the official token list used for the “already on Nobitex” check.

A source that fails is logged and the rest of the run continues. Iranian exchanges sometimes refuse a Frankfurt IP, and Bybit refuses some other regions. Either outcome leaves the previous snapshot for that market in place.

Contract addresses are a second job, `GET /api/cron/networks` at 04:40 UTC, also capped at 60 seconds. It reads Binance Alpha, Gate currencies, and Bitget public coins, then CoinGecko only if time remains. Whatever time is left in that same job reads token decimals from the chain (EVM `decimals()`, Solana mint accounts, Tron, Sui, Aptos, TON) and caches them. It does not run inside the listing collect. Rows land in `token_contracts` for canonicals already in `instruments`. OKX currencies need a key, and MEXC, Ourbit, CoinEx, and LBank do not offer a public bulk contract list this job can finish in time.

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

npm run db:migrate
npm run db:seed          # optional sample in data/tokens.csv
npm run collect          # live snapshot of every reachable source
npm run networks         # contract addresses; separate from the listing cron
npm run announcements    # public announcement backfill; separate cron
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
npx tsx --test lib/collector/normalize.test.ts lib/collector/networks.test.ts lib/collector/decimals.test.ts lib/collector/local-markets.test.ts lib/filter.test.ts lib/links.test.ts lib/db.test.ts lib/announcements/classify.test.ts lib/logos/logos.test.ts lib/alpha/text.test.ts
```

## Vercel

Production deploys from `main`. On the Vercel project, set `DATABASE_URL` and `CRON_SECRET`. `BYBIT_API_KEY` and `BYBIT_API_SECRET` are optional and only needed for Bybit Alpha. Import the repo, leave the root directory as `.`, and set these environment variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. Include `sslmode=require` when the host asks for TLS. The pooled Neon host is fine for page reads. |
| `V3_MIGRATION_DATABASE_URL` | for the v3 refresh | Direct database host, not a `-pooler` endpoint. After a successful collect, the listing cron refreshes listings, the network cron refreshes contracts and decimals, and the announcement cron refreshes new announcements. Each refresh is incremental and uses this URL. A pooler host is refused and v3 is left as it was. When unset, the refresh uses `DATABASE_URL`. |
| `READ_SCHEMA` | no | `v3` (default when unset and schema v3 exists) or `public`. `public` is the rollback: pages read the old tables again. The same switch can be stored as `public.meta` key `read_schema` when this variable is unset. |
| `CRON_SECRET` | yes | Shared secret. Vercel sends `Authorization: Bearer <CRON_SECRET>` on the cron request. The route rejects the call when this is unset or the header does not match. |
| `BYBIT_API_KEY` | no | Bybit v5 key. Spot and linear work without it. Alpha's documented list does not. |
| `BYBIT_API_SECRET` | no | HMAC secret paired with `BYBIT_API_KEY`. |

`DATABASE_URL` must be available to the Vercel build, which is the default, not a runtime-only variable. `vercel-build` applies the schema and, when `instruments` is empty, loads `data/tokens.csv`. The same migration runs again at the start of `GET /api/cron`. Both steps are safe to repeat. A Neon pooled URL with `sslmode=require` is supported; `channel_binding=require` is stripped because `pg` cannot combine it with unverified TLS.

`vercel.json` schedules `GET /api/cron` every day at 04:20 UTC (`20 4 * * *`), `GET /api/cron/networks` at 04:40 UTC, and `GET /api/cron/announcements` at 05:10 UTC. The jobs are spaced so they do not share one 60 second budget. The project region is `fra1`, and the functions set `maxDuration` to 60 seconds. Listing sources run in parallel, each with its own timeout, so one blocked host does not consume the whole budget. A full collect from a blocked region finished in about 24 seconds, inside that limit. Bybit pagination from Frankfurt can take longer. If the function is still running at 60 seconds, Vercel stops it and an open database transaction rolls back. Hobby plans cannot raise the limit. On a plan that allows a longer function, raise `maxDuration` in `vercel.json` and on the route together.

The cron does not run `npm run db:migrate-v3`. That full rebuild took about 9 minutes on production at `8a8adac` and would be killed inside the 60 second limit, leaving v3 on the previous copy while the pages read v3. Each cron instead refreshes only its own scope, in the same transaction as the guard that refuses a `-pooler` host. The response field `v3Refresh` carries `ok`, the host (never the connection string), `scopes`, `ms`, and row counts. `ok: false` means the refresh rolled back and v3 is unchanged. The recovery is `npm run db:migrate-v3` from a machine that can use the direct host, not another cron call. Before this branch serves production, rebuild v3 once with `npm run db:migrate-v3 -- --reset` and then run it again without `--reset`, from the commit that folds ticker names. Rollback of the read path, without touching data, is `READ_SCHEMA=public`.

On this database (14,693 instruments, 14,692 listings, one snapshot day of 14,693 rows, 9,105 contract rows, 2,988 assets) the listings refresh measured 6.1 seconds and the repeat measured 6.0 seconds, with no listing, volume, or `exchange_api` date changes. Networks plus decimals measured about 0.5 seconds once the copy was already in sync. Announcements measured 12 milliseconds on an empty announcement table. A 24 second collect plus the 6 second listings refresh fits the 60 second budget. Frozen `alpha_batch_item` rows are not reloaded by that refresh. The full rebuild snapshots them and writes them back after it reloads selections.

Announcements are a third daily job, not every six hours, because Hobby plans allow one cron invocation a day and cap how many jobs a project can declare. Each invocation gives every announcement source a slice of the 60 seconds and stores a page cursor, so a 90-day backfill continues on later days. A higher plan can move that schedule to `10 */6 * * *`. If Hobby rejects the third job, trigger it with the same bearer token:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<their-domain>/api/cron/announcements"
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

The desk has one column group per exchange. A cell shows USD volume, the listing date with its source (`exchange` or `first seen`), max leverage when the catalog publishes it (`5×`), and a Trade link when that venue’s URL pattern is verified in `lib/links.ts`. Margin columns are subtitled تعهدی. Tabdeal futures is subtitled اهرم حرفه‌ای and Tabdeal alpha is labeled Tdex. The token name opens `/token/[token]`, which lists chains and contracts and links to that token’s announcements. `/overview` is the exchange-by-market counts, including a Margin column, with 7-day and 30-day new listings, an Announcements (7d) count per exchange, and the last successful collect time. Each cell's large number is distinct tokens. The smaller gray number beside it, and beside the 7-day and 30-day counts, is markets (pairs). The desk header uses those same two numbers. Pages read schema v3 unless `READ_SCHEMA=public`. A cell there links back to the desk filter `listed:{exchange}:{market}`, for example `listed:Wallex:margin`. The announcements count links to `/announcements?exchange=Binance`.

`/announcements` is newest first. The shareable default is `exclude=Nobitex&listed=Nobitex`: every exchange except Nobitex, about tokens on the Nobitex content list (market snapshots are the fallback until that list has been fetched). A market such as `listed=Nobitex:spot` still uses the snapshot. The page sends `listed`. `listedExchange` and `listedMarket` are aliases of that parameter. A request with no filter parameters already uses the default, so it matches `listed=Nobitex` together with `exclude=Nobitex`. Reset restores that URL. `all=1` clears it. `listed=Wallex:margin` keeps notices whose tokens are listed on that market. Dates in the feed are Tehran time, and each title opens the original `source_url`. Keyword rules for English and Persian live in `lib/announcements/rules.ts`. Source notes and the gaps (Bybit’s geo-block, Wallex and Tabdeal blogs) are in `docs/features/announcements.md`.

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

The token cell has a checkbox. Select-all applies to the current filter, across pages, with no package cap. The selection is stored in `selections` and the desk URL keeps `sel=<id>`, which a later database-script export can read with `GET /api/selections/<id>`. Find logos checks Trust Wallet, the Binance asset catalog, OKX’s icon URL, and CoinGecko, eight tokens at a time, and keeps going until the selection is done. It also reads `decimals()` (or the chain’s equivalent) for those contracts when the value is not cached. Download ZIP is built in the browser from `logos.csv` plus one request per new file. Symbols already in `data/cdn_logos.csv` are listed and skipped. Rasters are not traced into SVGs. Decimals come from the chain and stay blank, with a reason on the token page, when the chain cannot be read. Details are in `docs/features/logo-export.md`.

The same selection opens an Alpha checklist at `/alpha?sel=<id>`. Each network and contract is one row: on-chain name, symbol, and decimals, a Persian name and Persian symbol, the logo status, a Rango and Kyber route check, and DexScreener liquidity for that chain. The Persian name is the one Nobitex, Wallex, Bitpin, or Tabdeal publish for that ticker, and a generated reading in the same style when they do not. The Persian symbol is the letter-by-letter reading of the Latin ticker. Run checks walks the rows a few at a time. Download CSV exports the same table. Details are in `docs/features/alpha-checklist.md`.

Named filters are stored in the browser. Export CSV downloads the rows that match the current filter and sort, not only the visible page. A link with `?q=` restores the same conditions, for example:

```text
/?q=listed:Binance:alpha,vol:LBank::100000,vol:Ourbit::100000,not:Nobitex:
```
