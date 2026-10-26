# Nobitex Alpha listing checklist

## User story

As the PM of Alpha, I want each selected token expanded to one row per network and contract, with the fields Nobitex Alpha asks for and a check that the contract actually trades on a DEX, so I can add each pair without guessing a name, a decimal, or a market.

The selection is the one the desk already stores (`sel=<id>`). This feature does not create a second kind of selection.

## Acceptance criteria

- `/alpha?sel=<id>` lists every `(token, network, contract)` row for that selection. A token with no `token_contracts` row still appears once, with the network and contract blank, so it is not dropped.
- Ambiguous contracts stay in the table and are flagged `ambiguous_contract`. They are not hidden and they are not treated as confirmed.
- Each row runs three checks: token info, a DEX route on that chain and contract, and DexScreener on that chain and contract. The table shows pass, warn, fail, or unchecked for each check, plus the time the row was checked.
- Token info covers the contract, network, cached on-chain decimals, on-chain `name()` / `symbol()` where a reader exists, the Persian name and Persian symbol, and the logo from the logo export (CDN path, fetched PNG, missing, or not checked yet).
- Persian name and symbol come only from Iranian exchange catalogs. The source exchange is recorded. When none of them has a Persian name, `fa_name` and `fa_symbol` are blank and `fa_source` is `none`. A transliteration is not written into either column, and there is no suggested-name column: a letter mapping would be an invented value.
- DEX checks Rango and KyberSwap for that contract. DexScreener is filtered to that chain. A source that does not answer stays blank and the reason is stored. Nothing is filled in from another chain or from a guess.
- CSV download has the columns below. Extra columns may follow them. Unchecked rows are included, with blanks.
- The desk runs the checks in batches that finish inside 60 seconds. Results are cached with `checked_at`. A row older than 12 hours is checked again. There is no new cron.

## Design

### Rows

`token_contracts` is grouped by `(canonical, chain, contract_address)`. `ambiguous` is true when any source flagged that pair. Decimals come from `contract_decimals` (see `docs/features/logo-export.md`). The checklist calls the same decimals reader for the batch when the value is still missing, and still leaves it blank when the chain cannot be read.

The desk symbol is the canonical (`TRUMP`). `name` in the CSV is the on-chain name. `onchain_symbol` is extra, after the required columns. A non-empty on-chain symbol that differs from the canonical, ignoring case, sets `symbol_mismatch`. Names are shown side by side and are not fuzzy-matched.

### Persian names

Catalogs, in the order that wins when more than one has a Persian name:

| Exchange | Endpoint | What is Persian | What is the ticker |
| --- | --- | --- | --- |
| Nobitex | `GET https://apiv2.nobitex.ir/v2/options` | Nothing in the public payload. `coins[].name` and `stdName` are English (`Bitcoin`, `Tether`). | `coin` is the Latin ticker. |
| Wallex | `GET https://api.wallex.ir/v1/currencies` | `name` (`بیت کوین`). `name_en` is English. | `key` is Latin (`BTC`). |
| Bitpin | `GET https://api.bitpin.ir/v4/mkt/currencies/` | `title_fa`. `title` is English. | `code` is Latin (`BTC`). |
| Tabdeal | `GET https://api1.tabdeal.org/r/api/v1/exchangeInfo` | No Persian field. Currency paths tried for `name_fa` 404. | `baseAsset` is Latin. |

A value counts as Persian only when it contains an Arabic-script letter. Nobitex’s English `name` is stored as the exchange’s English name for display and is never copied into `fa_name`. No catalog publishes a Persian ticker, so `fa_symbol` stays blank even when `fa_name` is filled, and `fa_source` names the exchange that supplied the name. Match is the canonical against the catalog ticker, case-insensitive, with no fuzzy rename.

The catalog is cached in `fa_catalog` for 24 hours. A failed fetch leaves the previous catalog in place and records `fa_catalog:` on the rows checked in that batch. `fa_source=none` means the catalog was read and no Persian name matched.

### On-chain name and symbol

Where a call exists, the checklist reads it and does not invent a substitute:

- EVM (`name()` `0x06fdde03`, `symbol()` `0x95d89b41`) on the same public RPCs as decimals. The result may be an ABI string or a `bytes32`.
- Tron `name()` and `symbol()` via `triggerconstantcontract`.
- Sui GraphQL `coinMetadata` (`name`, `symbol`).
- Aptos coin or fungible-asset metadata.
- TON `tonapi.io` jetton metadata.

A Solana mint account has no `name()` or `symbol()`. The checklist does not read Metaplex metadata and does not copy DexScreener’s name into this column. The note is `solana mint has no name() or symbol()`. Other chains with no reader get `no on-chain name()/symbol() reader for this chain`.

### Logo

The logo is the canonical’s logo, repeated on every network row. `on_cdn` uses `data/cdn_logos.csv`. `found` and `missing` use `logo_assets` from Find logos. `unchecked` means Find logos has not run and the symbol is not in the inventory. This page does not download artwork.

### Rango

