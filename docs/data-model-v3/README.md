# Listing Desk data model v3

Design only. [`schema-v3.sql`](schema-v3.sql) is the approved DDL (PostgreSQL 16, 22 tables, 2 views). The picture of that DDL is [`data-model-v3.svg`](data-model-v3.svg) and [`data-model-v3.png`](data-model-v3.png): primary keys in bold, foreign keys in italic, `*` = NOT NULL, `U` = unique.

Nothing in this directory is applied. `lib/collector/schema.ts` stays the 17-table schema the app, the crons, and `scripts/migrate.ts` run today. A later change will switch readers and write a migration. This document is the map for that change.

The current column list below is `SCHEMA_SQL` in `lib/collector/schema.ts`. Where a value's meaning depends on the writer, the rule cites that writer.

## Why replace the 17-table schema

The desk has listings, contracts, announcements, selections, logos, and Alpha checks, and no token row to hang them on. The ticker string `canonical` is the stand-in for that entity. Nine tables use it (or, in `fa_catalog`, the same idea under the name `symbol`):

| Table | How the ticker is used |
| --- | --- |
| `instruments` | column, indexed, not a key |
| `presence` | column, indexed, not a key |
| `snapshots` | column, indexed, not a key |
| `token_contracts` | part of the primary key |
| `announcement_tokens` | part of the primary key |
| `selection_tokens` | part of the primary key |
| `logo_assets` | primary key |
| `fa_catalog` | `symbol`, part of the primary key |
| `alpha_checks` | part of the primary key |

`rango_tokens` is the exception: it is keyed by `(blockchain, address)`.

The schema has three foreign keys, and none of them point at a token:

- `source_results.run_id` → `runs.id`
- `announcement_tokens.announcement_id` → `announcements.id`
- `selection_tokens.selection_id` → `selections.id`

A ticker that is renamed, a 1000x perp that should fold onto the spot coin, or two projects that share a symbol has nowhere to be represented except by editing the string in every table.

The same listing is stored three times. `instruments` is one row per exchange pair `(exchange, market, symbol)`. `presence` collapses that to one row per `(exchange, market, base)` and overwrites `canonical` with whatever the latest collect wrote. `snapshots` copies the pair again, once per `last_seen` day, and takes its display date from presence (`COALESCE(presence.exchange_listing_date, presence.first_seen)` in `lib/collector/store.ts`). Volume on `instruments` is the latest value, not a history.

`exchange` and `market` are free text. The closed list (11 exchanges, markets `spot` / `futures` / `margin` / `alpha` / `convert`, tiers 1 / 2 / 3) lives in `lib/columns.ts`. Bybit linear perpetuals are stored as the text `futures`. A typo would not fail a constraint.

Contracts are duplicated once per source. `token_contracts` is keyed by `(canonical, chain, contract_address, source)`, so Binance Alpha, Gate, Bitget, and CoinGecko each keep their own copy, including their own `decimals` and `decimals_note`. `contract_decimals` stores the same decimals again, keyed only by `(chain, contract_address)`, plus `origin`, `checked_at`, and `tried_at`.

`alpha_checks` is one row per `(canonical, chain, contract_address)`. Every result column except `dex_capped` and `checked_at` is `TEXT NOT NULL DEFAULT ''`, so "not checked" and "checked, empty" look the same unless `checked_at` is set. Rango, KyberSwap, and Dexscreener share the row. A new check overwrites the old one. There is no history. On-chain name and symbol live here, not on the contract. The flags the checklist shows (`symbol_mismatch`, `fa_missing`, `decimals_unread`, and the rest) are computed in `buildFlags` (`lib/alpha/text.ts`) and are not stored.

`logo_assets.png` is `BYTEA` and `logo_assets.svg` is the SVG document. The company CDN inventory is a file, `data/cdn_logos.csv`, not a table. `png_black` exists only in that CSV.

Persian names, logos, and announcement links are all keyed by the ticker string. `fa_catalog` is `(exchange, symbol)`. `logo_assets` is one row per `canonical`, so two chains cannot have two logos and a missing lookup cannot be told apart from a row we never fetched once the status column is gone. `announcement_tokens` stores `canonical` with no asset id. Generated Persian (`lib/alpha/fa-generate.ts`) is applied when the checklist is read and is not in `fa_catalog`.

## Conventions v3 follows

The header of `schema-v3.sql` is the rule list. Applied to this model:

- Table names are singular `snake_case` (`asset`, `listing_daily`). The current names are plural.
- An entity gets a surrogate `id`. A pure link table gets a composite primary key (`asset_contract_source`, `announcement_asset`, `selection_item`, `run_source`, `source_cursor`, `exchange_asset_name`).
- A foreign key column is named `<table>_id` and is indexed. `listing` also has composite foreign keys so `market_id` and `exchange_ticker_id` belong to the same `exchange_id`.
- `*_at` is `timestamptz`. `*_on` is `date` (`listed_on`, `first_seen_on`, `last_seen_on`, `delisted_on`).
- Money and volume are `numeric`, with a check that volume is `>= 0` and leverage and the ticker multiplier are `> 0`. `decimals` is a `smallint` from 0 to 36.
- A closed list is a Postgres enum. An open list is a lookup table.

| Enum | Values |
| --- | --- |
| `exchange_tier` | `tier1`, `tier2`, `local` |
| `market_type` | `spot`, `futures`, `margin`, `alpha`, `convert` |
| `listing_status` | `active`, `suspended`, `delisted` |
| `date_origin` | `exchange`, `first_seen` |
| `contract_status` | `unverified`, `verified`, `ambiguous`, `symbol_mismatch`, `invalid` |
| `value_origin` | `exchange`, `generated`, `manual` |
| `logo_variant` | `png`, `svg`, `png_black` |
| `ann_category` | `delisting`, `rebrand`, `market_condition`, `listing`, `other` |
| `match_confidence` | `high`, `medium`, `low` |
| `run_status` | `running`, `ok`, `partial`, `failed` |
| `source_kind` | `exchange`, `aggregator`, `dex_data`, `logo`, `chain_rpc`, `reference` |

Lookup tables: `exchange`, `market`, `chain`, `data_source`. `chain_source_ref` is the id a provider uses for a chain (`56`, `BSC`, `ETH`).

