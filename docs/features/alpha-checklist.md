# Nobitex Alpha listing checklist

## User story

As the PM of Alpha, I want each selected token expanded to one row per network and contract, with the fields Nobitex Alpha asks for and a check that the contract actually trades on a DEX, so I can add each pair without guessing a name, a decimal, or a market.

The selection is the one the desk already stores (`sel=<id>`). This feature does not create a second kind of selection.

## Acceptance criteria

- `/alpha?sel=<id>` lists every `(token, network, contract)` row for that selection. A token with no `token_contracts` row still appears once, with the network and contract blank, so it is not dropped.
- Ambiguous contracts stay in the table and are flagged `ambiguous_contract`. They are not hidden and they are not treated as confirmed.
- Each row runs three checks: token info, a DEX route on that chain and contract, and DexScreener on that chain and contract. The table shows pass, warn, fail, or unchecked for each check, plus the time the row was checked.
- Token info covers the contract, network, cached on-chain decimals, on-chain `name()` / `symbol()` where a reader exists, the Persian name and Persian symbol, and the logo from the logo export (CDN path, fetched PNG, missing, or not checked yet).
- Every row has a Persian name and a Persian symbol. A real catalog value wins, and `fa_source` is `nobitex`, `wallex`, `bitpin`, or `tabdeal`. When no catalog lists that ticker, the name is generated in the same style and `fa_source` is `generated`. `fa_symbol` is the Persian reading of the Latin ticker, with `fa_symbol_source=generated`, unless a catalog actually publishes a Persian ticker (none does today). The table badges the source of each.
- DEX checks Rango and KyberSwap for that contract. DexScreener is filtered to that chain. A source that does not answer stays blank and the reason is stored. Nothing is filled in from another chain or from a guess.
- Download batch folder is the only download. It is the folder `listing-cli` reads with `--batch`: `tokens.csv`, `settings.yaml`, and `logos/`. Anything that would make the CLI refuse the folder is refused on the desk first, with one reason per row.
- The desk runs the checks in batches that finish inside 60 seconds. Results are cached with `checked_at`. A row older than 12 hours is checked again. There is no new cron.

## Design

### Rows

`token_contracts` is grouped by `(canonical, chain, contract_address)`. `ambiguous` is true when any source flagged that pair. Decimals come from `contract_decimals` (see `docs/features/logo-export.md`). The checklist calls the same decimals reader for the batch when the value is still missing, and still leaves it blank when the chain cannot be read.

The desk symbol is the canonical (`TRUMP`). `name` in the CSV is the on-chain name. `onchain_symbol` is extra, after the required columns. A non-empty on-chain symbol that differs from the canonical, ignoring case, sets `symbol_mismatch`. Names are shown side by side and are not fuzzy-matched.

### Persian names

Catalogs, in the order that wins when more than one has a Persian name. The same pairs are committed in `data/fa_names_reference.csv` (`source`, `symbol`, `en_name`, `fa_name`, `fa_symbol`). `fa_symbol` is empty on every reference row: that column records the search, not a value we found.

| Exchange | Endpoint | Rows | What is Persian | Ticker field |
| --- | --- | --- | --- | --- |
| Nobitex | `GET https://content.nobitex.ir/api/currencies?pagination[pageSize]=500` | 441 | `faName` (`بیت‌کوین`, with ZWNJ). `name` is English. | `symbol` is Latin. `altSymbol` is a Latin alias (`1k_shib` → `shib`, `rls` → `irt`). It is never Persian. `altName` is a second name on one row (`طلای دیجیتال`), not a ticker. |
| Wallex | `GET https://api.wallex.ir/v1/currencies` | 265 | `name`. `name_en` is English. | `key` is Latin (`BTC`). |
| Bitpin | `GET https://api.bitpin.ir/v4/mkt/currencies/` | 763 | `title_fa`. `title` is English. | `code` is Latin. |
| Tabdeal | `GET https://api-web.tabdeal.org/treasury/currencies/static/` | 612 | `representation_name` (same string as `name_fa` on `GET /swap/currencies/v2/`). | The object key / `symbol` is Latin. `additional_names` is a search alias on 6 rows, not a ticker. |

Nobitex `GET https://apiv2.nobitex.ir/v2/options` is English only (`coins[].name`). Tabdeal `exchangeInfo` is Latin only. The Persian names are on the content and treasury endpoints above. Fiat rows (`IRT`, `TMN`, `RLS`) are not in the reference file. A value counts as Persian only when it contains an Arabic-script letter.