Documented test key `c6381a79-2817-4602-83bf-6a641a409e32` on `https://public-api.rango.exchange` (their public test host, not `api.rango.exchange`). `RANGO_API_KEY` and `RANGO_API_BASE` override those when a private key is set. The test key is rate-limited and is not a production key.

`GET /basic/meta` is cached in `rango_tokens` for 12 hours. A token is supported when that chain’s Rango blockchain id contains the contract (native rows match the empty address). `GET /basic/quote` then asks for a route of 1 whole token to USDT on the same chain, or to the native token when this row is that USDT or USDT is absent. `resultType` `OK` or `HIGH_IMPACT` is a route. `NO_ROUTE` is no. A Cloudflare block, HTTP error, or missing meta leaves both cells blank and stores the reason. Supported `no` does not also pretend a quote was asked: `rango_route` stays blank.

### KyberSwap

`GET https://aggregator-api.kyberswap.com/{chain}/api/v1/routes` with `tokenIn`, `tokenOut`, and `amountIn`. No API key. Header `x-client-id: listing-desk`.

Chains whose router answered (HTTP 400 on a fake token, rather than HTTP 404): Ethereum, BSC, Base, Arbitrum, Polygon, Optimism, Avalanche, Linea, Sonic, HyperEVM. Solana, Tron, TON, Sui, Aptos, Scroll, zkSync, Fantom, Blast, Mantle, and Gnosis returned 404 and are recorded as `kyber has no public route API for this chain`.

`tokenOut` is USDT on Ethereum, BSC, Base, Arbitrum, Polygon, Optimism, Avalanche, and Linea. The amount is one whole token, then scaled to about $1,000 using Kyber’s `amountInUsd`, then quoted again. A first quote already between $500 and $2,000 is the $1,000 quote. `kyber_impact_1k` is `(amountInUsd - amountOutUsd) / amountInUsd` as a percent with two decimals, from that $1,000 quote only. `kyber_dexes` is the `exchange` names on the route, in order, separated by `|`. Sonic and HyperEVM have a router but no USDT address is hardcoded, so the quote is skipped with that reason rather than a guessed token. A missing decimal skips the quote for the same reason. A native row is not quoted.

### DexScreener

`GET https://api.dexscreener.com/latest/dex/tokens/{address}`, then keep pairs whose `chainId` is the mapped chain and whose base or quote token is this contract. `tokens/v1/{chainId}/{address}` returned a single pair for the TRUMP mint while `latest` returned 30, which is their published cap, so the checklist uses `latest`. A response of 30 pairs sets `dexscreener_capped`. Pair count, top pair URL, top DEX, liquidity USD, 24h volume USD, and pair created date (`YYYY-MM-DD` from `pairCreatedAt`) come from that filtered list. The top pair is the highest `liquidity.usd`. Zero pairs is a real no. An unmapped chain or an HTTP error stays blank.

Chain ids used when DexScreener documents them: `ethereum`, `bsc`, `base`, `arbitrum`, `polygon`, `optimism`, `avalanche`, `solana`, `tron`, `ton`, `sui`, `aptos`, `hyperevm`, `linea`, `scroll`, `zksync`, `fantom`, `blast`, `mantle`, `sonic`, `gnosis`.

### Badges

Unchecked until `checked_at` is set.

- Token info fails on `symbol_mismatch` or `logo_missing`. It warns on an ambiguous contract, a missing Persian name, unread decimals, an unread name, a missing contract, a logo that is still unchecked, or a logo status of `ambiguous`. Otherwise it passes.
- DEX passes when Rango or Kyber found a route. It fails when both answered `no`. It warns when a route was not found and at least one source was blank.
- DexScreener passes when the pair count is greater than zero. It fails on zero. It warns when the count is blank.

### Cache and the 60 second limit

`alpha_checks` stores one row per `(canonical, chain, contract_address)` with the three checks and `checked_at`. `POST /api/alpha/check` handles up to 4 rows and stops around 45 seconds, leaving the rest pending. The page loops until `pending` is zero. `reset: true` clears `checked_at` for the selection and then checks a batch, which is the recheck control.

`GET /api/alpha/checklist?sel=` only reads the database and the CDN inventory. `GET /api/alpha/export?sel=` returns the CSV. Both call `ensureSchema` so the new tables exist on the first request after a deploy.

### CSV

Required columns, in order:

`symbol,name,fa_name,fa_symbol,fa_source,network,contract_address,decimals,logo_path,logo_status,rango_supported,rango_route,kyber_route,kyber_impact_1k,kyber_dexes,dexscreener_pairs,dexscreener_top_pair_url,dexscreener_liquidity_usd,dexscreener_volume_24h_usd,dexscreener_pair_created,flags`

Then `onchain_symbol`, `exchange_name`, `checked_at`.

`rango_supported`, `rango_route`, and `kyber_route` are `yes`, `no`, or empty. Empty means that source was not answered, not that the answer was no.

### Desk

The selection bar links to `/alpha?sel=<id>`. The page has its own empty state when `sel` is missing, a loading state, an error state, Run checks, Recheck, and Download CSV. Links from a row go to the chain explorer, DexScreener’s token page, the Kyber swap page for that chain, and the Rango app. Rango does not document a stable per-token URL that this desk verified, so that link is the app home.