- A mutable row has `created_at` and `updated_at`. Reference rows that are not updated in place have `created_at` only (`exchange`, `market`). `chain`, `data_source`, `asset_contract_source`, `exchange_ticker`, `announcement`, `selection_item`, `logo`, `dex_check`, `run`, `run_source`, and `listing_daily` do not carry both audit columns. `dex_check` and `listing_daily` are append-only facts. `logo.fetched_at` is the fetch time.
- `asset.symbol` is indexed and is not unique. Two projects may share a ticker. `asset_contract` is unique on `(chain_id, address)`, so one contract belongs to one asset.
- `listing` checks: `last_seen_on >= first_seen_on`; `listed_on` and `listed_on_origin` are both null or both set; `status = 'delisted'` exactly when `delisted_on` is set. `suspended` keeps `delisted_on` null.
- Views `listing_current` and `dex_check_latest` are the read shapes for "the pair as of the latest day" and "the latest check per contract per provider".

## Old column → new column

"No destination" means the approved DDL has no column for that value. The backfill section says when the value is still an input to a row, and when it is only an exception.

| Old table | Old column | Destination | Rule |
| --- | --- | --- | --- |
| `runs` | `id` | `run.id` | Copy the bigint. `seed` runs are not inserted, so those ids are unused. |
| `runs` | `started_at` | `run.started_at` | Copy. |
| `runs` | `finished_at` | `run.finished_at` | Copy. Null stays null. |
| `runs` | `kind` | `run.job` | `collect` → `listings`. `networks` → `networks`. `announcements` → `announcements`. `seed` has no `run.job` value. |
| `runs` | `ok_sources` | no destination | Count of `source_results` with `status = ok`. `run` does not store the count. |
| `runs` | `failed_sources` | no destination | Count of `source_results` with `status = fail`. |
| `runs` | (none) | `run.status` | Derived, because the old row has no status. `finished_at` null → `running`. Both counts &gt; 0 → `partial`. `failed_sources` &gt; 0 and `ok_sources` = 0 → `failed`. Otherwise `ok`. |
| `source_results` | `run_id` | `run_source.run_id` | Only when the parent run is inserted and this label is the only label in that run for its `data_source`. |
| `source_results` | `source` | `run_source.data_source_id` | Free-text fetcher label. Map in the backfill section. Labels that share one `data_source` inside one run have no loadable row. |
| `source_results` | `status` | `run_source.status` | `ok` → `ok`. `fail` → `failed` (`lib/collector/types.ts` writes `fail`; the enum value is `failed`). Any other text is an exception. |
| `source_results` | `row_count` | `run_source.row_count` | Copy. Null stays null. |
| `source_results` | `detail` | `run_source.detail` | Copy. |
| `instruments` | `exchange` | `listing.exchange_id` | Lowercase code: `Binance` → `binance`, and the same for OKX, Bybit, CoinEx, LBank, Ourbit, Bitunix, Tabdeal, Bitpin, Wallex, Nobitex. Any other text is an exception and the pair is skipped. |
| `instruments` | `market` | `listing.market_id` | Must be `spot`, `futures`, `margin`, `alpha`, or `convert`, matching `lib/columns.ts`. Any other text is an exception and the pair is skipped. |
| `instruments` | `symbol` | `listing.symbol` | The exchange pair id (`PEPEUSDT`). Unique with `market_id`. |
| `instruments` | `base` | `exchange_ticker.ticker`, then `listing.exchange_ticker_id` | The exchange spelling, including `1000PEPE`. |
| `instruments` | `canonical` | `asset.symbol`, then `exchange_ticker.asset_id` | One asset per distinct canonical string. The column is already folded by `canonicalBase` when the collector writes it. |
| `instruments` | `quote` | `listing.quote_ticker` | Copy. An empty quote skips the listing. |
| `instruments` | `exchange_listing_date` | `listing.listed_on`, `listing.listed_on_origin` | A date → `listed_on` and origin `exchange`. Null → `listed_on` = `first_seen_on` and origin `first_seen` (the display rule in `lib/desk.ts` and `lib/overview.ts`). |
| `instruments` | `first_seen` | `listing.first_seen_on` | See the presence rule. The instrument date is the base. |
| `instruments` | `last_seen` | `listing.last_seen_on` | See the presence rule. Also drives `listing.status`. |
| `instruments` | `volume_quote` | `listing_daily.volume_quote` | Only for the `last_seen` day when that day has no snapshot row. `float8` cast to `numeric`. |
| `instruments` | `volume_usd` | `listing_daily.volume_usd` | Same day rule. `float8` cast to `numeric`. |
| `instruments` | `max_leverage` | `listing.max_leverage` | Copy when &gt; 0. Null stays null. `<= 0` is an exception and stored null (the check rejects it). |
| `instruments` | `fetched_at` | no destination | Timestamp of the collect (`storeRun` sets it to `runs.started_at`). Used only to attach `listing_daily.run_id` when a snapshot matches one `listings` run. |
| `presence` | `exchange` | no destination | Join key onto the instrument base. Presence is not a listing. |
| `presence` | `market` | no destination | Join key. |
| `presence` | `base` | no destination | Join key. |
| `presence` | `canonical` | no destination | Compared with the instrument canonical. A disagreement is an exception. It does not choose the asset. |
| `presence` | `first_seen` | `listing.first_seen_on` | When every instrument with this `(exchange, market, base)` has this same canonical, `first_seen_on` is the earlier of the two stored dates. |
| `presence` | `last_seen` | `listing.last_seen_on` | Same condition, using the later date. |
| `presence` | `exchange_listing_date` | `listing.listed_on` | Same condition, using the earlier non-null exchange date. Origin stays `exchange`. |
| `snapshots` | `snapshot_date` | `listing_daily.day` | The writer sets this to `instruments.last_seen`, not to the clock day of `fetched_at`. |
| `snapshots` | `exchange` | `listing` identity | With `market` and `symbol`, finds the listing. No column of its own. |
| `snapshots` | `market` | `listing` identity | Same. |
| `snapshots` | `symbol` | `listing` identity | Same. |
| `snapshots` | `base` | no destination | Exception when it differs from `exchange_ticker.ticker` for that listing. |
| `snapshots` | `canonical` | no destination | Exception when it differs from the listing's asset symbol. The daily row still hangs on the pair. |
| `snapshots` | `quote` | no destination | Exception when it differs from `listing.quote_ticker`. |
| `snapshots` | `listing_date` | no destination | One `listing.listed_on` cannot store a per-day date. Exception when the snapshot date differs from that `listed_on`. |
| `snapshots` | `volume_quote` | `listing_daily.volume_quote` | Preferred over the instrument volume for that day. |
| `snapshots` | `volume_usd` | `listing_daily.volume_usd` | Same. |
| `snapshots` | `fetched_at` | no destination | Sets `listing_daily.run_id` when it equals exactly one inserted `run.started_at` whose job is `listings`. Otherwise `run_id` is null and the row is an exception. |
| `meta` | `key` | `app_setting.key` | Copy the key text. Known keys: `rial_per_usdt`, `toman_per_usdt`, `price_notes` (`lib/collector/store.ts`); `fa_catalog_error`, `rango_meta_error` (`lib/alpha/store.ts`). Unknown keys are copied too. |
| `meta` | `value` | `app_setting.value` | JSON number when the key is `rial_per_usdt` or `toman_per_usdt` and the text is a finite number (the parse `lib/desk.ts` already uses). Any other value is a JSON string. An FX value that does not parse is stored as a JSON string and listed as an exception. |
| `meta` | `updated_at` | `app_setting.updated_at` | Copy. |
| `token_contracts` | `canonical` | `asset_contract.asset_id` | The asset created for that canonical string. |
| `token_contracts` | `chain` | `asset_contract.chain_id` | Display name → `chain.id` in the chain table below. `chain:<id>` and any unknown name are exceptions. The contract is skipped. |
| `token_contracts` | `contract_address` | `asset_contract.address` | Copy as stored. EVM `0x` addresses are already lowercased by `normalizeContract`. |
| `token_contracts` | `source` | `asset_contract_source.data_source_id` | `binance-alpha`, `gate`, `bitget`, `coingecko`. Any other source is an exception and that provenance row is skipped. |
| `token_contracts` | `ambiguous` | `asset_contract.status` | Any `true` for the inserted contract → `ambiguous`. Otherwise `unverified`. There is no boolean column. |
| `token_contracts` | `decimals` | `asset_contract.decimals` | Used only when `contract_decimals` has no final reading and every source row for that contract agrees. Disagreement → null and an exception. |
| `token_contracts` | `decimals_note` | `asset_contract.status_note` | Appended, labeled, with the decimals note and the on-chain name note. |
| `token_contracts` | `updated_at` | `asset_contract_source.first_seen_at`, `asset_contract_source.last_seen_at` | Both timestamps are this column. The old row has a single time. |
| `contract_decimals` | `chain` | `asset_contract` identity | With `contract_address`. No column of its own. |
| `contract_decimals` | `contract_address` | `asset_contract` identity | Same. |
| `contract_decimals` | `decimals` | `asset_contract.decimals` | Copied when `checked_at` is not null and the value is between 0 and 36. Outside that range → null and an exception. A row with `checked_at` null does not supply decimals. |
| `contract_decimals` | `note` | `asset_contract.status_note` | Appended. |
| `contract_decimals` | `origin` | no destination | Text such as `eth_call`, `solana-mint`, `tron-trc20`, `sui-graphql`, `aptos`, `tonapi`, or `exchange:…` is appended into `status_note`. |
| `contract_decimals` | `checked_at` | no destination | The gate for "this decimals reading is final". `asset_contract.verified_at` is a different fact and stays null. |
| `contract_decimals` | `tried_at` | no destination | Retry clock for a reading that is not final. Dropped. |
| `announcements` | `id` | `announcement.id` | Copy the bigint so existing API ids stay valid. |
| `announcements` | `exchange` | `announcement.exchange_id` | Same exchange map as listings. An unknown exchange skips the announcement. |
| `announcements` | `source_url` | `announcement.url` | Copy. The new unique is global. A second exchange with the same URL is an exception and is skipped, including its token rows. The smallest `id` is kept. |
| `announcements` | `title` | `announcement.title` | Copy. |
| `announcements` | `published_at` | `announcement.published_at` | Copy. Null stays null. |
| `announcements` | `category` | `announcement.category` | `delisting`, `rebrand`, and `other` copy. `market_change` → `market_condition` (the stored value in `lib/announcements/rules.ts`; the enum name is `market_condition`). `listing` is an enum value and is not a category the classifier writes. Any other text skips the announcement. |
| `announcements` | `subcategory` | `announcement.subcategory` | Copy. Examples: `futures_delisting`, `spot_delisting`, `rename`, `deposit_withdrawal`, `leverage`. |
| `announcements` | `language` | `announcement.language` | `en` and `fa` copy. Null is filled with `languageOf(title)` from `lib/announcements/classify.ts` (Arabic script → `fa`, otherwise `en`). The check allows only those two. |
| `announcements` | `raw_excerpt` | `announcement.excerpt` | Copy. |
| `announcements` | `fetched_at` | `announcement.fetched_at` | Copy. |
| `announcement_tokens` | `announcement_id` | `announcement_asset.announcement_id` | Copy when the parent announcement is inserted. |
| `announcement_tokens` | `canonical` | `announcement_asset.asset_id` | The one asset for that canonical string. |
| `announcement_tokens` | `symbol_as_written` | `announcement_asset.matched_text` | Copy. Latin hits are the stripped ticker. Persian hits (`lib/announcements/rules.ts`, `PERSIAN_TOKEN_NAMES`) keep the Persian name. |
| `announcement_tokens` | `market` | `announcement_asset.market_type` | `spot`, `futures`, `margin`, or null, which is all `inferMarket` writes. Any other text → null and an exception. `alpha` and `convert` are not inferred today. |
| `announcement_tokens` | `match_confidence` | `announcement_asset.confidence` | `high` and `medium` copy (`lib/announcements/tokens.ts`). Any other text skips the link. `low` exists on the enum and is unused by the current writer. |
| `announcement_cursors` | `source` | `source_cursor.data_source_id` | Not loaded. The cursor is one per feed (`Binance delisting`, `OKX trading updates`, … in `ANNOUNCEMENT_SOURCES`). `source_cursor` is one row per `(data_source_id, job)`. |
| `announcement_cursors` | `next_page` | `source_cursor.cursor` | Would be the page number as text. Not loaded, for the same grain reason. |
| `announcement_cursors` | `backfill_done` | `source_cursor.backfill_done` | Not loaded. |
| `announcement_cursors` | `updated_at` | `source_cursor.updated_at` | Not loaded. |
| `selections` | `id` | `selection.id` | Copy the 12-hex id. Desk and Alpha URLs use `sel=`. |
| `selections` | `name` | `selection.name` | Copy. |
| `selections` | `created_at` | `selection.created_at` | Copy. |
| `selections` | `updated_at` | `selection.updated_at` | Copy. |
| `selection_tokens` | `selection_id` | `selection_item.selection_id` | Copy. |
| `selection_tokens` | `canonical` | `selection_item.asset_contract_id` | One item per asset contract that was actually inserted for that asset. A canonical with zero inserted contracts has no destination row. |
| `selection_tokens` | (none) | `selection_item.added_at` | Set to `selections.created_at`. The link table has no time of its own. |
| `logo_assets` | `canonical` | `logo.asset_id` | The asset for that canonical. |
| `logo_assets` | `symbol` | no destination | Exception when it differs from the asset symbol. The logo is keyed by the canonical. |
| `logo_assets` | `status` | no destination | Stored values are `found`, `missing`, `ambiguous`. `on_cdn` and `unchecked` are computed in `lib/logos/store.ts`, not stored. `logo` has `on_cdn` and no status. |
| `logo_assets` | `name` | no destination on `logo` | Input to `asset.name` under the name rule below. |
| `logo_assets` | `png` | no destination | `BYTEA`. A later object-storage step can set `logo.storage_url`. This DDL has no byte column. |
| `logo_assets` | `svg` | no destination | SVG document text. Same as `png`. |
| `logo_assets` | `source_url` | `logo.source_url` | Copy onto a logo row that has a real `cdn_path`. A Trust Wallet host sets `data_source_id` to `trustwallet`. A Binance asset-catalog URL sets it to `binance`. Any other host leaves `data_source_id` null. |
| `logo_assets` | `contract_address` | no destination | Which contract was used to find the art. Exception text only. |
| `logo_assets` | `chain` | no destination | Same. |
| `logo_assets` | `fetched_at` | `logo.fetched_at` | Copy onto a logo row that is inserted. |
| `fa_catalog` | `exchange` | `exchange_asset_name.exchange_id` | Nobitex, Wallex, Bitpin, Tabdeal, the four catalogs `lib/alpha/store.ts` refreshes. |
| `fa_catalog` | `symbol` | `exchange_asset_name.asset_id` | `canonicalBase(symbol)` must already be an asset. A catalog-only ticker does not create an asset. |
| `fa_catalog` | `fa_name` | `exchange_asset_name.fa_name` | Copy when non-empty. Empty becomes null. |
| `fa_catalog` | `fa_symbol` | `exchange_asset_name.fa_symbol` | Copy when non-empty. The live catalogs and `data/fa_names_reference.csv` leave this empty. The spelled symbol from `fa-generate.ts` is not written. |
| `fa_catalog` | `en_name` | `exchange_asset_name.en_name` | Copy when non-empty. |
| `fa_catalog` | `checked_at` | `exchange_asset_name.updated_at` | Copy. |
| `fa_catalog` | (none) | `exchange_asset_name.origin` | `exchange` for every row this backfill inserts. |
| `rango_tokens` | `blockchain` | no destination | 12-hour cache of Rango `/basic/meta`, replaced wholesale by `lib/alpha/store.ts`. |
| `rango_tokens` | `address` | no destination | Same. |
| `rango_tokens` | `symbol` | no destination | Same. Not a canonical key. |
| `rango_tokens` | `fetched_at` | no destination | Same. `meta.rango_meta_error` still moves to `app_setting`. |
| `alpha_checks` | `canonical` | `dex_check.asset_contract_id` and `asset_contract` | Together with chain and address. If that contract was skipped, the check is an exception. |
| `alpha_checks` | `chain` | same identity | Chain map. An unknown chain skips the check. |
| `alpha_checks` | `contract_address` | same identity | Copy. |
| `alpha_checks` | `onchain_name` | `asset_contract.onchain_name` | Copy when non-empty. Empty stays null. |
| `alpha_checks` | `onchain_symbol` | `asset_contract.onchain_symbol` | Copy when non-empty. Does not by itself set `contract_status`. |
| `alpha_checks` | `name_note` | `asset_contract.status_note` | Appended when non-empty. |
| `alpha_checks` | `rango_supported` | `dex_check.has_market` | Provider `rango`. `yes` → true, `no` → false, `''` → null. |
| `alpha_checks` | `rango_route` | `dex_check.route_found` | Non-empty → true. Empty, `has_market` not null, and `rango_error` empty → false. Otherwise null. |
| `alpha_checks` | `rango_error` | `dex_check.error` | Copy when non-empty. |
| `alpha_checks` | `kyber_route` | `dex_check.route_found` | Provider `kyberswap`. Non-empty → true. Empty and `kyber_error` empty and `checked_at` set → false. Otherwise null. `has_market` stays null. |
| `alpha_checks` | `kyber_impact` | `dex_check.price_impact_1k_pct` | Copy when the text is a finite number. Anything else → null and an exception. |
| `alpha_checks` | `kyber_dexes` | no destination | Pipe-separated DEX names. `top_dex` stays null. The first name is not promoted. |
| `alpha_checks` | `kyber_error` | `dex_check.error` | Provider `kyberswap`. |
| `alpha_checks` | `dex_pairs` | `dex_check.pair_count` | Provider `dexscreener`. Copy when the text is an integer `>= 0`. Otherwise null and an exception. `has_market` is true when the count is &gt; 0, false when it is 0, null when the count is null. |
| `alpha_checks` | `dex_top_url` | `dex_check.top_pair_url` | Copy when non-empty. |
| `alpha_checks` | `dex_top_dex` | `dex_check.top_dex` | Copy when non-empty. This column is one name, unlike `kyber_dexes`. |
| `alpha_checks` | `dex_liquidity` | `dex_check.liquidity_usd` | Finite number `>= 0`, else null and an exception. |
| `alpha_checks` | `dex_volume` | `dex_check.volume_24h_usd` | Same. |
| `alpha_checks` | `dex_created` | `dex_check.pair_created_at` | A timestamp copies. A date-only value becomes that date at 00:00 UTC. Unparseable text → null and an exception. |
| `alpha_checks` | `dex_error` | `dex_check.error` | Provider `dexscreener`. |
| `alpha_checks` | `dex_capped` | `dex_check.results_capped` | Copy the boolean. |
| `alpha_checks` | `checked_at` | `dex_check.checked_at` | Shared by the provider rows that are inserted. A null `checked_at` means the check did not finish: insert no `dex_check` rows. On-chain name and symbol still copy. |