The live catalog is cached in `fa_catalog` for 24 hours. A failed fetch leaves the previous catalog in place. A reference row fills an exchange the cache does not have yet, and the same order applies across the cache and the file. A ticker in neither is generated.

Match is the canonical against the catalog ticker, case-insensitive, with no fuzzy rename.

#### Rules read off the reference set

Names are a phonetic reading of the English project name, not a translation. Bitcoin is `بیت‌کوین`, not a Persian word for the asset. A few index and commodity products are real translations (`طلا`, `شاخص فناوری`, `نفت تگزاس`). The generator does not copy those; it transliterates.

- Latin digits become Persian digits (`۰۱۲۳۴۵۶۷۸۹`). `48 Club Token` is `۴۸ کلاب توکن`. Inside a ticker, consecutive digits stay one number: `AI16Z` is `ای آی ۱۶ زد`, not `۱ ۶`.
- A leading `0` before letters is the word zero. `0G` is `زیروجی` (Bitpin) and `0x` is `زیرو ایکس`. It is not the digit `۰`.
- `1` as its own word, as in `1inch`, is `وان`. Longer numbers stay digits.
- Multiplier bundles keep the Latin prefix and transliterate the stem: Nobitex `1k_shib` is `1k_شیبا`, `100k_floki` is `100K_فلوکی`, `1b_babydoge` is `1B_بیبی دوج`. The prefix is copied as the symbol writes it.
- These words are transliterated and kept, not dropped and not translated: Token `توکن`, Coin `کوین`, Network `نتورک`, Protocol `پروتکل`, DAO `دائو`, Finance `فایننس`, Swap `سواپ`, Chain `چین`, Cash `کش`, Gold `گلد`, Wallet `ولت`. AI as a word is spelled `ای آی`. Nobitex keeps Token on 12 of 13 names; the miss is `Measurable Data Token` → `مژربل دیتا`. Bitpin and Tabdeal drop Token more often when the rest of the name already identifies the coin. The generator keeps the word.
- One English word that ends in coin, swap, link, cash, or house is joined with ZWNJ, which is Nobitex’s compound style: `بیت‌کوین`, `دوج‌کوین`, `یونی‌سواپ`, `چین‌لینک`, `تری‌هاوس`. Separate English words are separated with a space: `لیستا دائو`, `وان اینچ نتورک`. Bitpin often uses a space where Nobitex uses ZWNJ (`بیت کوین`). Folding ZWNJ to a space makes those the same name.
- A short all-caps token, or any short token with a digit, is spelled letter by letter with spaces. `API3` is `ای پی آی ۳` on Nobitex and Bitpin. `GMX` is `جی ام ایکس` on Bitpin, Wallex, and Tabdeal. Nobitex sometimes writes a final X as `اکس` (`جی‌ام‌اکس`). The generator always uses `ایکس`, which is the majority and the same letter name as the ticker spelling.
- Tokenized-stock boilerplate is dropped (`Tokenized`, `Stock`, `Inc`, `Ltd`, `Corp`, `PLC`, and the `bStock` / `xStock` markers). The parenthetical issuer `(Ondo)` is dropped. `Fan Token` and nicknames (`Peanut the Squirrel` → `پینات`, `RNDR` → `رندر توکن`) are not predictable; those stay in the reference and are used when the ticker is listed.
- The English project name is the input, not the ticker, when they differ. `ERA` / Caldera is `کالدرا`. `NIL` / Nillion is `نیلیون`. `LISTA` / Lista DAO is `لیستا دائو`.

The generator is `lib/alpha/fa-generate.ts`: those rules, a word lexicon learned by aligning reference names, and the reference row itself as an exception for that ticker. Hold out every symbol whose SHA-256 starts with a byte divisible by 5 (190 of 1,014 priority tickers). Train the lexicon on the other 824 and do not give the generator that ticker’s reference row. On that holdout the rules match the winning catalog string exactly 60/190 (31.6%), match after folding ZWNJ and yeh/kaf 70/190 (36.8%), and land within a 0.8 string similarity or that fold 133/190 (70.0%). The misses are translations (`شاخص فناوری`, `نفت تگزاس`), nicknames (`RNDR` → `رندر توکن`, `FEG` → `فگ`), and fan-token shortenings (`پورتو`), not a second orthography of the same reading.

