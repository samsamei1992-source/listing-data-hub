# Listing score

The board's score column is an estimate, labeled that way in the UI. It is not a forecast and it does not fill in missing data. Each part is shown on hover. The total is the rounded sum, clamped to 0–100.

Weights live in `lib/listing-score.ts`.

## Volume (40)

`log10(volume + 1) / log10(1_000_000_000)`, capped at 1, times 40. Volume is the token's summed 24h USD already on the row. When every market omitted volume, this part is 0 and the note says there is no 24h volume. Zero is a real reading and scores at the bottom of the scale.

## Venue coverage (35)

Each exchange with any active market counts once. Tier 1 (Binance, OKX, Bybit, Coinbase) weighs 3, tier 2 (CoinEx, LBank, Ourbit, Bitunix) weighs 2, Iranian (Nobitex, Wallex, Tabdeal, Bitpin) weighs 1. The maximum is 4×3 + 4×2 + 4×1 = 24. Points are `weighted / 24 × 35`. An exchange outside those twelve does not add coverage.

## Momentum (25)

From `v3.listing_daily`, summed across the token's listings. The last 7 stored days are compared with the 7 days before them:

`(recent − prior) / prior` when prior is above 0. Prior of 0 and a positive recent week is +100%. Both windows at 0 is flat.

The ratio is clamped to −100%…+100%, then mapped from 0 to 25 points (flat is 12.5, a doubled week is 25, a halved week is 0). A day with no `listing_daily` row is missing, not zero. If either window has no stored days, momentum is 0 and the note says there is no prior week.

## Penalties

Applied only when the flag is true. A missing check is not a penalty.

| Flag | Points | Source |
| --- | --- | --- |
| Delisting announced | −15 | Active `listing.delist_announcement_id`, or an `announcement` with category `delisting` linked to the asset |
| Single venue | −10 | Exactly one of the twelve exchanges has an active market |
| Thin DEX | −10 | The best latest `dex_check.liquidity_usd` for the asset is under $50,000. No liquidity reading means no penalty |
| Open review | −5 | An open `review_item` whose payload `canonical` or `symbol` is this ticker |

## What the column does not do

It does not invent a name, a logo, a listing date, or a liquidity number. The sparkline next to it is the last 7 days of the same `listing_daily` sum, with a gap where a day was not stored. Competitor lag ("Wallex listed 12 days before Nobitex") is the earliest Iranian listing date strictly before Nobitex's earliest date. No Nobitex date, or no earlier Iranian date, shows a dash.