A provider group that is entirely blank (`''` and, for Dexscreener, `dex_capped` false) does not become a `dex_check` row. `''` is the column default, not a measured zero.

`data/cdn_logos.csv` is not one of the 17 tables. It is the other half of the logo backfill: `png_path` → `logo` variant `png`, `svg_path` → `svg`, `black_variant` → `png_black`, with `on_cdn` true and `cdn_path` set to that path. The match is case-insensitive on `asset.symbol`. Stems that are multiplier tickers (`100k_floki`, `1b_babydoge`) do not match an asset symbol and are exceptions.

Columns the old schema does not fill, left at their default or null: `exchange.country`, `exchange.website_url`, `market.url_pattern`, `asset.coingecko_id`, `asset_contract.verified_at`, `listing.delisted_on` (and therefore `listing.status` is never `delisted`), `listing_daily.price_usd`, `logo.sha256`, `logo.width_px`, `logo.height_px`, `logo.storage_url`. `chain.explorer_url` is filled only where `lib/alpha/chains.ts` already has a URL function.

## Backfill order

The future migration emits an exception report (`old_table`, `old_key`, `reason`). That report is not a v3 table. A row in the report is not inserted under a guessed value.

`float8` volume and leverage cast to `numeric` with PostgreSQL's own cast. A value can print with extra digits. There is no per-row rounding choice.

