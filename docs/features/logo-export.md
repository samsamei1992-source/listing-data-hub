# Logo export

## User story

As the PM of Alpha, I want to tick about 50 tokens on the desk and download a logo folder that matches the company CDN, so I can review it and commit it to that repo.

A later feature will emit a database insert script from the same selection. This feature does not build that script. The selection is stored on its own so the script can read it later.

## Acceptance criteria

- The desk can select tokens with a checkbox, select every token in the current filter (not only the visible page), and show the count.
- A selection is a row in `selections` plus `selection_tokens`. The desk URL carries `sel=<id>`, so the same set can be reopened and, later, handed to the insert-script feature.
- A package holds at most 80 tokens. Select-all on a wider filter does not silently truncate.
- `data/cdn_logos.csv` is the committed inventory (symbol, png_path, svg_path, black_variant). A symbol matches case-insensitively.
- Each selected token is one of: `on_cdn`, `found`, `missing`, `ambiguous`.
- Export is a ZIP. New artwork is `crypto/<symbol>.png` and, when a real SVG exists, `crypto/<symbol>.svg`. `logos.csv` lists the whole selection. Files already on the CDN are not put in the ZIP.
- PNG output is 256×256 with a transparent background. An official SVG is kept as SVG. A raster is never traced into an SVG.
- `decimals` is blank. `token_contracts` does not store decimals, and this feature does not invent one.
- Fetch and export run on demand, a few tokens at a time, inside a 60 second function.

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

The PNG is produced with `sharp`: the SVG or the raster is fitted inside 256×256, contained, on a transparent canvas, and the file keeps an alpha channel. If the only source is a raster, `svg_path` is empty and the status is still `found`.

The name is the Binance catalog name for that ticker when Binance lists it, including when the image itself came from Trust Wallet. If Binance has no such asset and the image came from CoinGecko, the name is the CoinGecko name. Otherwise the name is blank.

### Manifest

`logos.csv` columns, in order:

`symbol,name,png_path,svg_path,source_url,status,contract_address,chain,decimals`

`decimals` is always empty. Contract and chain are the unambiguous `token_contracts` row that was used, or blank.

`status` is `on_cdn`, `found`, `missing`, or `ambiguous`.

Rows with `on_cdn` or `ambiguous` or `missing` do not add image files. `found` adds the PNG and the SVG when one exists.

### Cache and the 60 second limit

`logo_assets` stores the fetched PNG bytes, SVG text, status, name, source URL, contract, and chain, keyed by canonical. A second export of the same selection does not download again.

`POST /api/logos/fetch` accepts up to 8 canonicals and stops around 45 seconds. The desk calls it in a loop until every selected token has a status. `POST /api/logos/status` only reads the inventory and the cache. `POST /api/logos/export` reads the selection and the cache and returns the ZIP. All three routes set `maxDuration` to 60. There is no new cron.

### Desk UI

The token cell has a checkbox. The header checkbox selects or clears every token in the current filter, across pages. A bar shows the count, a name field, Find logos, and Download ZIP. A badge under the ticker shows On CDN as soon as the inventory matches, and New logo, No logo, or Ambiguous after a fetch.

Empty, loading, and error states stay on the desk. The bar reports a failed save or a failed batch and leaves the ticks in place.