#### fa_symbol

No exchange publishes a Persian ticker. Evidence: Nobitex `symbol` and `altSymbol` are Latin on all 442 currencies; Bitpin `code` is Latin on all 765; Wallex `key` is Latin on all 266; Tabdeal `symbol` is Latin on all 612, and `name_fa` equals `representation_name` on all 576 swap rows. The UIs show the Persian name beside the Latin ticker.

The derived symbol is the same letter-by-letter reading those UIs already use when the name *is* the ticker (`ای آی ۱۶ زد`, `ای پی آی ۳`, `جی ام ایکس`). Letters are spaced, digits in a row become one Persian number, a leading `0` is `زیرو`, and a `1k_` / `1m_` / `100k_` / `1b_` prefix stays Latin. `fa_symbol_source` is `generated` for every row until a catalog field actually contains Persian. A listed name does not copy into `fa_symbol`: `TRUMP` stays `تی آر یو ام پی` next to `ترامپ`.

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

The checklist uses the website's Main API at `https://api-edge.rango.exchange`: `GET /meta/compact` and `POST /routing/bests`. The website's public client key is the default in `lib/alpha/chains.ts`. `RANGO_API_KEY` and `RANGO_API_BASE` override it when provider access requires a private key or another compatible Main API host. The documented public test key does not work on the website host. Access-denied responses never grant eligibility.

Compact token metadata (`b` blockchain, `s` symbol, `a` address) is normalized and cached in `v3.rango_token` for 12 hours. Native addresses are stored as an empty string. Contract matching is case-insensitive only for EVM addresses; tokens are never matched across chains. Recheck forces a metadata refresh and bypasses the recent error backoff.

The Main API receives JSON asset objects and human-readable token amounts. A one-token discovery quote obtains contract-scoped USD prices; it cannot establish Alpha eligibility. Separate buy and sell requests are sized to $1,000 against the exported market's native quote (ETH on Ethereum/Base; BNB on BSC). Input amounts are floored to token precision, and each response must prove a notional between $999 and $1,001. Request amount, swap amounts, assets, and every intermediate chain must match. Only same-chain DEX/aggregator steps qualify; centralized and bridge routes are excluded. The best confirmed output is used when multiple routes answer.

Price impact is `(input USD - output USD) / input USD * 100`, matching the sign-reversed loss shown by Rango's [`getUsdInputFrom`, `getUsdOutputFrom`, and `getPercentageChange`](https://github.com/rango-exchange/rango-client/blob/next/widget/embedded/src/utils/swap.ts). Output-deducted fees are already included in the output; fee totals are shown separately. Both directions must be at most 3%, compared with exact decimal arithmetic before display rounding. A `HIGH_IMPACT` result blocks eligibility even when a route exists. The `slippage: 1.0` routing tolerance and exported market's `default_slippage_pct: 2.5` remain independent settings.

Versioned buy/sell evidence, actual notionals, USD values, fees, and individual provider timestamps are stored in `v3.dex_check.quote_details`. The additive migration runs through `ensureSchema`. Old one-token results require new checks. A newer DexScreener result cannot refresh Rango quote timestamps. Quotes expire after 15 minutes; both the shared readiness gate and direct ZIP construction reject missing, malformed, mismatched, expired, or high-impact evidence. Partial successful directions survive a timeout/rate limit and resume rather than restarting. Kyber stays supplemental and cannot substitute for Rango.

### Alpha networks and recommendation

`lib/alpha/policy.ts` maintains operational Alpha support: Ethereum, BSC, and Base. Solana, Avalanche, Arbitrum, and unconfigured networks remain visible with an unsupported reason, issue no new quote requests, and cannot win selection or export. Generic collector/router/CLI network support does not imply Alpha support.

Among verified supported contracts passing both quote checks and having positive observed liquidity, compare the higher of buy/sell price impact first, then pool liquidity, known total fees, 24-hour volume, and finally chain/address for a deterministic tie. The panel shows each alternative, buy/sell impact, liquidity, volume, fees, and rejection reasons. The audit script checks all supported candidates rather than stopping at the first liquid route.

An existing currency does not block Alpha readiness. The listing script reuses a matching existing currency and creates its missing market; a conflicting UCID remains an explicit error. Existing matching markets are skipped on reruns.

### KyberSwap

`GET https://aggregator-api.kyberswap.com/{chain}/api/v1/routes` with `tokenIn`, `tokenOut`, and `amountIn`. No API key. Header `x-client-id: listing-desk`.