Ids that already appear in URLs or API payloads are copied: `selections.id`, `announcements.id`, `runs.id`. New identity sequences (`asset`, `listing`, `exchange`, …) start after the migration's own inserts.

### 1. Reference tables

Seed these from code, not from a guess about venue metadata.

`exchange` — one row per `EXCHANGES` entry in `lib/columns.ts`. `code` is the lowercase name (`binance`). `name` is the stored text (`Binance`). Tier 1 → `tier1`, tier 2 → `tier2`, tier 3 → `local` (`tierLabel` already calls tier 3 "Local"). `country` and `website_url` stay null.

`market` — one row per `COLUMNS` entry. `type` is the market string. `local_name` comes from `marketLabel`: margin → `تعهدی`, Tabdeal futures → `اهرم حرفه‌ای`, Tabdeal alpha → `Tdex`. Every other market has null `local_name`. `url_pattern` stays null.

`chain` — display name to id:

| Stored `chain` text | `chain.id` | `is_evm` |
| --- | --- | --- |
| Ethereum | `ethereum` | true |
| BSC | `bsc` | true |
| Base | `base` | true |
| Arbitrum | `arbitrum` | true |
| Optimism | `optimism` | true |
| Polygon | `polygon` | true |
| Avalanche | `avalanche` | true |
| Sonic | `sonic` | true |
| Scroll | `scroll` | true |
| zkSync | `zksync` | true |
| linea | `linea` | true |
| hyperevm | `hyperevm` | true |
| fantom | `fantom` | true |
| blast | `blast` | true |
| mantle | `mantle` | true |
| gnosis, xdai | `gnosis` | true |
| Solana | `solana` | false |
| Tron | `tron` | false |
| TON | `ton` | false |
| Bitcoin | `bitcoin` | false |
| Sui | `sui` | false |
| Starknet | `starknet` | false |
| Aptos | `aptos` | false |

