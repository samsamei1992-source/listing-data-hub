# Logo export

## User story

As the PM of Alpha, I want to tick about 50 tokens on the desk and download a logo folder that matches the company CDN, so I can review it and commit it to that repo.

A later feature will emit a database insert script from the same selection. This feature does not build that script. The selection is stored on its own so the script can read it later.

## Acceptance criteria

- The desk can select tokens with a checkbox, select every token in the current filter (not only the visible page), and show the count.
- A selection is a row in `selections` plus `selection_tokens`. The desk URL carries `sel=<id>`, so the same set can be reopened and, later, handed to the insert-script feature.
- A selection can be the whole current filter, including sets larger than 80. Select-all does not drop tokens. A request guard of 20,000 canonicals rejects a broken payload instead of truncating; the book is a few thousand tokens, so every real filter fits.
- `data/cdn_logos.csv` is the committed inventory (symbol, png_path, svg_path, black_variant). A symbol matches case-insensitively.
- Each selected token is one of: `on_cdn`, `found`, `missing`, `ambiguous`.
- Export is a ZIP. New artwork is `crypto/<symbol>.png` and, when a real SVG exists, `crypto/<symbol>.svg`. `logos.csv` lists the whole selection. Files already on the CDN are not put in the ZIP.
- PNG output is 256×256 with a transparent background. An official SVG is kept as SVG. A raster is never traced into an SVG.
- `decimals` on a manifest row is the on-chain value for that row’s contract, or blank when it could not be read. The token page shows the blank reason. The number is never guessed.
- Fetch and export stay inside a 60 second function. Find logos keeps going across batches of 8. The browser builds the ZIP from a small manifest plus one image request per file, because a single function response cannot carry a large package (Vercel’s hobby response limit is about 4.5 MB).

## Design

### Selection

`selections`: `id` (12 hex characters), `name`, `created_at`, `updated_at`.

`selection_tokens`: `selection_id`, `canonical`. The canonical is the desk’s token id (`PEPE`, not `1000PEPE`).

`GET /api/selections/:id` returns `{ id, name, canonicals }`. `POST /api/selections` creates one. `PATCH /api/selections/:id` replaces the canonicals and the name. The future insert script should call the GET. It should not parse the desk URL itself.

The desk writes `sel` next to the existing `q`, `sort`, `s`, and `page` parameters. The first checkbox creates the row. Later edits debounce a PATCH. Clearing the ticks keeps the id and stores an empty set.

### CDN filename

The file stem is the canonical lowercased: `PEPE` → `crypto/pepe.png`. Multiplier markets are already folded into that canonical (`1000PEPE`, `1M_PEPE` → `PEPE`), so this export does not emit `1m_pepe`. That stem is a different CDN file and stays untouched.

Inventory lookup is case-insensitive, so `PAXGold` counts as on the CDN. When the status is `on_cdn`, the manifest copies the inventory’s symbol and paths, including that mixed-case name.

`crypto/black/` is not generated.

### Collisions

A ticker is ambiguous when `token_contracts` has `ambiguous = true` for it, or when the unambiguous rows still disagree on the address for one chain. The manifest status is `ambiguous`, contract and chain are blank, and no new file is written. If the inventory already has that stem, `png_path` and `svg_path` still show those existing paths so the collision is visible next to the CDN file.

Several chains with one address each (USDT on Ethereum and Tron) are the same listing. The exporter tries those contracts in a fixed order and stops at the first chain that has a Trust Wallet file, then records that contract. It does not mix an SVG from one chain with a PNG from another.

### Where a logo comes from

For a token that is not ambiguous and not already exported as new art, the first hit wins:

1. Trust Wallet assets, `logo.svg` then `logo.png`, under `blockchains/<chain>/assets/<address>/` for a contract, or `blockchains/<chain>/info/` for a native coin. EVM addresses are EIP-55 checksummed, because the raw path is case-sensitive. jsDelivr is the fallback host for the same repository.
2. Binance public asset catalog `GET https://www.binance.com/bapi/asset/v2/public/asset/asset/get-all-asset` (`logoUrl`, `assetName`). One catalog request is shared by the batch.
3. OKX static icon `https://www.okx.com/cdn/oksupport/asset/currency/icon/<symbol>.png`.
4. CoinGecko `GET https://api.coingecko.com/api/v3/coins/<platform>/contract/<address>` image `large`. This is last because the free API is rate-limited.

Bybit’s asset host answers 403 from this network, and Bitget’s public coin list has no icon URL, so neither is used.

An SVG is stored only when the response is real SVG. It is not redrawn. Trust Wallet’s current tree is mostly PNG: `logo.svg` is 404 for contracts that do have `logo.png` (checked UNI, ETH, and BTC). Those tokens export as PNG only. `width` and `height` are set to 256 when the root element can take them. The official `viewBox` stays as published: changing `0 0 50 50` into `0 0 256 256` would crop the mark. Trust Wallet files that already use `0 0 256 256` stay on that canvas.

The PNG is produced with `sharp`: the SVG or the raster is fitted inside 256×256, contained, on a transparent canvas, and the file keeps an alpha channel. Stored files are under 150 KB. `logo_file.width_px` and `height_px` are 256. The path is `crypto/<lowercase symbol>.png`, and `.svg` when the source file is real SVG. If the only source is a raster, `svg_path` is empty and the status is still `found`.

`logos.csv` also has `logo_status` (`found`, `missing`, `ambiguous`, `skipped`, or `on_cdn`). Download ZIP skips files already on the CDN unless "Include files already on the CDN" is checked. That option still needs the bytes in `v3.logo_file`; the CDN inventory alone has no image.

### Fetch order

Catalogs load once per run. For each token the first hit wins:

1. Binance Alpha `iconUrl` matched by contract. Stock-flagged Alpha rows are ignored.
2. Trust Wallet, including Mantle, Sonic, hyperevm, Robinhood, Sui, and the chains already used.
3. CoinGecko by contract, from `coins/list?include_platform=true`, and only when the symbol matches exactly one id. Set `COINGECKO_API_KEY` to send `x-cg-demo-api-key`. A 429 or network error is retried and is not stored as `missing`.
4. Binance `get-all-asset` by symbol.
5. DexScreener, then GeckoTerminal, by contract.
6. OKX by symbol, and only when the token has no contract.

`~~` prediction markets are `skipped`. An ambiguous contract stays `ambiguous` unless one source resolves exactly one of the candidate addresses. Stock and ETF perps are not given token-contract art; they go to the review page.

`GET /api/cron/logos` runs at 05:40 UTC, after listings, networks, announcements, and telegram. Each run takes the next unchecked active assets (eight, inside the 60 second cap) and the next day continues. On Sunday it also retries `missing` rows older than seven days. New listings are picked up because they have no `logo` row yet.

`/logos` lists audit rows whose `next_action` starts with `manual:`. Pick the Binance Alpha icon, upload a PNG, or mark skip.

`npx tsx scripts/import-cdn-logos.ts` is a dry run. `CDN_LOGO_BASE_URL=... npx tsx scripts/import-cdn-logos.ts --apply` copies CDN files into `v3.logo_file` and keeps `on_cdn`. Do not point it at production until that import is approved.

Before the first skipped write on an existing database, apply `scripts/migrate-v3/logo-status-skipped.sql` (`ALTER TYPE v3.logo_status ADD VALUE IF NOT EXISTS 'skipped'`). `ensureV3` runs the same statement.

The name is the Binance catalog name for that ticker when Binance lists it, including when the image itself came from Trust Wallet. If Binance has no such asset and the image came from CoinGecko, the name is the CoinGecko name. Otherwise the name is blank.

### Manifest

`logos.csv` columns, in order:

`symbol,name,png_path,svg_path,source_url,status,contract_address,chain,decimals`

`decimals` is the cached on-chain integer for the contract on that row, or empty. Contract and chain are the unambiguous `token_contracts` row that was used, or blank. An ambiguous ticker does not get a decimals guess. A native coin with no contract stays blank.

`status` is `on_cdn`, `found`, `missing`, or `ambiguous`.

Rows with `on_cdn` or `ambiguous` or `missing` do not add image files. `found` adds the PNG and the SVG when one exists.

### Cache and the 60 second limit

`logo_assets` stores the fetched PNG bytes, SVG text, status, name, source URL, contract, and chain, keyed by canonical. A second export of the same selection does not download again.

`POST /api/logos/fetch` accepts up to 8 canonicals and stops around 45 seconds. The desk calls it in a loop until every selected token has a status, and the bar shows how far that loop has got. The same batch reads decimals for the contracts it touches when they are not cached yet. `POST /api/logos/status` only reads the inventory, the logo cache, and the decimals cache. `POST /api/logos/export` returns the manifest JSON, not the ZIP. `GET /api/logos/asset/:canonical?part=png|svg` returns one cached file. The browser zips those responses with `logos.csv`. Fetch and export routes set `maxDuration` to 60. There is no new cron.

### Decimals

`token_contracts.decimals` (integer, null when unknown) and `token_contracts.decimals_note` (why it is blank, or which exchange field was the fallback). The nightly source replace deletes and reinserts contract rows, so the reading itself lives in `contract_decimals` keyed by `(chain, contract_address)` and is copied back onto `token_contracts` after each insert. A row with `checked_at` set is final. Decimals do not change, so it is not read again. A timeout or HTTP 429 sets `tried_at` only and is retried later.

Readers, in order:

1. On-chain, which wins. EVM chains call `decimals()` (`0x313ce567`) through a public JSON-RPC batch: Ethereum, BSC, Base, Arbitrum, Polygon, Optimism, Avalanche, Scroll, zkSync, Sonic, Mantle, Linea, Fantom, Blast, Gnosis, and HyperEVM. Solana reads the mint account with `getMultipleAccounts` (`jsonParsed`). Tron calls TRC20 `decimals()` via `triggerconstantcontract`. Sui uses the public GraphQL `coinMetadata` (the JSON-RPC fullnode no longer serves this). A Sui coin type keeps the case after `::`, because that lookup is case-sensitive. Rows stored before this fix were lowercased and stay blank until the networks job replaces them. Aptos reads `CoinInfo` or fungible-asset metadata. TON reads `tonapi.io` jetton metadata.
2. Exchange fields, only after the chain call cannot be read, and only for the same contract: Binance Alpha `decimals`, Bitget `withdrawMinScale`. Gate’s public currency payload has no decimals field. The note names the exchange field.
3. Anything else, including a native asset and a chain with no reader above, stays null. The note says why (`native asset, no contract to read`, `no public decimals reader for this chain`, `decimals() reverted`, and the same kind of sentence for the other readers).

The networks cron runs this backfill in the time left inside its existing 60 second job. Find logos also fills the contracts on the tokens in that batch. The token page shows the integer, or the note when it is blank.

### Desk UI

The token cell has a checkbox. The header checkbox selects or clears every token in the current filter, across pages, with no package cap. A bar shows the count, a name field, Find logos, and Download ZIP. A badge under the ticker shows On CDN as soon as the inventory matches, and New logo, No logo, or Ambiguous after a fetch. Download ZIP shows packing progress while the browser fetches each new file.

Empty, loading, and error states stay on the desk. The bar reports a failed save or a failed batch and leaves the ticks in place.