Chains whose router answered (HTTP 400 on a fake token, rather than HTTP 404): Ethereum, BSC, Base, Arbitrum, Polygon, Optimism, Avalanche, Linea, Sonic, HyperEVM. Solana, Tron, TON, Sui, Aptos, Scroll, zkSync, Fantom, Blast, Mantle, and Gnosis returned 404 and are recorded as `kyber has no public route API for this chain`.

`tokenOut` is USDT on Ethereum, BSC, Base, Arbitrum, Polygon, Optimism, Avalanche, and Linea. The amount is one whole token, then scaled to about $1,000 using Kyber’s `amountInUsd`, then quoted again. A first quote already between $500 and $2,000 is the $1,000 quote. `kyber_impact_1k` is `(amountInUsd - amountOutUsd) / amountInUsd` as a percent with two decimals, from that $1,000 quote only. `kyber_dexes` is the `exchange` names on the route, in order, separated by `|`. Sonic and HyperEVM have a router but no USDT address is hardcoded, so the quote is skipped with that reason rather than a guessed token. A missing decimal skips the quote for the same reason. A native row is not quoted.

### DexScreener

`GET https://api.dexscreener.com/latest/dex/tokens/{address}`, then keep pairs whose `chainId` is the mapped chain and whose base or quote token is this contract. `tokens/v1/{chainId}/{address}` returned a single pair for the TRUMP mint while `latest` returned 30, which is their published cap, so the checklist uses `latest`. A response of 30 pairs sets `dexscreener_capped`. Pair count, top pair URL, top DEX, liquidity USD, 24h volume USD, and pair created date (`YYYY-MM-DD` from `pairCreatedAt`) come from that filtered list. The top pair is the highest `liquidity.usd`. Zero pairs is a real no. An unmapped chain or an HTTP error stays blank.

Chain ids used when DexScreener documents them: `ethereum`, `bsc`, `base`, `arbitrum`, `polygon`, `optimism`, `avalanche`, `solana`, `tron`, `ton`, `sui`, `aptos`, `hyperevm`, `linea`, `scroll`, `zksync`, `fantom`, `blast`, `mantle`, `sonic`, `gnosis`.

### Badges

Unchecked until `checked_at` is set.

- Token info fails on `symbol_mismatch` or `logo_missing`. It warns on an ambiguous contract, a Persian name that is still empty, unread decimals, an unread name, a missing contract, a logo that is still unchecked, or a logo status of `ambiguous`. A generated Persian name does not warn. Otherwise it passes.
- DEX passes only for supported Alpha markets with confirmed, fresh $1,000 Rango buy/sell quotes within the 3% limit. Unsupported networks, excessive impact, or a confirmed missing route fail; missing or expired evidence warns, even if Kyber found a route.
- DexScreener passes when the pair count is greater than zero. It fails on zero. It warns when the count is blank.

### Cache and the 60 second limit

`v3.dex_check` stores append-only provider readings per contract. `POST /api/alpha/check` handles up to 4 supported rows within a 30-second checking budget, leaving time for readiness assembly within the 60-second route limit. The page loops until `pending` is zero. `reset: true` records a recheck floor for the selection. Quote evidence has its own 15-minute freshness window; ordinary metadata and definitive source results retain their longer caches.

The browser sends one `cycleStartedAt` across its batches. Completed rows are not requeued within that pass merely because a large selection takes longer than the quote window. Temporary failures still resume; expired quotes still block export, and a new pass refreshes them.

`GET /api/alpha/checklist?sel=` reads the database and the CDN inventory and includes `batchReadiness` (ready/not-ready counts and reasons). `GET /api/alpha/batch?sel=` returns the batch folder ZIP for ready tokens only. Both call `ensureSchema` so schema changes apply on the first request after a deploy.

### Columns

`rango_supported`, `rango_route`, and `kyber_route` are `yes`, `no`, or empty. Empty means that source was not answered, not that the answer was no.

### Desk

The selection bar links to `/alpha?sel=<id>`. The page has its own empty state when `sel` is missing, a loading state, an error state, Run checks, Recheck, a ready/not-ready summary, and Download batch folder.

### Export identity and reviewed labels