`xdai` and `gnosis` are one chain because `lib/alpha/chains.ts` gives them the same Rango id. `explorer_url` is the profile function rewritten with `{address}` (`https://etherscan.io/token/{address}`, `https://tronscan.org/#/token20/{address}`, and the Solscan / Tonviewer / Suiscan / Aptos explorer URLs in that file). Starknet and Bitcoin have no profile URL and stay null. A stored value of `chain:<digits>` or `chain:ct_<digits>` (`normalizeChain` in `lib/collector/chains.ts`) does not match `chain.id`'s pattern. Those contracts are exceptions. They are not given an invented slug.

`data_source`:

| `code` | `kind` | `exchange_id` |
| --- | --- | --- |
| one row per exchange code above | `exchange` | that exchange |
| `binance-alpha` | `exchange` | `binance` |
| `gate`, `bitget` | `aggregator` | null |
| `coingecko` | `reference` | null |
| `kyberswap`, `rango`, `dexscreener` | `dex_data` | null |
| `trustwallet` | `logo` | null |

`chain_source_ref` is seeded from the per-provider maps, which already name one external id per chain: `CG_PLATFORM` in `lib/logos/sources.ts` for `coingecko`, `TW_CHAIN` in the same file for `trustwallet`, and `chainProfile` (`dex`, `kyber`, `rango`) for `dexscreener`, `kyberswap`, and `rango`. `CHAIN_ALIASES` is a global normalizer (`1`, `56`, `ct_501`, `erc20`, …). It is not copied into `chain_source_ref`, because one key is shared by several sources.

### 2. `asset` and `exchange_ticker`

Create one `asset` per distinct `canonical` string in `instruments`, `presence`, `token_contracts`, `announcement_tokens`, `selection_tokens`, `logo_assets`, and `alpha_checks`. `symbol` is that string. This does not split one ticker into two assets, and it does not merge two canonical strings into one asset. `coingecko_id` stays null. The networks client sees a CoinGecko `coinId` and `token_contracts` does not store it.

`asset.name` is NOT NULL. Use a single distinct non-empty English name among `fa_catalog.en_name` (after the symbol folds onto this asset) and `logo_assets.name`. When no English name exists, or more than one distinct name exists, `name` is the symbol itself and the clash is an exception.

`exchange_ticker` is one row per distinct `(instruments.exchange, instruments.base)` whose canonical asset exists. `ticker` is `base`. `asset_id` is the asset for `instruments.canonical`.

`multiplier` comes from `lib/collector/aliases.ts`. A link the collector already stored is kept. A factor is written only when the prefix rule lands on that same canonical:

| Shape | Factor | Examples |
| --- | --- | --- |
| ticker equals canonical | 1 | `PEPE` |
| `1000` + canonical | 1000 | `1000PEPE`, `1000BTT` |
| `1000000` + canonical | 1000000 | `1000000MOG` |
| `1M_` or `1M` + canonical | 1000000 | `1M_PEPE`, `1MBABYDOGE` |
| `1K_` + canonical | 1000 | `1K_SHIB` |
| `1B_` or `1B` + canonical | 1000000000 | `1B_BABYDOGE`, `1BBABYDOGE` |
| `100K_` + canonical | 100000 | `100K_FLOKI` |

The deny list (`1INCH`, `0G`, `2Z`, `4`, `42`, `9`, `1`, `10TA`, `10Y`, `4STOCK`, `67COIN`, `1COIN`, `1DOLLAR`) is not a prefix. Each of those tickers is its own asset with multiplier 1 when it appears as a canonical.

