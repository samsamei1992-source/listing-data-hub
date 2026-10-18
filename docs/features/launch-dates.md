# Launch date per market

## User story

As the PM comparing a token across venues, I want the listing date on each exchange and market, labeled as the exchange’s own date or as the day the tracker first saw it, so I do not treat a tracker gap as an official launch.

## Acceptance criteria

- Every desk cell and the token page show one date per exchange and market, not a single date for the token.
- The date is `exchange_listing_date` when the collector stored one. The label is “exchange”. Otherwise the date is `first_seen` and the label is “first seen”.
- Bybit spot and linear already persist `launchTime` as `exchange_listing_date` when `api.bybit.com` or `api.bytick.com` answers. No second Bybit call is added. If Bybit is geo-blocked, the cell stays on `first_seen` and is labeled that way.
- The filter “Listed on X within N days” matches tokens whose display date on that exchange (and optional market) is within N UTC days, inclusive. The URL form is `within:{Exchange}:{market}:{days}`. An empty market means any market on that exchange.
- Sort “Listing date on filter” orders by the display date of the first listed or listed-within condition. Newest, volume, and name sorts stay as they are.
- CSV export adds the date source next to each market’s date.
- Existing `listed:`, `not:`, and `vol:` query strings parse unchanged.

## Design

### Data model

No new columns. `presence.exchange_listing_date` and `presence.first_seen` are both returned. The board used to take `MIN(COALESCE(exchange_listing_date, first_seen))`, which erased the distinction. The API now returns both, and the display date is chosen in application code: exchange date if any base on that market has one, else the earliest `first_seen`.

### UI

Under the USD volume in a cell: `9 Oct 2026 · exchange` or `9 Oct 2026 · first seen`. The token page repeats the same pair in a row per market, with the trade link from the deep-link feature.

### Data sources

Exchange dates already collected: Binance `listTime` / Alpha `listingTime`, OKX instrument lists, Bybit `launchTime`, and the other sources that publish `createTime` or an equivalent. Markets that publish no date stay on `first_seen`.