Export metadata is resolved by `(network, contract)`, not ticker alone. `lib/alpha/reviewed-assets.ts` contains the audited production identities and user-approved Persian labels for the 45 reviewed tokens, including DNA `42524`, FIGHT `38963`, and MIA `36535`. It also supplies complete project names such as Axis Robotics, CESS Network, Teller, and RollX. Corrections cannot apply to an unrelated same-symbol contract or another network. These records are production metadata, not sample batches or PNGs.

For other assets, the stored UCID is checked against CoinMarketCap's public detail metadata. The exact contract and chain must match. An optional CMC Pro address lookup may repair a stale identifier, but its response must also match the contract/network. An unresolved or conflicting identity blocks that network from export. Source requests are cached for a day and work is bounded; a source failure never makes an old UCID or ticker-only label trustworthy.

Known project names take precedence over ticker placeholders. Persian catalog/reference labels from a different project are discarded when a verified project name is available. The checklist and exports use the same corrected metadata.

Export PNGs are fetched from the verified CMC identity's image URL, normalized to 256 × 256, and kept below 150 KiB. The export does not reuse old ticker-matched PNGs or unrelated SVGs. The logo preview and Find logos prefer reviewed/verified identities over stale CDN/database artwork. No image binaries are stored in Git; only source URLs and identity/label rules are versioned. Detailed artwork uses palette compression when necessary to stay within the CLI limit.

Root causes addressed: the UCID backfill no longer falls back to a unique ticker when a contract lookup fails; contract-info responses are validated; conflicting contract IDs are not resolved by whichever match arrives first; Alpha/CoinGecko logo matching includes the network and preserves non-EVM address case; contract tokens cannot use Binance's ticker-only logo fallback. Already stored incorrect UCIDs are overridden by verified export identity, so no destructive bulk database rewrite is needed.

### Batch folder

`GET /api/alpha/batch?sel=` returns `listing-batch-<id>.zip`, the input `listing-cli/listing.ts` loads:

- `tokens.csv`, UTF-8, one chosen network per ready token. Columns: `symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,quote`. `network` is `ethereum`, `base`, or `bsc`. `quote` is `ETH` on Ethereum/Base or `BNB` on BSC. `decimals` is the verified chain reading. `ucid` is the contract-verified asset identity.
- `settings.yaml`: `currency` (`display_precision` −2, `scale` 0) and `market` (`status` available, `side` both, `is_prelaunch` true / پیش‌عرضه, `default_slippage_pct` 2.5). There is no global `quote` and no `network_link` withdraw fields (those are set later in admin).
- `logos/<lowercase symbol>.png` and `.svg`, both 256×256, with opaque circular backgrounds and transparent corners. PNGs stay below 150 KiB and use compact palette compression with bounded visual error; gradient artwork gets higher-quality palettes and dithering. Safe original vectors are retained when supplied. Otherwise the SVG embeds the same optimized PNG badge; it is not a traced vector. Logos are normalized after readiness filtering, with at most four assets processed concurrently.
- `DynamicTranslation.additions.json`: `{ "status": "ok", "coinTranslations": [{ "key": "lowercase-symbol", "fa": "Persian name", "en": "English name" }] }`. It contains only the exported tokens, using the exact names in `tokens.csv`. Merge its entries by lowercase key into the CDN's existing `appConfig/DynamicTranslation.json`; do not replace the full file or remove other translation sections.
- `EXPORT-README.txt`: instructions for the market/content CLI scripts, copying `logos/` into the CDN `crypto/` directory, and merging translations. Optional content-panel fields remain unset unless supplied in the CLI's `content.json` overrides.

Export layout corrections are tied to reviewed contract/network/UCID identity: BILL rotates 90° clockwise, GSTOCK is inset to preserve its square frame, and transparent details in MERL/OLAS/XAN receive the reviewed backing colors. These rules never apply to an unrelated same-ticker asset. Only code and layout rules are versioned; no batch data or image binaries are checked in.

The checklist and the export share one readiness summary, refreshed after every check batch. The page shows how many tokens are ready, lists each not-ready token with per-network reasons, and the download includes only ready tokens. HTTP 409 is returned only when zero tokens are ready.

Not-ready reasons also include unsupported Alpha networks, missing/mismatched/expired or incorrectly sized Rango buy/sell evidence, impact above 3% in either direction, and missing positive liquidity.

Reference initialization is serialized and inserts only missing exchange, market, and data-source rows. Repeated `ensureSchema` calls do not consume identity values through `ON CONFLICT`. Exhausted reference sequences are repaired under table locks to the greatest stored ID, without changing rows or foreign keys; genuinely full ID ranges are not rewound.