Two explicit aliases do not yield their canonical by stripping one prefix: `1000BTTC` → `BTT`, and `10001000SATS` → `SATS`. The ticker still identifies that asset, because the collector stored the link. `multiplier` is `NOT NULL`, so the factor cannot be left blank, and neither 1 nor 1000 is written. The ticker row is an exception. Listings that need it wait with it.

Any other `base` whose canonical differs and which matches no rule above is the same kind of exception.

Case variants of one ticker on one exchange (`pepe` and `PEPE`) would be two keys. They are exceptions. They are not folded.

A set of instrument rows that share `(exchange, market, base)` and disagree on `canonical` is an exception. Each pair still uses the canonical on its own `instruments` row. Presence's single canonical is not used to pick a winner. When presence's canonical is not that instrument canonical, dates are not blended.

### 3. `asset_contract` and `asset_contract_source`

Group `token_contracts` by `(chain, contract_address)` after the chain map.

When more than one canonical claims that pair, insert nothing. The exception lists the chain, the address, and the canonicals. Downstream selection items and Alpha checks for that address are exceptions too. The unique key `(chain_id, address)` is what makes a guess unsafe.

When the canonicals agree, insert one `asset_contract` on that asset. Empty `contract_address` is the native sentinel (`BTC` on Bitcoin, and the other natives `isNativeAsset` allows). One empty address per chain fits the unique key. Two canonicals with an empty address on the same chain hit the clash rule above.

`asset_contract_source` gets one row per distinct `source` that reported the inserted contract. `first_seen_at` and `last_seen_at` are both `token_contracts.updated_at`.

Status is `ambiguous` when any source row has `ambiguous = true`, or when this asset has more than one inserted address on the same chain. `status_note` lists the sibling addresses. Otherwise status is `unverified`. Several addresses stay on the same asset. They do not become a second asset.

Decimals: the `contract_decimals` row with `checked_at` set wins. Else the agreed `token_contracts.decimals`. `origin` and both notes are appended into `status_note`. `tried_at` is dropped. `verified_at` stays null. A decimals reading is not a verification.

### 4. `listing` and `listing_daily`

One `listing` per `instruments` row that has an exchange, a market, a quote, a symbol, and an `exchange_ticker` (so a flagged multiplier blocks that pair).

Dates: start from the instrument. Blend presence only when the canonicals agree, using the earlier `first_seen`, the later `last_seen`, and the earlier non-null `exchange_listing_date`. That is the same LEAST / GREATEST the upserts already apply. `listed_on_origin` is `exchange` when an exchange date was stored, and `first_seen` when `listed_on` was filled from `first_seen_on`.

`status` is `active` when `last_seen_on` equals the maximum `last_seen_on` of that exchange and market, which is the desk's "fresh" rule (`lib/desk.ts`, `lib/overview.ts`). Every older pair is `suspended` with `delisted_on` null. The check allows that. No delist date is invented. The current product signal for "not on the latest collect" is an older `last_seen`, and the collect does not write a delist date.

An orphan `presence` row whose `(exchange, market, base)` has no instrument is an exception. It has no symbol and no quote, so it cannot be a listing.

`listing_daily` is one row per snapshot, hung on the listing for `(exchange, market, symbol)`. Volume comes from the snapshot. `price_usd` stays null. The instrument's own volume is inserted for `last_seen` only when that day has no snapshot.

`run_id` is set when `snapshots.fetched_at` equals exactly one `run.started_at` for a `listings` job. Zero matches or several matches leave `run_id` null and add an exception. Seed collects are not `listings` runs, so their snapshots keep a null `run_id`.

Snapshot `canonical`, `base`, `quote`, or `listing_date` that disagrees with the listing is an exception beside the daily row. The row is still stored on that pair.

The desk and the overview then collapse pairs: one cell per canonical, summed volume, min presence dates, distinct-canonical counts. That collapse stays a query. It is not how the rows are stored. `listing_current` is the per-pair read.

### 5. Announcements

Insert `announcement` with the category rename `market_change` → `market_condition`, the global URL rule, and `languageOf` for a null language. Then `announcement_asset` for tokens whose parent was inserted. The current primary key is already one row per `(announcement_id, canonical)`, and this backfill uses one asset per canonical, so the new primary key `(announcement_id, asset_id)` does not have to drop a second match. A later manual merge of two canonicals onto one asset would keep the higher `confidence` and list the other `matched_text` as an exception.

`announcement_cursors` are not inserted. Each feed in `ANNOUNCEMENT_SOURCES` has its own `next_page`, and several feeds share an exchange (`Binance delisting`, `Binance maintenance`, `Binance news`). Putting them on `(binance, 'announcements')` would keep one page and drop the others. The exception report lists `source`, `next_page`, `backfill_done`, and `updated_at` for every cursor.

### 6. `exchange_asset_name`

From `fa_catalog` only, origin `exchange`. Skip a row whose `fa_name`, `fa_symbol`, and `en_name` are all empty. Skip a symbol that does not fold onto an asset already created in step 2.

The primary key is `(exchange_id, asset_id)`. `PEPE` and `1000PEPE` on one venue are one row. When the non-empty names agree, insert that name. When they differ, insert nothing for that pair and list both rows as an exception.

`data/fa_names_reference.csv` is the generator's training set. It is not a catalog scrape and it is not loaded here. Names produced by `lib/alpha/fa-generate.ts` stay computed at read time. `origin = 'generated'` is not written by this backfill.

### 7. `selection`, `logo`, `dex_check`

`selection` copies `selections` including ids.

`selection_item` expands each `selection_tokens.canonical` to every `asset_contract` inserted for that asset. `added_at` is `selections.created_at`. A canonical with no inserted contract (no contract in the old data, or a contract skipped as a clash) produces no item. The exception names the selection id and the canonical. Alpha today still shows that ticker once, with no network (`lib/alpha/store.ts`).

`logo` rows come from `data/cdn_logos.csv` where the stem equals an asset symbol: one row per non-empty path, `on_cdn` true. `logo_assets` bytes do not fill `storage_url` in this step. There is no object-storage URL yet, and a CDN file and a `BYTEA` blob can disagree. Both facts are exceptions: the bytes, and the contract and chain that were used to fetch them. `status` of `missing` or `ambiguous` is an exception so a later job can tell "we looked" from "no row". A `found` logo whose asset has no CDN path is an exception, because `cdn_path` is NOT NULL and a path is not invented from the ticker.

