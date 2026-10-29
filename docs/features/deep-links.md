# Deep links

## User story

As the PM reviewing a cell, I want that cell to open the exchange’s own trading page for the same market, so I can check the live book without searching the venue.

## Acceptance criteria

- Every exchange and market that has a verified trading URL gets a “Trade” link on the desk cell and on the token page.
- URL patterns live in one map, `lib/links.ts`. The helper is `marketUrl(exchange, market, { base, quote, chain, contract })`.
- Binance Alpha links only when a contract and a known chain slug exist (`/en/alpha/{slug}/{contract}`). Without a contract the cell has no Alpha link.
- Links open in a new tab.
- Patterns that did not return a real trading page are omitted rather than pointed at a 404. Those gaps are listed below.

## Verified patterns

Checked with GET and a browser user agent on 18 Oct 2026. “Stay” means the final URL is the pattern. Binance responds 202 for the Alpha shell; the path is the one the product uses.

| Exchange | Market | Pattern | Result |
| --- | --- | --- | --- |
| Binance | spot | `https://www.binance.com/en/trade/{BASE}_{QUOTE}` | 202, stays |
| Binance | futures | `https://www.binance.com/en/futures/{BASE}{QUOTE}` | 202, stays |
| Binance | alpha | `https://www.binance.com/en/alpha/{slug}/{contract}` | 202 for `bsc`, `eth`, `base`, `sol`, `arb`, `trx`, `sui` |
| OKX | spot | `https://www.okx.com/trade-spot/{base}-{quote}` | 200 |
| OKX | futures | `https://www.okx.com/trade-swap/{base}-{quote}-swap` | 200 |
| Bybit | spot | `https://www.bybit.com/trade/spot/{BASE}/{QUOTE}` | 200, stays |
| Bybit | futures | `https://www.bybit.com/trade/usdt/{BASE}{QUOTE}` | official path; this host is 301’d to the homepage (geo) |
| CoinEx | spot | `https://www.coinex.com/en/exchange/{base}-{quote}` | 200 |
| CoinEx | futures | `https://www.coinex.com/en/futures/{base}-{quote}` | 200 |
| LBank | spot | `https://www.lbank.com/trade/{base}_{quote}` | 200 |
| LBank | futures | `https://www.lbank.com/futures/{basequote}` | 200 |
| Ourbit | spot | `https://www.ourbit.com/exchange/{BASE}{QUOTE}` | 200 |
| Ourbit | futures | `https://futures.ourbit.com/exchange/{BASE}{QUOTE}` | 200 |
| Bitunix | spot | `https://www.bitunix.com/spot-trade/{BASE}{QUOTE}` | 200 |
| Bitunix | futures | `https://www.bitunix.com/contract-trade/{BASE}{QUOTE}` | 200 |
| Nobitex | spot | `https://nobitex.ir/panel/trade/{BASE}{QUOTE}` | 200 for `BTCIRT`, `BTCRLS`, `BTCUSDT` |
| Nobitex | margin | `https://nobitex.ir/margin` | 200 product page. Per-market `/panel/margin/` redirects to login. |
| Wallex | spot | `https://wallex.ir/app/trade/{BASE}{QUOTE}` | 200 for `USDTTMN` |
| Bitpin | spot | `https://bitpin.ir/trade/{BASE}_{QUOTE}/?side=buy` | 200 |
| Bitpin | margin | `https://bitpin.ir/trade/{BASE}_{QUOTE}/margin/` | 200, path kept |
| Bitpin | convert | `https://bitpin.ir/otc/buy/{BASE}_{QUOTE}/` | 200 |
| Tabdeal | spot | `https://tabdeal.org/panel/trade/{BASE}_{QUOTE}` | 200 |
| Tabdeal | futures | `https://tabdeal.org/panel/futures/{BASE}{QUOTE}` | 200. This is اهرم حرفه‌ای, not margin. |
| Tabdeal | alpha | `https://tabdeal.org/tdex` | 200. One Tdex page, not one URL per token. |
| Tabdeal | margin | `https://tabdeal.org/margin` | 200. One اهرم کلاسیک page, not one URL per pair. |
| Tabdeal | convert | `https://tabdeal.org/swap` | 200. One خرید آسان page. |

Quote defaults: USDT on international books, TMN on Wallex, IRT on Bitpin and Tabdeal spot, RLS on Nobitex when the cell has no quote. The cell’s own quote wins when the collector stored one.

Alpha slugs: Ethereum `eth`, BSC `bsc`, Base `base`, Solana `sol`, Arbitrum `arb`, Tron `trx`, Sui `sui`.

## Gaps

- Bybit Alpha has no verified per-token URL. `https://www.bybit.com/en/alpha` redirects to the homepage from this host.
- Bybit linear’s official URL is still emitted. Viewers in a region Bybit blocks will land on the homepage.
- Wallex convert has no separate page. `/app/convert`, `/app/otc`, and `/otc/{symbol}` 404. The convert cell is not linked.
- Wallex margin has no verified page. `/app/trade/.../margin`, `/app/margin-trade/`, and `/margin` 404. The spot URL with `?market=margin` stays 200 and is not linked.
- OKX, CoinEx, LBank, Ourbit, Bitunix, Nobitex, and Bitpin have no Alpha market on this desk. Tabdeal Alpha is Tdex and links to the product page above.
