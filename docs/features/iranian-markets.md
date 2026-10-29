# Iranian margin, convert, and Tdex

## User story

As the PM deciding what Alpha should list, I want margin (تعهدی, leveraged spot borrowing) kept separate from perpetual futures, and I want the Iranian margin, Bitpin convert, and Tabdeal Tdex books in the same desk as the other markets.

## Acceptance criteria

- `margin` is its own market. It is never stored, filtered, or counted as `futures`.
- The overview matrix has a Margin column, subtitled تعهدی. Cells still link to `/?q=listed:{Exchange}:{market}`, including `listed:Wallex:margin`.
- Wallex, Bitpin, and Nobitex margin catalogs are collected from the public endpoints below, with max leverage when the payload has it.
- Bitpin convert is collected as market `convert` from the public OTC market list.
- Tabdeal Tdex is collected as market `alpha` and labeled Tdex / تی‌دکس in the UI.
- The existing Tabdeal `fapi` source stays `futures`. Tabdeal’s own docs title that endpoint اهرم حرفه‌ای. The UI subtitles that column اهرم حرفه‌ای.
- Tabdeal اهرم کلاسیک is market `margin`, subtitled اهرم کلاسیک. Tabdeal خرید آسان is market `convert`, subtitled خرید آسان.
- These calls stay inside the existing listing cron. Each is one public GET, run in parallel with the other sources, under the same 60 second cap.

## Design

### Data model

No new market enum table. `instruments.market` is already text. New rows use `margin`, `convert`, or `alpha`.

`instruments.max_leverage` (nullable double) stores the venue’s published maximum. The desk shows it as `5×` on the cell. Volume stays null when the catalog has no usable turnover.

### UI

Desk column headers:

| Exchange | Market | Label |
| --- | --- | --- |
| Wallex, Bitpin, Nobitex | margin | margin · تعهدی |
| Tabdeal | futures | futures · اهرم حرفه‌ای |
| Tabdeal | alpha | Tdex · تی‌دکس |
| Tabdeal | margin | margin · اهرم کلاسیک |
| Tabdeal | convert | convert · خرید آسان |

Overview column order: spot, futures, margin, alpha, convert. The Margin header carries تعهدی. The Tabdeal futures and Tdex cells repeat their product name.

### Endpoints

| Product | Method and URL | What it returns |
| --- | --- | --- |
| Nobitex تعهدی | `GET https://apiv2.nobitex.ir/margin/markets/list` | Market map. `srcCurrency`, `dstCurrency`, `maxLeverage`. No volume. |
| Wallex تعهدی | `GET https://api.wallex.ir/margin-trade/v1/public/markets` | `symbol`, `base`, `quote`, `max_risk_coef` (the credit ratio used as leverage). No volume. |
| Bitpin تعهدی | `GET https://api.bitpin.ir/v1/mrg/margin/markets/` | `market.code`, `max_leverage`, `state`. Rows with `state` other than `global_active` are skipped. No volume. |
| Bitpin convert | `GET https://api.bitpin.ir/v5/mkt/markets/?limit=2000` | Markets with `otc_tradable`. Quote turnover is `order_book_info.value` when present. `volume_24h` is present but not used: for BTC/IRT it implies an impossible base turnover. |
| Tabdeal Tdex | `GET https://api1.tabdeal.org/r/swap/dex_swap_prices/` | Keys are the base assets ETH, BNB, and S. Each entry is one token. Inactive pairs are skipped. No volume. |
| Tabdeal اهرم حرفه‌ای | `GET https://api1.tabdeal.org/r/fapi/v1/exchangeInfo` | Already collected. USDT pairs, no expiry, Binance-futures shape. Stays `futures`. |
| Tabdeal اهرم کلاسیک | `GET https://api-web.tabdeal.org/margin/isolated-margin-config/` | The swap page's sibling call `fetchIsolatedMarginConfig`. `pair.symbol`, base and quote currencies, `leverage`. No volume. |
| Tabdeal خرید آسان | `GET https://api-web.tabdeal.org/swap/currencies/v2/` | `fetchSwapCurrenciesInfo`. A coin against IRT or USDT when `pairs_as_dict` allows that quote to pay for the coin. Forbidden destinations are skipped. No volume. |

### Deep links

| Cell | URL | Check |
| --- | --- | --- |
| Bitpin margin | `https://bitpin.ir/trade/{BASE}_{QUOTE}/margin/` | 200, path kept |
| Bitpin convert | `https://bitpin.ir/otc/buy/{BASE}_{QUOTE}/` | 200 |
| Nobitex margin | `https://nobitex.ir/margin` | 200 product page. Per-market `/panel/margin/` redirects to login. |
| Tabdeal Tdex | `https://tabdeal.org/tdex` | 200. One page for the product, not one URL per token. |
| Tabdeal futures | `https://tabdeal.org/panel/futures/{BASE}{QUOTE}` | Already verified. |
| Wallex margin | none | `/app/trade/.../margin`, `/app/margin-trade/`, and `/margin` 404. The spot URL with `?market=margin` stays 200 and is not treated as a margin page. |

### Not collected

`GET https://api1.tabdeal.org/api/v1/margin/allAssets` is a signed account call (`TRADE`), not the market list. اهرم آسان (`/special_leverage/markets/`, `/special-margin/currencies/`) is a different product from اهرم کلاسیک and is not stored as margin.