`dex_check` splits one `alpha_checks` row into up to three rows (Rango, KyberSwap, Dexscreener) under the rules in the mapping table. They share `checked_at`. The table is append-only, so this backfill writes the current overwritten snapshot as the first history row, not a reconstructed history. `kyber_dexes` is an exception and does not become `top_dex` or `error`.

`onchain_name` and `onchain_symbol` are copied onto the contract in this step, beside the contract insert. `contract_status` is left as step 3 set it. `symbol_mismatch` remains a flag `buildFlags` computes with `symbolsMatch` (case-folded equality). The backfill does not promote that flag over `ambiguous`.

### Jobs, beside that order

`run` rows are inserted for `collect` (job `listings`), `networks`, and `announcements`. `seed` runs are exceptions. The instruments a seed wrote are already in `instruments` and are loaded in step 4. The seed run's audit row is what is held back. `ok_sources` and `failed_sources` have no columns. `run.status` uses the derivation in the mapping table.

`run_source` is inserted only when a `source_results` label maps to a `data_source` and no other label in that same run maps to it.

| Label | `data_source.code` |
| --- | --- |
| `Binance spot`, `Binance futures`, `Binance alpha` | `binance` |
| `OKX spot`, `OKX futures` | `okx` |
| `Bybit spot`, `Bybit futures`, `Bybit alpha` | `bybit` |
| `CoinEx` | `coinex` |
| `LBank` | `lbank` |
| `Ourbit` | `ourbit` |
| `Bitunix` | `bitunix` |
| `Nobitex spot`, `Nobitex margin`, `Nobitex convert` | `nobitex` |
| `Wallex spot`, `Wallex margin`, `Wallex convert` | `wallex` |
| `Bitpin spot`, `Bitpin margin`, `Bitpin convert` | `bitpin` |
| `Tabdeal spot`, `Tabdeal futures`, `Tabdeal alpha`, `Tabdeal convert` | `tabdeal` |
| `Binance Alpha contracts` | `binance-alpha` |
| `Gate currencies` | `gate` |
| `Bitget coins` | `bitget` |
| `CoinGecko platforms` | `coingecko` |

A collect run records several Binance labels, so those `source_results` rows collide on `(run_id, binance)` and are exceptions. `CoinEx`, `LBank`, `Ourbit`, and `Bitunix` have one label each and can be inserted. A networks run has one label each for `binance-alpha`, `gate`, `bitget`, and `coingecko`, so those four can be inserted. `Contract decimals` and `seed csv` are not external systems and are exceptions. Announcement labels are feed names (`Binance delisting`, and the rest of `ANNOUNCEMENT_SOURCES`). Several feeds share an exchange, so those `run_source` rows are exceptions, same as the cursors.

Logo fetch and Alpha checks do not write `runs` today. `run.job` allows `logos` and `alpha_checks`. No history rows are created for them.

## What has to switch later

Readers and writers of the 17 tables. Pages do not query Postgres. They call the API routes, which call these modules.

| Old table | Reads | Writes | Routes and pages |
| --- | --- | --- | --- |
| `instruments` | `lib/desk.ts` `loadBoard` (fresh `last_seen`, joined to presence); `lib/overview.ts` (counts and 7/30-day dates); `lib/logos/store.ts` (distinct canonical); `lib/collector/networks.ts` (which canonicals to keep); `lib/announcements/store.ts` (known tickers); `lib/announcements/query.ts` (listed-on filter) | `lib/collector/store.ts` `storeRun` | `GET /api/board`, `GET /api/token/[token]`, `GET /api/overview`, `GET /api/cron`. Pages `/`, `/token/[token]`, `/overview`. Scripts `scripts/collect.ts`, `scripts/seed.ts`. |
| `presence` | `lib/desk.ts`, `lib/overview.ts` | `lib/collector/store.ts` | Same desk and overview routes and pages. The cron that writes it is `GET /api/cron`. |
| `snapshots` | no page and no API reads it | `lib/collector/store.ts` | `GET /api/cron`, `scripts/collect.ts`. History is stored and not shown. |
| `runs` | `lib/desk.ts` (latest `collect` or `seed`); `lib/overview.ts` (join for the last ok source) | `lib/collector/store.ts` (`collect`, `seed`); `lib/collector/networks.ts` (`networks`); `lib/announcements/store.ts` (`announcements`) | Desk and overview APIs. Crons `GET /api/cron`, `GET /api/cron/networks`, `GET /api/cron/announcements`. |
| `source_results` | `lib/desk.ts` (rows for that latest run); `lib/overview.ts` (`status = ok` and kind `collect` or `seed`) | the same three writers | Same. |
| `meta` | `lib/desk.ts` (`rial_per_usdt`, `toman_per_usdt`, `price_notes`); `lib/alpha/store.ts` (`fa_catalog_error`, `rango_meta_error`) | `lib/collector/store.ts`, `lib/alpha/store.ts` | Desk APIs and pages. Alpha reads it inside `GET /api/alpha/checklist` and `POST /api/alpha/check`. |
| `token_contracts` | `lib/desk.ts` (networks on the board and the token page); `lib/logos/store.ts`; `lib/alpha/store.ts`; `lib/collector/decimals.ts`; `lib/collector/networks.ts` | `lib/collector/networks.ts` (replace one source); `lib/collector/decimals.ts` (copy decimals back) | `GET /api/board`, `GET /api/token/[token]`, `GET /api/cron/networks`, logo routes, Alpha routes. Pages `/`, `/token/[token]`, `/alpha`. Script `scripts/networks.ts`. |
| `contract_decimals` | `lib/alpha/store.ts`, `lib/logos/store.ts`, `lib/collector/decimals.ts`, `lib/collector/networks.ts` | `lib/collector/decimals.ts` | Alpha and logo routes, `GET /api/cron/networks`. Script `scripts/decimals.ts`. |
| `announcements` | `lib/announcements/query.ts`, `lib/announcements/store.ts` (reclassify), `lib/overview.ts` (count published in 7 days), `scripts/announcements.ts` | `lib/announcements/store.ts` | `GET /api/announcements`, `GET /api/overview`, `GET /api/cron/announcements`. Pages `/announcements`, `/overview`. |
| `announcement_tokens` | `lib/announcements/query.ts` | `lib/announcements/store.ts` | `GET /api/announcements`, page `/announcements`. |
| `announcement_cursors` | `lib/announcements/store.ts` `loadCursor` | `lib/announcements/store.ts` | `GET /api/cron/announcements` only. |
| `selections` | `lib/logos/store.ts` | `lib/logos/store.ts` | `GET/POST /api/selections`, `GET/PUT /api/selections/[id]`. The desk (`components/board.tsx`, `components/logo-bar.tsx`) and Alpha (`/alpha?sel=`) both carry the id. |
| `selection_tokens` | `lib/logos/store.ts`; Alpha loads the canonical list through `getSelection` | `lib/logos/store.ts` | Selection routes, then `GET /api/alpha/checklist`, `POST /api/alpha/check`, `GET /api/alpha/export`, and the logo routes, which expand those canonicals. |
| `logo_assets` | `lib/logos/store.ts`, `lib/alpha/store.ts` (status and whether bytes exist) | `lib/logos/store.ts` | `GET /api/logos/status`, `POST /api/logos/fetch`, `GET /api/logos/asset/[canonical]`, `POST /api/logos/export`. Desk logo bar. Alpha reads status for flags. |
| `fa_catalog` | `lib/alpha/store.ts` | `lib/alpha/store.ts` (replace one exchange) | Alpha checklist, check, and export. Page `/alpha`. |
| `rango_tokens` | `lib/alpha/store.ts` | `lib/alpha/store.ts` (replace the whole cache) | `POST /api/alpha/check` refreshes it. The checklist read uses it while building rows. |
| `alpha_checks` | `lib/alpha/store.ts` | `lib/alpha/store.ts` (`saveCheck` overwrites; reset sets `checked_at` null) | `GET /api/alpha/checklist`, `POST /api/alpha/check`, `GET /api/alpha/export`. Page `/alpha`. |

