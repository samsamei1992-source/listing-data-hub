# token-listing-tracker

Listing Desk is a cross-exchange map of where a token trades. A Python collector takes a daily snapshot of public markets. A Next.js site shows one row per token, a column per exchange and market, and a filter that combines conditions with AND.

Markets covered: spot, USDT-margined futures (Bybit linear is stored as `futures`), Binance Alpha, Bybit Alpha, and convert/OTC where a public catalog exists.

## Exchanges

| Tier | Exchange | Markets |
| --- | --- | --- |
| 1 | Binance | spot, futures, alpha |
| 1 | OKX | spot, futures |
| 1 | Bybit | spot, futures (linear), alpha |
| 2 | CoinEx, LBank, Ourbit, Bitunix | spot, futures |
| Local | Tabdeal | spot, futures |
| Local | Bitpin | spot |
| Local | Wallex | spot, convert |
| Local | Nobitex | spot |

Binance spot is read from `data-api.binance.vision` because `api.binance.com` returns 451 from some regions. Futures fall back from the vision host to `www.binance.com/fapi`. Alpha comes from the public Binance token list (`listingTime`, `volume24h`).

Bybit spot and linear use `v5/market/instruments-info` (`launchTime`) plus tickers (`turnover24h`). Bybit Alpha's documented list is signed: set `BYBIT_API_KEY` and `BYBIT_API_SECRET` and the collector calls `POST /v5/alpha/trade/biz-token-list` and the price list for `vol24h`. Public Alpha URLs are tried first.

Wallex convert is `GET https://api.wallex.ir/v1/otc/markets`. Nobitex, Bitpin, and Tabdeal were probed for a separate convert catalog (`/otc/markets`, `/convert/pairs`, `/swap/markets`). Those paths 404, so the run records a skip instead of inventing a book. Their spot markets are still collected. Tabdeal's public futures `exchangeInfo` is included.

## What a row means

For each `(exchange, market, base)` the database keeps `first_seen` and `last_seen`. The listing date shown in the table is the exchange date when the API provides one (`onboardDate`, `listTime`, `launchTime`, `listingTime`, `createTime`), otherwise `first_seen`.

Multiplier tickers map onto the underlying token before rows are grouped. `1000PEPE`, `1K_SHIB`, `1M_PEPE`, and `100K_FLOKI` become PEPE, SHIB, PEPE, and FLOKI. Names that only look numeric, such as `1INCH` and `0G`, stay as they are. The map lives in `collector/aliases.py`.

24h quote volume is converted to USD. USDT and other stables count as one dollar. IRT and TMN use the Wallex USDT-TMN price when it is available, otherwise the Nobitex USDT-RLS rate divided by 10. RLS and IRR use the Nobitex USDT-RLS rate. Other quotes use the Binance vision USDT price (OKX if Binance is down). A quote with no price is stored and left as a blank volume.

A source that fails does not move `last_seen`. The site treats a market as listed when its `last_seen` equals the newest `last_seen` for that exchange and market, so a geo-block keeps yesterday's column instead of marking every token delisted.

## Local setup

Postgres 14 or newer. The collector reads `DATABASE_URL` from the environment, then `.env.local`, then `.env`.

```bash
python3 -m pip install -r collector/requirements.txt
cp .env.example .env.local
# edit DATABASE_URL

# optional: load the attached sample (about 14.7k rows) before the first live run
python3 collector/collect.py --seed data/tokens.csv

python3 collector/collect.py
npm install
npm run dev
```

The dev server defaults to port 3000. This repo's local demo uses port 43123:

```bash
npx next dev --hostname 0.0.0.0 --port 43123
```

Tests:

```bash
python3 collector/test_normalize.py
npx tsx --test lib/filter.test.ts
```

## Hosted database

Create a Postgres database (Neon works) and copy the connection string. Use the pooled host for the website and either the pooled or direct host for the collector. If the host requires TLS, the URL should include `sslmode=require`.

Set that string as `DATABASE_URL` in Vercel and as a GitHub Actions secret of the same name.

## Vercel

The Next.js app is the repository root. Import the repo in Vercel, leave the root directory as `.`, and set:

- `DATABASE_URL`

No other build setting is required. The collector does not run on Vercel.

## GitHub Actions

`.github/workflows/collect.yml` runs every day at 04:20 UTC and can be started with `workflow_dispatch`.

Repository secrets:

- `DATABASE_URL` (required)
- `BYBIT_API_KEY` and `BYBIT_API_SECRET` (optional, for Bybit Alpha)

GitHub-hosted runners are outside Iran, so Bybit spot and linear and a full CoinEx ticker are expected to work there. Iranian exchanges sometimes refuse foreign IPs. Either way the job exits 0 when at least one source succeeds. It exits 1 only when every source fails or Postgres cannot be reached. Per-source errors are stored on the run and shown on the site.

## Using the site

The table has one column group per exchange. A cell shows USD volume and the listing date, or a dash when the token is not on that market. Sort by newest listing, highest volume, or ticker.

The filter builder adds conditions that all have to match:

- Listed on an exchange, optionally one market
- Not listed on an exchange or market
- 24h USD volume on an exchange or market above a number

Two saved examples:

1. Listed on Binance Alpha, volume above $100k on LBank and on Ourbit, not listed on Nobitex. This matches the sample snapshot.
2. Listed on Binance Alpha and Bybit Alpha, volume above $100k on CoinEx and on LBank, not listed on Nobitex. Bybit Alpha stays empty until an API key is set, and CoinEx turnover is often zero from an Iran-region host.

Named filters are stored in the browser. Export CSV downloads the rows that match the current filter and sort, not only the visible page. A link with `?q=` restores the same conditions, for example:

```text
/?q=listed:Binance:alpha,vol:LBank::100000,vol:Ourbit::100000,not:Nobitex:
```
