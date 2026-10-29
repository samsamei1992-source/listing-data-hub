# Overview page

## User story

As the PM of Alpha, I want one page that shows how many tokens each exchange lists on spot, futures, Alpha, and convert, how many of those listings are new, and when each source last collected successfully, so I can see coverage before I open the desk.

## Acceptance criteria

- `/overview` renders a matrix. Rows are the exchanges already on the desk, in the same order. Columns are spot, futures, margin, alpha, and convert. Margin is leveraged spot (تعهدی), not perpetual futures.
- Each exchange row shows the count of distinct active assets across all its markets. A token on several markets counts once. The header shows that same distinct count across every exchange.
- Each occupied cell shows the count of distinct canonical tokens whose `last_seen` equals the newest `last_seen` for that exchange and market (the same “listed” rule as the desk).
- Each cell also shows how many of those tokens have a display listing date in the last 7 days and the last 30 days. The display date is the exchange date when one exists, otherwise `first_seen`.
- Each cell shows the last successful collect time for the listing source that fills it, read from `source_results` joined to `runs` where `status = ok` and `kind` is `collect` or `seed`. CoinEx, LBank, Ourbit, and Bitunix each have one source for spot and futures, so those two cells share a timestamp.
- A cell with a count links to `/?q=listed:{Exchange}:{market}`. An exchange that does not offer a market shows an empty cell and no link.
- The page has loading, error, and empty states. The empty state appears when `instruments` has no rows.
- The matrix uses the existing paper theme, Fraunces headings, and horizontal scroll on a narrow screen.

## Design

### Data model

No new tables. The API `GET /api/overview` aggregates `instruments` and `presence` and reads the latest ok `source_results` row per source name.

### UI

```text
        spot     futures    margin      alpha        convert
Binance 412 · 3/18    280 · 1/9     90 · 4/12        —
        collected …   collected …   collected …
```

The two small numbers are new in 7 days and new in 30 days. The whole cell is the link.

### Data sources

Listing snapshots already stored by `/api/cron`. Network enrichment runs are ignored here so a contracts job cannot look like a fresh listing collect.