`scripts/migrate.ts` and `ensureSchema` apply `SCHEMA_SQL`. Pointing them at `schema-v3.sql` is a cutover, not something this directory does.

Switching the desk query is part of the work. `loadBoard` groups by canonical and sums `volume_usd` across quotes, and it reads dates from `presence`. `loadOverview` counts distinct canonicals. `listing_current` is one row per pair. Those pages keep their meaning only if the new queries aggregate on purpose.

## Open questions

1. **Where exceptions live.** The DDL has no quarantine table. The plan is a report the migration writes and a human reviews. A table would be a schema change on top of the approved DDL.
2. **One ticker, several projects.** `asset.symbol` is not unique so that a later edit can split `DNA` into two assets. This backfill will not split. Who does, and what happens to the listings and the selection that used the shared canonical, is undecided.
3. **One contract, several canonicals.** The contract is omitted. There is no row to attach the losing canonical to, and no table to hold the skipped address.
4. **Multipliers that are not a clean prefix.** `1000BTTC` → `BTT` and `10001000SATS` → `SATS` are real links with no defensible factor. `multiplier` cannot be null, so those tickers and their listings are held out until someone sets the factor.
5. **Stale pairs.** Older `last_seen` becomes `suspended` with a null `delisted_on`. Calling them `delisted` needs a date the collector does not store. The check requires the date.
6. **A selection ticker with no contract.** `selection_item.asset_contract_id` is NOT NULL. Alpha currently still lists that ticker. The backfill drops the membership.
7. **Logos we looked up and did not find, and logos that exist only as bytes.** `logo` has no status, and `cdn_path` is NOT NULL. `missing`, `ambiguous`, and a `found` blob with no CDN path have no row. `storage_url` waits on an object store that is not chosen here. `png_black` exists only in `data/cdn_logos.csv`.
8. **CDN files named like multiplier tickers.** `crypto/100k_floki.png` does not match asset `FLOKI`. Attaching it to FLOKI would hide a dedicated FLOKI file when both exist.
9. **`kyber_dexes`.** The pipe-separated list has no column. `top_dex` is a single name and stays empty for Kyber.
10. **Decimal retries.** `tried_at` with a null `checked_at` is how the reader knows to try again. Nothing in v3 stores that clock.
11. **Rango's token book.** `rango_tokens` is a 12-hour bulk cache keyed by Rango's own chain id and address. `dex_check` stores a per-contract quote, not that book.
12. **`runs.kind = 'seed'`.** It is not one of `listings | networks | announcements | logos | alpha_checks`. `collect` → `listings` is the map proposed here. Seed runs stay out. Logo fetch and Alpha checks are legal job names and have no historical runs.
13. **Grain of `run_source` and `source_cursor`.** Today one collect writes `Binance spot` and `Binance futures` as two results, and announcements keep a page cursor per feed. Both new tables are one row per data source. Most of those rows cannot be loaded without dropping a sibling.
14. **Announcement URL uniqueness.** Today the unique key is `(exchange, source_url)`. v3 makes `url` unique on its own. A shared URL keeps the smallest id.
15. **Unfilled reference columns.** `asset.coingecko_id`, `exchange.country`, `exchange.website_url`, and `market.url_pattern` have no current column. Numeric chain ids in `CHAIN_ALIASES` are not loaded into `chain_source_ref` because they are not tied to one provider.
16. **`chain:<id>` rows.** They fail the `chain.id` check. They are skipped rather than given a slug.
17. **Desk and overview aggregates.** Confirm the pages still count distinct assets and still sum quote volume, after listings are stored per pair.
18. **Listing-date history.** `snapshots.listing_date` can change from day to day. `listing.listed_on` keeps one date.
19. **`symbol_mismatch` and `invalid`.** Nothing in the old tables stores those statuses. The checklist computes the symbol flag at read time. The backfill leaves status at `unverified` or `ambiguous`.
20. **Generated Persian.** `fa_name` / `fa_symbol` with `origin = 'generated'` are produced per checklist row and are not in `fa_catalog`. This backfill does not materialize them.
21. **Two Persian names for one asset on one exchange.** `exchange_asset_name` is keyed by asset, so `PEPE` and `1000PEPE` collapse. Differing strings are held out. The approved key cannot store both.
22. **`dex_created` dates.** A date with no time becomes midnight UTC.
23. **`asset.name`.** With no single English name, the name is the ticker string.
24. **FX in `app_setting`.** `rial_per_usdt` and `toman_per_usdt` become JSON numbers. There is no dedicated rate table.
25. **Native contracts.** An empty `address` is the sentinel, one per chain. A different sentinel (`native`, or no row) would be a different rule.
26. **`float8` to `numeric`.** The cast can change the printed form. No rounding rule is chosen here.