CoinMarketCap backfill runs in the networks cron (`/api/cron/networks`) and when new assets are inserted. It uses `GET /v1/cryptocurrency/map` (active listings) plus `GET /v2/cryptocurrency/info?address=&platform=` when a contract address and mapped platform slug are known, then falls back to a unique symbol match on the map. Existing ucids are never overwritten. When `CMC_API_KEY` is unset the step is skipped with a single log line.

Links from a row go to the chain explorer, DexScreener’s token page, the Kyber swap page for that chain, and the Rango app. Rango does not document a stable per-token URL that this desk verified, so that link is the app home.

### Auditing every Binance Alpha token

`npm run audit:binance-alpha` compares the current public Binance catalog with the desk and writes `readiness.csv`, `readiness.json`, and the source snapshot under `data/alpha-audits/<date>/`. The CSV lists every token and its remaining blockers; the JSON includes exact contracts and source-check details. Generated reports and images are not committed.

`npm run audit:binance-alpha -- --apply --refresh-routes` saves verified contract identities and CMC logos, retries failed Rango checks with bounded rate-limit backoff, fills missing liquidity where a route is already confirmed, and creates a desk selection containing the full audited set. It does not add tokens or markets to Nobitex. Identity and logo repairs survive an interrupted route pass. Re-running reuses verified source evidence and skips already-correct stored PNGs. `--out <directory>` chooses the report folder; `--selection <id>` reuses that selection for retries and associates the report with it.

CoinMarketCap's public contract directory can discover missing or stale IDs without a Pro key. A candidate ID is accepted only after its detail metadata matches both the exact network and address. Source reads are shared across a token's networks, and successful evidence is kept for 24 hours by `(symbol, network, contract)` in `alpha_verified_identity`; database reads remain fresh and selection-scoped. Failed verification is not cached as a missing identity. Reviewed labels retain priority over saved source metadata.

Binance's reported contracts anchor project identity. An unresolved official identity blocks export; a verified unrelated project on another network cannot substitute. Other ticker-only contracts stay visible but do not create false same-chain ambiguity when exactly one project/network contract is verified. Multiple valid official identities, such as BOB, BROCCOLI, and UP, remain blocked. Their conflict is reported directly instead of incorrectly claiming CMC IDs and artwork do not exist.

Logo discovery, status, previews, and batch export use the same contract-scoped evidence. The public catalog retries Binance's alternate host when the primary host is unavailable. Sui Network, Tron20, and Robinhood Chain labels are normalized; Solana addresses and Move type names retain case. Native quotes also cover the already-supported CLI networks Linea, Sonic, and HyperEVM. Unsupported networks continue to block export.

Rango metadata is a discovery aid: a new verified contract can be quoted directly before the catalog includes it. A positive result still requires the exact same-chain route validation. Access-denied, rate-limit, and malformed responses stay unknown and appear in readiness reasons. A catalog/source outage never grants eligibility.

Bulk route retries run one request at a time, skip tokens already ready, and preserve successful checks when resumed. HTTP `Retry-After` seconds or dates are honored through a cooldown shared across the batch; rate limits without that header use exponential backoff. An exhausted retry remains unknown and does not become a confirmed missing route.

Add `--retry-access-errors-only` with `--apply --refresh-routes` to revisit access, rate-limit, timeout, and server errors while keeping definitive source responses. A confirmed route without a liquidity reading does not stop the scan from trying another eligible network.

Website checks also retry temporary Rango failures. A database lease serializes batches across tabs and Vercel instances. Requests are spaced apart; a temporary failure stops that batch and saves a shared cooldown, honoring `Retry-After` with bounded exponential backoff. Failed attempts remain pending. The browser waits before resuming and pauses after three consecutive cooldowns so a provider outage cannot cause an endless loop. No access error is treated as proof that a route exists or does not exist.

Liquidity uses DexScreener's chain-specific token-pairs endpoint. For Ethereum, BSC, and Base contracts with a confirmed Rango route but no liquidity reading, GeckoTerminal provides a fallback. Each pool must include the exact network and contract in its token relationships and a finite nonnegative USD reserve. Fallback readings are stored under the `geckoterminal` source and labeled on the checklist. An available DexScreener value, including a genuine zero, retains priority. Missing or malformed responses never become synthetic liquidity.
