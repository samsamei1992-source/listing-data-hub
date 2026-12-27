# Listing Desk data model v3.2

[`schema-v3.sql`](schema-v3.sql) is the DDL (PostgreSQL 16, 28 tables, 2 views). The picture of that DDL is [`data-model-v3.svg`](data-model-v3.svg) and [`data-model-v3.png`](data-model-v3.png): primary keys in bold, foreign keys in italic, `*` = NOT NULL, `U` = unique. That drawing does not yet show `asset_contract.tried_at`, `dex_check.dex_names`, `nobitex_content`, or `rango_token`; those objects are in the DDL. The app writes and reads schema `v3` only. [`MIGRATION.md`](MIGRATION.md) is the cutover: how the old public tables move to `archive_public`, and which environment variables can be removed.

v3.2 freezes an Alpha batch in place. There is one export per batch. `alpha_batch.exported_at` is set once, and `status` becomes `exported`. Each included item stores the values that were sent in `x_*` columns and `frozen_at`. A later edit to the live logo or the live Persian name does not rewrite that batch. Sending the same tokens again starts a new batch. A DEX check is not part of that freeze.

`logo` and `logo_file` are Token identity. In `schema-v3.sql` they follow `asset_contract_source`. The DDL comment is that logos belong to the token: `logo_file` is the immutable versions, `logo` is the current pointer and status. The diagram draws both tables in the Token identity cluster. Alpha workflow is `alpha_batch` and `alpha_batch_item`. The item's `x_logo_png_file_id` and `x_logo_svg_file_id` store the file versions that were sent. The batch does not own the logo tables, and it does not store Kyber, Rango, or Dexscreener check ids.

`dex_check` is the DEX markets group. DEX is its own market. The desk does not track every DEX token. A check runs on demand for any `asset_contract` already stored, and records whether that contract exists on a DEX plus liquidity, volume, and slippage (`price_impact_1k_pct`). One row is one contract, one provider, one check. `run_id` references `run`, and that job is `dex_checks` (`listings`, `networks`, `announcements`, and `logos` are the other legal jobs). The diagram draws `dex_check` in its own cluster, with a foreign key from `run`. The checklist can read `dex_check_latest` while it is open. The export does not store those rows.

Schema `v3` is the app's schema. Collectors write it directly. There is no `READ_SCHEMA` switch and no `db:migrate-v3` rebuild from `public`. `ensureV3` creates the schema when it is missing and seeds reference data. It does not replay listings. The 18 old public tables are moved aside with `npm run db:archive-public`, described in [`MIGRATION.md`](MIGRATION.md).

Every open question on this model is resolved. Questions 2 and 17 were decided by Meisam. The rest use the defaults at the end of this file.

The column list below is the old `public` schema those tables came from. It is the map of what was loaded. The live tables are in [`schema-v3.sql`](schema-v3.sql). `nobitex_content` and `rango_token` were added there so the Nobitex catalog and the Rango token cache have a home in v3.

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

`exchange` and `market` are free text. The closed list (12 exchanges, markets `spot` / `futures` / `margin` / `alpha` / `convert`, tiers 1 / 2 / 3) lives in `lib/columns.ts`. Bybit linear perpetuals are stored as the text `futures`. A typo would not fail a constraint.

Contracts are duplicated once per source. `token_contracts` is keyed by `(canonical, chain, contract_address, source)`, so Binance Alpha, Gate, Bitget, and CoinGecko each keep their own copy, including their own `decimals` and `decimals_note`. `contract_decimals` stores the same decimals again, keyed only by `(chain, contract_address)`, plus `origin`, `checked_at`, and `tried_at`.

`alpha_checks` is one row per `(canonical, chain, contract_address)`. Every result column except `dex_capped` and `checked_at` is `TEXT NOT NULL DEFAULT ''`, so "not checked" and "checked, empty" look the same unless `checked_at` is set. Rango, KyberSwap, and Dexscreener share the row. A new check overwrites the old one. There is no history. On-chain name and symbol live here, not on the contract. The flags the checklist shows (`symbol_mismatch`, `fa_missing`, `decimals_unread`, and the rest) are computed in `buildFlags` (`lib/alpha/text.ts`) and are not stored.

`logo_assets.png` is `BYTEA` and `logo_assets.svg` is the SVG document, on one row per ticker, with one status for both files. The company CDN inventory is a file, `data/cdn_logos.csv`, not a table. `png_black` exists only in that CSV.

Persian names, logos, and announcement links are all keyed by the ticker string. `fa_catalog` is `(exchange, symbol)`. `logo_assets` is one row per `canonical`, so two chains cannot have two logos. `announcement_tokens` stores `canonical` with no asset id. Generated Persian (`lib/alpha/fa-generate.ts`) is applied when the checklist is read and is not in `fa_catalog`.

## Conventions v3.2 follows

The header of `schema-v3.sql` is the rule list. Applied to this model:

- Table names are singular `snake_case` (`asset`, `listing_daily`). The current names are plural.
- An entity gets a surrogate `id`. A pure link table gets a composite primary key (`asset_contract_source`, `announcement_asset`, `run_source`, `source_cursor`, `exchange_asset_name`). `alpha_batch_item` has its own `id` because `asset_contract_id` is optional, and a unique key `NULLS NOT DISTINCT` on `(alpha_batch_id, asset_id, asset_contract_id)`. `logo` is the current pointer, primary key `(asset_id, variant)`. `logo_file` is an immutable version, unique on `(asset_id, variant, sha256)`.
- A foreign key column is named `<table>_id` and is indexed. `listing` also has composite foreign keys so `market_id` and `exchange_ticker_id` belong to the same `exchange_id`.
- `*_at` is `timestamptz`. `*_on` is `date` (`listed_on`, `first_seen_on`, `last_seen_on`, `delisted_on`).
- Money and volume are `numeric`, with a check that volume is `>= 0` and leverage and the ticker multiplier are `> 0`. `decimals` is a `smallint` from 0 to 36.
- A closed list is a Postgres enum. An open list is a lookup table.

| Enum | Values |
| --- | --- |
| `exchange_tier` | `tier1`, `tier2`, `local` |
| `market_type` | `spot`, `futures`, `margin`, `alpha`, `convert` |
| `listing_status` | `active`, `suspended`, `delisted` |
| `delist_origin` | `disappeared`, `announcement`, `exchange_api`, `manual` |
| `date_origin` | `exchange`, `first_seen`, `exchange_api` |
| `contract_status` | `unverified`, `verified`, `ambiguous`, `symbol_mismatch`, `invalid` |
| `contract_kind` | `native`, `token` |
| `value_origin` | `exchange`, `generated`, `manual` |
| `logo_variant` | `png`, `svg`, `png_black` |
| `logo_status` | `found`, `missing`, `ambiguous` |
| `batch_status` | `draft`, `checking`, `ready`, `exported`, `listed`, `cancelled` |
| `item_decision` | `pending`, `include`, `exclude` |
| `review_status` | `open`, `resolved`, `ignored` |
| `ann_category` | `delisting`, `rebrand`, `market_condition`, `listing`, `other` |
| `match_confidence` | `high`, `medium`, `low` |
| `run_status` | `running`, `ok`, `partial`, `failed` |
| `source_kind` | `exchange`, `aggregator`, `dex_data`, `logo`, `chain_rpc`, `reference` |

Lookup tables: `exchange`, `market`, `chain`, `data_source`. `chain_source_ref` is the id a provider uses for a chain (`56`, `BSC`, `ETH`).

- A mutable row has `created_at` and `updated_at`. Reference rows that are not updated in place have `created_at` only (`exchange`, `market`). `chain`, `data_source`, `asset_contract_source`, `exchange_ticker`, `announcement`, `logo`, `logo_file`, `dex_check`, `run`, `run_source`, and `listing_daily` do not carry both audit columns. `alpha_batch` has `created_at`, `updated_at`, and `exported_at`. `alpha_batch_item` has `added_at` and `frozen_at`. `review_item` has `created_at` and `resolved_at`. `dex_check`, `listing_daily`, and `logo_file` are facts that are not updated in place. `logo.checked_at` is when the pointer was recorded. `logo_file.fetched_at` is when that version was fetched.
- `asset.symbol` is indexed and is not unique. Two projects may share a ticker. `asset_contract.kind` is `token` or `native`. `address` is null exactly when `kind = 'native'`. A partial unique index allows one native per chain. `UNIQUE (chain_id, address)` still makes one token contract belong to one asset. Postgres treats nulls as distinct in that unique constraint, so the partial index is what enforces a single native.
- `listing` checks: `last_seen_on >= first_seen_on`; `listed_on` and `listed_on_origin` are both null or both set; `status = 'delisted'` exactly when `delisted_on` is set; `delisted_on` and `delisted_origin` are both null or both set; `delisted_origin = 'announcement'` requires `delist_announcement_id`. An active listing may still hold `delist_announcement_id` as a pending delist. `suspended` still has a null delist date. `exchange_api` and `manual` are for later writers. This backfill uses `disappeared` and `announcement`.
- `logo` and `logo_file` are Token identity, created after `asset_contract_source`. `logo` is the current pointer: `status`, optional `logo_file_id`, `cdn_path`, `on_cdn`, `checked_at`. `status = 'found'` requires a `logo_file_id` or `on_cdn`. `missing` means the lookup ran and stored nothing. The bytes live on `logo_file` (`content` `bytea`, SVG as UTF-8), which also requires `sha256` and allows `storage_url` later. A `logo_file` row requires `content` or `storage_url`. The same hash is not stored twice for one asset and variant. A frozen item points at the exact `logo_file` ids in `x_logo_png_file_id` and `x_logo_svg_file_id`. It does not follow `logo.logo_file_id` after `frozen_at`, and it does not own the logo tables.
- On export, `alpha_batch.exported_at` is set once and `status` becomes `exported`. `alpha_batch_item.frozen_at` is set only when `decision = include` and `x_chain_id`, `x_contract_kind`, `x_decimals`, `x_symbol`, `x_fa_name`, and `x_fa_symbol` are all non-null. `x_decimals` is 0–36. When `x_contract_kind` is set, it is `native` exactly when `x_address` is null. `x_en_name`, `x_fa_origin`, and the logo columns are filled when the route has them. The check does not require them. There is no `alpha_export` table.
- `dex_check` is DEX markets. It references `asset_contract` and, optionally, `run`. It does not reference `alpha_batch`. `run.job` is `listings`, `networks`, `announcements`, `logos`, or `dex_checks`.
- `review_item` is the quarantine row. `kind` names the case, `payload` keeps the raw source, `subject_table` / `subject_id` point at a v3 row when one was inserted, and `status` moves `open` → `resolved` or `ignored` with `resolved_at` set. Every case this document used to call an exception is a `review_item`, not a file beside the migration.
- Views `listing_current` and `dex_check_latest` are the read shapes for "the pair as of the latest day" and "the latest check per contract per provider". `listing_current` exposes `status`, so a delisted pair is distinguishable from an active one.

## Old column → new column

"No destination" means the approved DDL has no column for that value. Where a rule says the row is an exception, the migration inserts `review_item` and does not invent the value. The kind names are in the backfill section.

| Old table | Old column | Destination | Rule |
| --- | --- | --- | --- |
| `runs` | `id` | `run.id` | Copy the bigint. `seed` runs are not inserted, so those ids are unused. |
| `runs` | `started_at` | `run.started_at` | Copy. |
| `runs` | `finished_at` | `run.finished_at` | Copy. Null stays null. |
| `runs` | `kind` | `run.job` | `collect` → `listings`. `networks` → `networks`. `announcements` → `announcements`. `seed` has no `run.job` value. |
| `runs` | `ok_sources` | no destination | Count of `source_results` with `status = ok`. `run` does not store the count. |
| `runs` | `failed_sources` | no destination | Count of `source_results` with `status = fail`. |
| `runs` | (none) | `run.status` | Derived, because the old row has no status. `finished_at` null → `running`. Both counts &gt; 0 → `partial`. `failed_sources` &gt; 0 and `ok_sources` = 0 → `failed`. Otherwise `ok`. |
| `source_results` | `run_id` | `run_source.run_id` | When the parent run is inserted. One `run_source` per `(run_id, data_source_id)`, including when several labels share that source in that run. |
| `source_results` | `source` | `run_source.data_source_id` | Free-text fetcher label. Map in the backfill section. Labels that share one `data_source` inside one run fold into that one row. |
| `source_results` | `status` | `run_source.status` | Each label: `ok` → `ok`, `fail` → `failed` (`lib/collector/types.ts` writes `fail`; the enum value is `failed`). Any other text is an exception and that label is not folded. The row is `failed` when any folded label is `failed`, and `ok` when every folded label is `ok`. |
| `source_results` | `row_count` | `run_source.row_count` | Sum of the folded labels when every one of them has a non-null `row_count`. If any is null, the column is null. Each label's own count stays in `detail`. |
| `source_results` | `detail` | `run_source.detail` | Lists every folded label with its status, its row count, and its old `detail` text. A single-label source uses the same shape. |
| `instruments` | `exchange` | `listing.exchange_id` | Lowercase code: `Binance` → `binance`, and the same for OKX, Bybit, Coinbase, CoinEx, LBank, Ourbit, Bitunix, Tabdeal, Bitpin, Wallex, Nobitex. Any other text is an exception and the pair is skipped. |
| `instruments` | `market` | `listing.market_id` | Must be `spot`, `futures`, `margin`, `alpha`, or `convert`, matching `lib/columns.ts`. Any other text is an exception and the pair is skipped. |
| `instruments` | `symbol` | `listing.symbol` | The exchange pair id (`PEPEUSDT`). Unique with `market_id`. |
| `instruments` | `base` | `exchange_ticker.ticker`, then `listing.exchange_ticker_id` | The exchange spelling, including `1000PEPE`. |
| `instruments` | `canonical` | `asset.symbol`, then `exchange_ticker.asset_id` | One asset per distinct canonical string. The column is already folded by `canonicalBase` when the collector writes it. |
| `instruments` | `quote` | `listing.quote_ticker` | Copy. An empty quote skips the listing. |
| `instruments` | `exchange_listing_date` | `listing.listed_on`, `listing.listed_on_origin` | A date → `listed_on` and origin `exchange`. Null → `listed_on` = `first_seen_on` and origin `first_seen` (the display rule in `lib/desk.ts` and `lib/overview.ts`). A Nobitex content `listingDate` that is earlier than that date, or that replaces a `first_seen` date, sets origin `exchange_api`. The calendar day is `Asia/Tehran`. |
| `instruments` | `first_seen` | `listing.first_seen_on` | See the presence rule. The instrument date is the base. |
| `instruments` | `last_seen` | `listing.last_seen_on`, and the delist columns | See the presence rule. A pair whose `last_seen_on` is behind the latest collect day of that exchange and market is `status = delisted`. `delisted_on` is the earliest later `last_seen` on that market (the first collect day the pair was absent; `seenOn` is the collect's UTC day). If no later day exists, `delisted_on` is the day after `last_seen_on`. `delisted_origin` is `disappeared` until a matching delisting announcement upgrades it. |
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
| `snapshots` | `listing_date` | no destination | Per-day listing dates are dropped. `listing.listed_on` and `listed_on_origin` are the only date kept. A snapshot date that differs is not a `review_item`. |
| `snapshots` | `volume_quote` | `listing_daily.volume_quote` | Preferred over the instrument volume for that day. |
| `snapshots` | `volume_usd` | `listing_daily.volume_usd` | Same. |
| `snapshots` | `fetched_at` | no destination | Sets `listing_daily.run_id` when it equals exactly one inserted `run.started_at` whose job is `listings`. Otherwise `run_id` is null and the row is an exception. |
| `meta` | `key` | `app_setting.key` | Copy the key text. Known keys: `rial_per_usdt`, `toman_per_usdt`, `price_notes` (`lib/collector/store.ts`); `fa_catalog_error`, `rango_meta_error` (`lib/alpha/store.ts`). Unknown keys are copied too. |
| `meta` | `value` | `app_setting.value` | JSON number when the key is `rial_per_usdt` or `toman_per_usdt` and the text is a finite number (the parse `lib/desk.ts` already uses). Any other value is a JSON string. An FX value that does not parse is stored as a JSON string and listed as an exception. |
| `meta` | `updated_at` | `app_setting.updated_at` | Copy. |
| `token_contracts` | `canonical` | `asset_contract.asset_id` | The asset created for that canonical string. |
| `token_contracts` | `chain` | `asset_contract.chain_id` | Display name → `chain.id` in the chain table below. `chain:<id>` and any unknown name are exceptions. The contract is skipped. |
| `token_contracts` | `contract_address` | `asset_contract.address`, `asset_contract.kind` | A non-empty address is `kind = token` and is copied as stored. EVM `0x` addresses are already lowercased by `normalizeContract`. An empty address is the native case: `kind = native`, `address` null. One native per chain. |
| `token_contracts` | `source` | `asset_contract_source.data_source_id` | `binance-alpha`, `gate`, `bitget`, `coingecko`. Any other source is an exception and that provenance row is skipped. |
| `token_contracts` | `ambiguous` | `asset_contract.status` | Any `true` for the inserted contract → `ambiguous`. Otherwise `unverified`. There is no boolean column. |
| `token_contracts` | `decimals` | `asset_contract.decimals` | Used only when `contract_decimals` has no non-null reading and every source row for that contract agrees. Two non-null values → null and an exception. A null is not a disagreement. |
| `token_contracts` | `decimals_note` | `asset_contract.status_note` | Appended, labeled, with the decimals note and the on-chain name note. |
| `token_contracts` | `updated_at` | `asset_contract_source.first_seen_at`, `asset_contract_source.last_seen_at` | Both timestamps are this column. The old row has a single time. |
| `contract_decimals` | `chain` | `asset_contract` identity | With `contract_address`. No column of its own. |
| `contract_decimals` | `contract_address` | `asset_contract` identity | Same. |
| `contract_decimals` | `decimals` | `asset_contract.decimals` | Copied when the only non-null value is between 0 and 36. A null with a note does not disagree with that value. Outside 0–36 → null and an exception. Two non-null values → null and an exception. |
| `contract_decimals` | `note` | `asset_contract.status_note` | Appended. |
| `contract_decimals` | `origin` | no destination | Text such as `eth_call`, `solana-mint`, `tron-trc20`, `sui-graphql`, `aptos`, `tonapi`, or `exchange:…` is appended into `status_note`. |
| `contract_decimals` | `checked_at` | `asset_contract.verified_at` | The gate for a final decimals reading. When this timestamp is set and the decimals are copied, `verified_at` copies it. A null `checked_at` leaves `verified_at` null. |
| `contract_decimals` | `tried_at` | `asset_contract.tried_at` | Retry clock. Copied even when the reading is not final, so a later check knows when it last tried. |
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
| `announcement_tokens` | `match_confidence` | `announcement_asset.confidence` | `high`, `medium`, and `low` copy (`lib/announcements/tokens.ts`). `low` is stored and hidden from chips, token search, and the Nobitex filter. Any other text skips the link. |
| `announcement_cursors` | `source` | `source_cursor.data_source_id` and `source_cursor.feed` | Loaded. The cursor is one per feed (`Binance delisting`, `OKX trading updates`, … in `ANNOUNCEMENT_SOURCES`). `feed` is that source name. `data_source_id` is the exchange the feed belongs to. `job` is `announcements`. The primary key is `(data_source_id, job, feed)`. |
| `announcement_cursors` | `next_page` | `source_cursor.cursor` | The page number as text. |
| `announcement_cursors` | `backfill_done` | `source_cursor.backfill_done` | Copy. |
| `announcement_cursors` | `updated_at` | `source_cursor.updated_at` | Copy. |
| `selections` | `id` | `alpha_batch.id` | Copy the 12-hex id. Desk and Alpha URLs keep `?sel=`. |
| `selections` | `name` | `alpha_batch.name` | Copy. |
| `selections` | `created_at` | `alpha_batch.created_at` | Copy. |
| `selections` | `updated_at` | `alpha_batch.updated_at` | Copy. |
| `selections` | (none) | `alpha_batch.status` | `draft`. No stored status exists, and there is no export history to justify `exported`. |
| `selection_tokens` | `selection_id` | `alpha_batch_item.alpha_batch_id` | Copy. |
| `selection_tokens` | `canonical` | `alpha_batch_item.asset_id` | One row per saved ticker. `asset_contract_id` stays null: the selection stores a ticker, not a network. A ticker with no contract is kept. |
| `selection_tokens` | (none) | `alpha_batch_item.decision` | `pending`. The old row has no include/exclude choice. |
| `selection_tokens` | (none) | `alpha_batch_item.decision_note` | Null. |
| `selection_tokens` | (none) | `alpha_batch_item.added_at` | `selections.created_at`. The link table has no time of its own. |
| `logo_assets` | `canonical` | `logo.asset_id` and `logo_file.asset_id` | The asset for that canonical. One `logo` pointer per variant. A `logo_file` row only when bytes exist. |
| `logo_assets` | `symbol` | no destination | `review_item` kind `logo_symbol` only when it differs from `canonical` after an uppercase fold. `hfof` and `HFOF` are the same symbol. The logo is keyed by the canonical. |
| `logo_assets` | `status` | `logo.status` | Stored `found`, `missing`, and `ambiguous` copy onto the pointer. `on_cdn` and `unchecked` stay computed in `lib/logos/store.ts` until the logo route flips. No `logo` row still means unchecked. |
| `logo_assets` | `name` | no destination on `logo` | Input to `asset.name` under the name rule below. |
| `logo_assets` | `png` | `logo_file.content` | Variant `png`. The `BYTEA` is copied. `logo.logo_file_id` points at that row. `storage_url` stays null. |
| `logo_assets` | `svg` | `logo_file.content` | Variant `svg`. The document is stored as UTF-8 bytes. |
| `logo_assets` | `source_url` | `logo_file.source_url` | On the file row, not the pointer. A Trust Wallet host sets `logo_file.data_source_id` to `trustwallet`. A Binance asset-catalog URL sets it to `binance`. Any other host leaves `data_source_id` null. |
| `logo_assets` | `contract_address` | `logo_file.source` | With `chain`, stored as `chain:address`. This is which contract was used to find the art. A placeholder (`invalid-<symbol>-<digits>-<digits>`) and a lookup with neither chain nor address store null. It is not a review. |
| `logo_assets` | `chain` | `logo_file.source` | Same column. |
| `logo_assets` | `fetched_at` | `logo_file.fetched_at`, `logo.checked_at` | Both copy this timestamp when a file exists. A pointer with no file uses it for `checked_at` only. |
| `fa_catalog` | `exchange` | `exchange_asset_name.exchange_id` | Nobitex, Wallex, Bitpin, Tabdeal, the four catalogs `lib/alpha/store.ts` refreshes. |
| `fa_catalog` | `symbol` | `exchange_asset_name.asset_id` | `canonicalBase(symbol)` must already be an asset. A catalog-only ticker does not create an asset. |
| `fa_catalog` | `fa_name` | `exchange_asset_name.fa_name` | Copy when non-empty. Empty becomes null. |
| `fa_catalog` | `fa_symbol` | `exchange_asset_name.fa_symbol` | Copy when non-empty. The live catalogs leave this empty. A Nobitex row with `origin = generated` stores the spelled symbol from `lib/alpha/fa-generate.ts`. |
| `fa_catalog` | `en_name` | `exchange_asset_name.en_name` | Copy when non-empty. |
| `fa_catalog` | `checked_at` | `exchange_asset_name.updated_at` | Copy. |
| `fa_catalog` | (none) | `exchange_asset_name.origin` | `exchange` for a catalog row. `generated` for the Nobitex fill described in the backfill. `manual` is a later edit and is not written here. |
| `rango_tokens` | `blockchain` | no destination | Disposable Rango `/basic/meta` cache. Not copied. Not a `review_item`. The app may keep refreshing `rango_tokens` until cutover. The unmanaged name, if it is renamed, is `cache_rango_token`. That table is not in this DDL and can be dropped at any time. |
| `rango_tokens` | `address` | no destination | Same. |
| `rango_tokens` | `symbol` | no destination | Same. Not a canonical key. The per-contract quote still lands on `dex_check`. |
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
| `alpha_checks` | `kyber_dexes` | `dex_check.dex_names` | Provider `kyberswap`. Split the pipe-separated text on `|`, trim, drop empties, and store the `text[]`. `top_dex` stays null. The first name is not promoted. |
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

`dex_check` is not an Alpha table. `run_id` has no old column: `alpha_checks` does not write `runs`, so every backfilled row leaves `run_id` null. A later check inserts `run` with `job = dex_checks` and sets the foreign key. A frozen batch item has no check id columns.

A provider group that is entirely blank (`''` and, for Dexscreener, `dex_capped` false) does not become a `dex_check` row. `''` is the column default, not a measured zero.

`data/cdn_logos.csv` is not one of the 17 tables. It is the other half of the logo backfill: `png_path` → variant `png`, `svg_path` → `svg`, `black_variant` → `png_black`, on the `logo` pointer (`on_cdn` true, `cdn_path` set, `status = found`). The CSV has no bytes, so it does not create a `logo_file`. A stem that equals `asset.symbol` attaches to that asset. A multiplier stem (`1k_bonk`, `1m_pepe`, `100k_floki`, `1b_babydoge`, `1m_nft`, and the same prefixes as `lib/collector/aliases.ts`) attaches to the base asset. It is the same project's art. The variant is the file's variant. The pointer is one row per `(asset_id, variant)`, so a symbol-stem file for that variant keeps `cdn_path`. The multiplier path fills the variant only when that pointer does not already have one, and it does not open `logo_cdn_mismatch`. A stem that does not fold onto an existing asset is counted in the migration log and is not stored. `logo_file.asset_id` stays required, so there is no file without an asset. Kind `cdn_multiplier_stem` is not written.

When the same asset and variant has both a CDN path and `logo_assets` bytes, the pointer stores `cdn_path` and `logo_file_id`, and `logo_file` stores the bytes. A `review_item` kind `logo_cdn_mismatch` records that the two files were not compared. Neither side is dropped.

There is no export table. `GET /api/alpha/export` and `POST /api/logos/export` return a file and do not store it today. Past CSV and ZIP downloads cannot be reconstructed, so this backfill leaves `exported_at`, every `x_*` column, and `frozen_at` null. The switch-over in [`MIGRATION.md`](MIGRATION.md) is what starts filling them.

Columns the old schema does not fill, left at their default or null: `exchange.country`, `exchange.website_url`, `asset.coingecko_id`, `listing_daily.price_usd`, `logo_file.width_px`, `logo_file.height_px`, `logo_file.storage_url`. `market.url_pattern` is filled from `marketUrl` in `lib/links.ts` where that function has a pattern, and stays null where it returns null. `asset_contract.verified_at` copies `contract_decimals.checked_at` when that reading is final. `logo_file.sha256` is `sha256(content)` for every file row. `chain.explorer_url` is filled only where `lib/alpha/chains.ts` already has a URL function. `delisted_origin` values `exchange_api` and `manual` are unused by this backfill. `batch_status` values other than `draft`, and `item_decision` values other than `pending`, are unused by this backfill. `listing_current` does not project `delisted_on`; readers that need the date use `listing`.

## Backfill order

The future migration writes every held-out case to `review_item` (`kind`, `subject_table`, `subject_id`, `payload`, `detail`, `status = open`). `run_id` stays null: this load is not one of the five jobs. A held-out value is not inserted under a guess. Step-by-step checks and the cutover order are in [`MIGRATION.md`](MIGRATION.md).

`float8` volume and leverage cast to `numeric` with PostgreSQL's own cast. There is no rounding. The numeric value is that cast.

Ids that already appear in URLs or API payloads are copied: `selections.id` into `alpha_batch.id`, `announcements.id`, `runs.id`. New identity sequences (`asset`, `listing`, `logo_file`, `alpha_batch_item`, …) start after the migration's own inserts.

### 1. Reference tables

Seed these from code, not from a guess about venue metadata.

`exchange` — one row per `EXCHANGES` entry in `lib/columns.ts`. `code` is the lowercase name (`binance`). `name` is the stored text (`Binance`). Tier 1 → `tier1`, tier 2 → `tier2`, tier 3 → `local` (`tierLabel` already calls tier 3 "Local"). `country` and `website_url` stay null.

`market` — one row per `COLUMNS` entry. `type` is the market string. `local_name` comes from `marketLabel`: margin → `تعهدی`, except Tabdeal margin → `اهرم کلاسیک` and Tabdeal convert → `خرید آسان`. Tabdeal futures → `اهرم حرفه‌ای`, Tabdeal alpha → `Tdex`. Every other market has null `local_name`. `url_pattern` is the pattern behind `marketUrl` in `lib/links.ts`: `{BASE}` and `{QUOTE}` (and `{chain}` / `{contract}` for Binance alpha) stand in for the pair, with the same default quote and the same lower-case or upper-case the function uses. A market where `marketUrl` returns null, including Nobitex convert, Wallex margin, and Wallex convert, keeps `url_pattern` null. Fixed pages are stored as written: Nobitex margin `https://nobitex.ir/margin`, Tabdeal alpha `https://tabdeal.org/tdex`, Tabdeal margin `https://tabdeal.org/margin`, Tabdeal convert `https://tabdeal.org/swap`.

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

`xdai` and `gnosis` are one chain because `lib/alpha/chains.ts` gives them the same Rango id. `explorer_url` is the profile function rewritten with `{address}` (`https://etherscan.io/token/{address}`, `https://tronscan.org/#/token20/{address}`, and the Solscan / Tonviewer / Suiscan / Aptos explorer URLs in that file). Starknet and Bitcoin have no profile URL and stay null. A stored value of `chain:<digits>` or `chain:ct_<digits>` (`normalizeChain` in `lib/collector/chains.ts`) does not match `chain.id`'s pattern. Those contracts stay `review_item` kind `unknown_chain`. They are not given an invented slug. Every other display seen in `token_contracts` and `alpha_checks` is seeded: the base table above, extra spellings of those chains, and the added chains in `scripts/migrate-v3/chain-seed.ts`.

`data_source`:

| `code` | `kind` | `exchange_id` |
| --- | --- | --- |
| one row per exchange code above | `exchange` | that exchange |
| `binance-alpha` | `exchange` | `binance` |
| `nobitex-content-api` | `exchange` | `nobitex` |
| `gate`, `bitget` | `aggregator` | null |
| `coingecko` | `reference` | null |
| `kyberswap`, `rango`, `dexscreener` | `dex_data` | null |
| `trustwallet` | `logo` | null |

`chain_source_ref` is seeded from the per-provider maps, which already name one external id per chain: `CG_PLATFORM` in `lib/logos/sources.ts` for `coingecko`, `TW_CHAIN` in the same file for `trustwallet`, and `chainProfile` (`dex`, `kyber`, `rango`) for `dexscreener`, `kyberswap`, and `rango`. `CHAIN_ALIASES` is a global normalizer (`1`, `56`, `ct_501`, `erc20`, …). It is not copied into `chain_source_ref`, because one key is shared by several sources.

### 2. `asset` and `exchange_ticker`

Create one `asset` per distinct `canonical` string in `instruments`, `presence`, `token_contracts`, `announcement_tokens`, `selection_tokens`, `logo_assets`, and `alpha_checks`, except where step 3 folds several canonicals onto one asset because they share a contract. `symbol` is the winning string. This does not split one ticker into two assets. `coingecko_id` stays null. The networks client sees a CoinGecko `coinId` and `token_contracts` does not store it. A catalog symbol that matches no asset becomes its own asset in step 8, with a ticker and a name on that exchange and no contract.

When one ticker later turns out to be two tokens, that case is `review_item` kind `ticker_collision`. `payload` lists the affected `exchange_ticker`, `listing`, and `alpha_batch_item` ids. The backfill inserts that kind when the English names are different tokens. It does not split the ticker. Meisam creates the second `asset` and re-points the affected `exchange_ticker.asset_id` rows and the affected `alpha_batch_item.asset_id` rows. Listings hang off `exchange_ticker_id`, so they follow the ticker. `asset.symbol` stays non-unique so the second asset can share the ticker.

`asset.name` is NOT NULL. English names come from `fa_catalog.en_name` (after the symbol folds onto this asset) and `logo_assets.name`. When no English name exists, `name` is the symbol and the load does not open `review_item`. The run report counts those fallbacks. Spellings that differ only by case, spacing, punctuation, or the filler words `the`, `network`, `protocol`, `token`, `coin`, `finance`, `labs`, `ai`, and `x` (`Sui` / `SUI`, `Immutable` / `Immutable X`, `Graph` / `The Graph`) are one name: the spelling used by the most exchanges, then the mixed-case spelling, then the longer one. Tokenized-stock and fan-token wording is stripped the same way, and a short explicit alias list covers rebrands such as `EigenLayer` / `EigenCloud`. Names that arrived from different tickers and share any contract are the same asset. Each exchange keeps its own `exchange_asset_name`. When two spellings are still different projects (`Fuel Network` and `Etherparty` on `FUEL`, or a fiat name beside a crypto name), `name` stays the symbol and the row is `ticker_collision`. A name rule does not merge tickers that have different contracts on the same chain. Kind `name_clash` is not written.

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

`1000BTTC` is an explicit alias of `BTT` with multiplier 1000. The prefix rule would leave the trailing `C` on, so the factor is written beside the prefix table. `10001000SATS` is an alias of `SATS` in the collector, and it looks like 1000 times `1000SATS`. LBank's instrument spec reports `volumeMultiple` 1 for `10001000SATSUSDT`, the same figure as `1000SATSUSDT` and `1000BTTCUSDT`, so that face factor is not confirmed. The ticker stays kind `unknown_multiplier` and its listings wait.

Any other `base` whose canonical differs and which matches no rule above is the same kind of exception.

Case variants of one ticker on one exchange (`pepe` and `PEPE`) would be two keys. They are exceptions. They are not folded.

A set of instrument rows that share `(exchange, market, base)` and disagree on `canonical` is an exception. Each pair still uses the canonical on its own `instruments` row. Presence's single canonical is not used to pick a winner. When presence's canonical is not that instrument canonical, dates are not blended.

### 3. `asset_contract` and `asset_contract_source`

Group `token_contracts` by `(chain, contract_address)` after the chain map.

`(chain_id, address)` is the identity of a token and is never stored twice. An address that starts with `invalid-` is not an address. The numbered form and the short form (`invalid-BIT`) are each one open `placeholder_contract` with the pattern and the count. They are skipped. When more than one canonical claims one non-empty address, drop ambiguous CoinGecko claims first (`source = coingecko` and `ambiguous`). Record each drop as a resolved `ambiguous_contract_claim`. Keep a known rebrand even when the new ticker is the CoinGecko row: `FXS` with `FRAX`. If the remaining claimants are non-ambiguous, merge them into one asset. The winner has the most distinct sources. A tie breaks toward the newer ticker (`RENDER` over `RNDR`, `FRAX` over `FXS`), then more exchanges, then more instrument rows, then the earlier symbol. The other symbols are venue tickers of that asset, stored as a resolved `asset_alias`, and they are not separate `asset` rows. Leave the contract open, kind `shared_contract`, only when both sides also have other contracts and neither address set is contained in the other. Alpha checks for an address with no `asset_contract` are kind `skipped_contract` and are not turned into `dex_check` rows. A placeholder is not that kind. A selection of either ticker still becomes one `alpha_batch_item` for that asset, with `asset_contract_id` null.

When the canonicals agree and the address is non-empty, insert one `asset_contract` with `kind = token`.

An empty `contract_address` is a native coin, not a token with a blank address. `kind = native` and `address` is null. The partial unique index allows one native per chain.

- One canonical has an empty address on that chain: that row is the native.
- Several canonicals do, and exactly one of them passes `isNativeAsset` in `lib/collector/chains.ts` (`ETH` on Ethereum, `BTC` on Bitcoin, `BNB` on BSC, `SOL` on Solana, `TRX` on Tron, `TON` on TON, `AVAX` on Avalanche, and either `POL` or `MATIC` on Polygon): that canonical is the native. Each other canonical is `review_item` kind `native_contender` and gets no contract row.
- Several match `isNativeAsset` on the same chain (`POL` and `MATIC` are both Polygon), or none of them match: insert no native. Each candidate is `review_item` kind `shared_native`.

`asset_contract_source` gets one row per distinct `source` that reported the inserted contract. `first_seen_at` and `last_seen_at` are both `token_contracts.updated_at`.

Status is `ambiguous` when any source row has `ambiguous = true`, or when this asset has more than one inserted address on the same chain. `status_note` lists the sibling addresses. Otherwise status is `unverified`. Several addresses stay on the same asset. They do not become a second asset.

Decimals: one non-null `contract_decimals.decimals` wins, including when other rows for that contract are null with a note. Two non-null values are kind `decimals_disagree` and the column stays null. `verified_at` is the earliest `checked_at` on a row that carries the copied value. Else the agreed `token_contracts.decimals`. `origin` and both notes are appended into `status_note`. `tried_at` copies onto `asset_contract.tried_at`. A contract with no non-null reading leaves `verified_at` null and keeps the retry clock.

### 4. `dex_check`

DEX markets. This step needs `asset_contract` from step 3. It does not need an `alpha_batch`. The desk does not load a book of every DEX token. Each finished `alpha_checks` row becomes up to three append-only checks for the contract the desk already has: exists on that DEX (`has_market`), liquidity, volume, and slippage.

`dex_check` splits one `alpha_checks` row into up to three rows (Rango, KyberSwap, Dexscreener) under the rules in the mapping table. They share `checked_at`. The table is append-only, so this backfill writes the current overwritten snapshot as the first history row, not a reconstructed history. `kyber_dexes` becomes `dex_names` on the KyberSwap row. A check with an empty chain is not stored and is not a review. A native asset with no chain is that case. A contract that was skipped on a known chain is kind `skipped_contract` and produces no `dex_check`. A date-only `dex_created` is 00:00 UTC.

`run_id` stays null. Nothing in `runs` is a DEX check, and `run.job` for a future check is `dex_checks`, not a value this backfill inserts.

`onchain_name` and `onchain_symbol` are copied onto the contract in this step. When `onchain_symbol` is non-empty and `symbolsMatch` in `lib/alpha/text.ts` is false against `asset.symbol` (trim, uppercase, both sides non-empty), `status` becomes `symbol_mismatch`. That is the checklist rule in `buildFlags`. A contract already `ambiguous` because of several addresses on one chain stays `ambiguous`, and the mismatch is appended to `status_note`. `invalid` is still unused.

### 5. `logo` and `logo_file`

These two tables are Token identity. They need `asset` from step 2 and nothing from the Alpha batch. Load them here, after the contract rows, in the same place the DDL puts them.

`logo_file` is one immutable row per stored file. `logo` is the pointer.

- `png` not null → `logo_file` variant `png`, `content` = those bytes, `sha256` = `sha256(content)`, `fetched_at` = `logo_assets.fetched_at`. The pointer's `logo_file_id` is that id and `status` is the stored `logo_assets.status`.
- `svg` not empty → the same for variant `svg`, with the text stored as UTF-8 bytes.
- Stored `missing`, with neither file: pointers for `png` and `svg`, `status = missing`, `logo_file_id` null. No `logo_file`, because a file row requires bytes or `storage_url`. The fetcher asks Trust Wallet for both `logo.svg` and `logo.png` (`trustWalletUrls` in `lib/logos/sources.ts`).
- Stored `ambiguous` with neither file: the same two pointers, `status = ambiguous`.
- Stored `found` with only one file: only that variant. The absent file was not a separate lookup result, so no `missing` pointer is invented for it.
- `logo.checked_at` copies `logo_assets.fetched_at`.
- `cdn_path` on the pointer stays null unless the CSV has that variant. A found file does not need a CDN path: `logo_file_id` satisfies the check.
- CSV rows whose stem equals `asset.symbol`: pointer `on_cdn` true, `cdn_path` set, `status = found`, `logo_file_id` null when the database has no bytes for that variant. `png_black` comes only from `black_variant` and is also pointer-only. `checked_at` is the migration time, because the CSV has no clock.
- `storage_url`, `width_px`, and `height_px` stay null. A second copy of the same bytes does not insert a second `logo_file`; the unique key is `(asset_id, variant, sha256)`. Identical png bytes that fold onto one asset after an alias merge are one file. The check counts distinct `(asset, sha256)`, not raw `logo_assets` rows.

### 6. `listing` and `listing_daily`

One `listing` per `instruments` row that has an exchange, a market, a quote, a symbol, and an `exchange_ticker` (so a flagged multiplier blocks that pair).

Dates: start from the instrument. Blend presence only when the canonicals agree, using the earlier `first_seen`, the later `last_seen`, and the earlier non-null `exchange_listing_date`. That is the same LEAST / GREATEST the upserts already apply. `listed_on_origin` is `exchange` when an exchange date was stored, and `first_seen` when `listed_on` was filled from `first_seen_on`. A Nobitex content `listingDate`, read as an `Asia/Tehran` calendar day, replaces that date when it is earlier, and replaces a `first_seen` origin when it falls on or before `first_seen_on`. The origin is then `exchange_api`.

`status` is `active` when `last_seen_on` equals the maximum `last_seen_on` of that exchange and market, which is the desk's "fresh" rule (`lib/desk.ts`, `lib/overview.ts`). `delisted_on` and `delisted_origin` stay null on those rows.

Every older pair is `delisted`. `seenOn` in `lib/collector/http.ts` is the collect's UTC day, and a successful fetch stamps every pair it returned with that day. `delisted_on` is the earliest `last_seen` on the same exchange and market that is strictly after this pair's `last_seen_on`: the first collect day the pair was absent. If that day cannot be derived, `delisted_on` is the day after `last_seen_on`. `delisted_origin` is `disappeared`. `delist_announcement_id` stays null on this pass. `suspended` is not used for a disappearance. A stale `PEPEUSDT` is delisted even when `PEPEUSDC` on the same market is still active. The grain is the pair.

After announcements are loaded, a second pass links a matching delisting. A match is the same exchange, `category = delisting`, an `announcement_asset` for this listing's asset, and `published_at` not null. The market agrees when `announcement_asset.market_type` equals the listing's market. A null market with subcategory `futures_delisting` or `spot_delisting` uses that market. A null market with neither of those subcategories links only when the asset has one market type on that exchange, so an unscoped notice is not applied to both spot and futures. The earliest `published_at`, then the smallest `announcement.id`, wins. A pair that has already disappeared keeps `delisted_on` as that date, sets `delisted_origin = announcement`, and sets `delist_announcement_id`. The date is not moved to `published_at`. A pair that is still active stays active, with `delist_announcement_id` as the pending delist. Active means `last_seen_on` is the latest seen date of that market, the day the collector wrote the snapshot. Kind `delist_still_trading` is the only review: the pair is still active more than 14 days after the announcement's UTC date. Kinds `delist_announcement_unscoped` and `delist_announcement_before_last_seen` are not written.

An orphan `presence` row whose `(exchange, market, base)` has no instrument is `review_item` kind `orphan_presence`. It has no symbol and no quote, so it cannot be a listing. A Bitunix futures orphan is resolved: the 2026-10-09 collect truncated the base, and the instrument row is kept.

`listing_daily` is one row per snapshot, hung on the listing for `(exchange, market, symbol)`. Volume comes from the snapshot. `price_usd` stays null. The instrument's own volume is inserted for `last_seen` only when that day has no snapshot.

`run_id` is set when `snapshots.fetched_at` equals exactly one `run.started_at` for a `listings` job. Zero matches or several matches leave `run_id` null. That gap is not a `review_item`. Seed collects are not `listings` runs, so their snapshots keep a null `run_id`.

Snapshot `canonical`, `base`, or `quote` that disagrees with the listing is `review_item` kind `snapshot_disagrees` beside the daily row. The row is still stored on that pair. A Bitunix futures snapshot on 2026-10-09 is resolved. That collect truncated symbols and recorded USDC as USDT, so the instrument parse is kept. A snapshot symbol from that day that is a unique prefix of one longer instrument symbol is stored on that longer listing. Other disagreements stay open. `listing_date` is not compared and is not stored. The only listing date is `listing.listed_on` with `listed_on_origin`. The live ticker feed returns full `USDT` and `USDC` symbols. Coin-margined `USD` contracts are parsed with quote `USD`.

The desk and the overview then collapse pairs. One cell is one asset on one exchange and one market type, with volume summed across quotes. `listing_current` is the per-pair read and does not filter `status`. Counts over it use `status = 'active'`. Per exchange and market type, the main number is `COUNT(DISTINCT asset_id)`. PEPE/USDT and PEPE/IRT are one asset. Directly beside that number, `COUNT(*)` is the pair count, in a smaller, grayer font. The desk uses those same two numbers. The cell is still one cell per asset, exchange, and market. That collapse stays a query. It is not how the rows are stored.

### 7. Announcements

Insert `announcement` with the category rename `market_change` → `market_condition`, the global URL rule, and `languageOf` for a null language. Then `announcement_asset` for tokens whose parent was inserted. An alias canonical uses the merged asset. When two tokens of one announcement fold onto one asset, the row kept is the higher `confidence`.

`announcement_cursors` are inserted into `source_cursor`. Each feed in `ANNOUNCEMENT_SOURCES` has its own `next_page`, and several feeds share an exchange (`Binance delisting`, `Binance maintenance`, `Binance news`). The primary key is `(data_source_id, job, feed)`, with `job = announcements` and `feed` equal to the source name, so each page is kept. `cursor` is `next_page` as text. Kind `cursor_grain` is not written.

### 8. `exchange_asset_name`

From `fa_catalog` first, origin `exchange`. Skip a row whose `fa_name`, `fa_symbol`, and `en_name` are all empty. A symbol that does not fold onto an asset already created in step 2 becomes its own asset on the first exchange that lists it: one `exchange_ticker` and one `exchange_asset_name` (`origin = exchange`), and no contract. The same symbol on another exchange is an open `symbol_only_match`. `(chain, address)` stays the only identity key, so a symbol is not enough to merge those assets. Kind `fa_catalog_unmatched` is not written.

The primary key is `(exchange_id, asset_id)`. One Persian name per token per exchange is the decision, and the key stays as approved. `PEPE` and `1000PEPE` on one venue are one row. Nobitex content names are that row for Nobitex: `en_name` is `name`, `fa_name` is `faName` with the multiplier prefix removed (`1k_شیبا` is stored as `شیبا`), and `fa_symbol` is null. The factor is `exchange_ticker.multiplier`. When the non-empty names agree, insert that name. When they differ because a merge left the old ticker's name next to the current ticker's name, store the name on the ticker that exchange lists now and log the old name. That is not a review. Any other disagreement inserts nothing for that pair. Both source rows go to `review_item` kind `fa_name_clash` so a person can pick the one name. A Nobitex clash does not also get a generated row.

After the catalog rows, each asset that already had a contract or a listing, has no Nobitex `exchange_asset_name`, and is not a Nobitex `fa_name_clash` gets one Nobitex row from `lib/alpha/fa-generate.ts`, the same function the checklist uses. An exchange-only asset does not get that row. A ticker that contains CJK is not translated. `fa_name` is generated only from an English name already stored in the catalog, the reference file, or one on-chain name. `fa_symbol` stays blank for that ticker. When no English name is stored, both columns stay blank, no row is written, and `generated_empty` is not opened. A Latin ticker that still generates nothing is `generated_empty`. A Nobitex row with `origin = exchange` is not replaced. A later manual edit replaces the row, catalog or generated, and sets `origin = manual`. Generated does not replace `manual` either. `data/fa_names_reference.csv` is the generator's training set. It is not loaded as catalog rows, except that the generator may read an English name it already collected there.

### 9. `alpha_batch`

`alpha_batch` copies `selections`, including the `?sel=` id. `status` is `draft`.

`alpha_batch_item` is one row per asset in a selection. `asset_id` is the asset for that canonical, after an alias fold. `asset_contract_id` is null, because `selection_tokens` stores a ticker and Alpha expands networks at read time (`lib/alpha/store.ts`). `decision` is `pending`. `decision_note` is null. `added_at` is `selections.created_at`. A ticker with no contract still gets this row. A second token for the same asset is a resolved `selection_alias`. A canonical with no asset is `selection_asset_missing`. A ticker whose only contract stayed an open `shared_contract` still gets the batch row, with `asset_contract_id` null.

`exported_at` stays null and `status` stays `draft`. Every `x_*` column and `frozen_at` stay null. Nothing in Postgres, and nothing on disk in this repo, is a retained copy of a past checklist CSV or logo ZIP. Logo bytes are already in `logo_file` from step 5. DEX rows already exist from step 4 and stay independent of the batch. An export, when the routes start writing one, fills the `x_*` columns on included items and sets `exported_at`. It does not store `dex_check` ids.

### Jobs, beside that order

`run` rows are inserted for `collect` (job `listings`), `networks`, and `announcements`. Each `seed` run is written to the migration log and is not a review. The instruments a seed wrote are already in `instruments` and are loaded in step 6. The seed run's audit row is what is held back. `ok_sources` and `failed_sources` have no columns. `run.status` uses the derivation in the mapping table.

`run_source` is one row per `(run_id, data_source_id)`. Several labels for that source in the same run are folded into `detail`.

| Label | `data_source.code` |
| --- | --- |
| `Binance spot`, `Binance futures`, `Binance alpha` | `binance` |
| `OKX spot`, `OKX futures` | `okx` |
| `Bybit spot`, `Bybit futures`, `Bybit alpha` | `bybit` |
| `Coinbase spot`, `Coinbase futures` | `coinbase` |
| `CoinEx` | `coinex` |
| `LBank` | `lbank` |
| `Ourbit` | `ourbit` |
| `Bitunix` | `bitunix` |
| `Nobitex spot`, `Nobitex margin`, `Nobitex convert` | `nobitex` |
| `Nobitex content` | `nobitex-content-api` |
| `Wallex spot`, `Wallex margin`, `Wallex convert` | `wallex` |
| `Bitpin spot`, `Bitpin margin`, `Bitpin convert` | `bitpin` |
| `Tabdeal spot`, `Tabdeal futures`, `Tabdeal alpha`, `Tabdeal margin`, `Tabdeal convert` | `tabdeal` |
| `Binance Alpha contracts` | `binance-alpha` |
| `Gate currencies` | `gate` |
| `Bitget coins` | `bitget` |
| `CoinGecko platforms` | `coingecko` |

A collect run records several Binance labels. Those rows are one `run_source` for `binance`. `detail` lists each label with its status, its row count, and its old `detail` text. The row's `status` is `failed` when any folded label failed, and `ok` when every folded label is `ok`. `row_count` is the sum when every folded label has a non-null count, and null when any count is null. The same fold applies to every exchange that has more than one market label, and to announcement feeds that share an exchange. `CoinEx`, `LBank`, `Ourbit`, and `Bitunix` have one label each. A networks run has one label each for `binance-alpha`, `gate`, `bitget`, and `coingecko`. `Contract decimals` and `seed csv` are not external systems. They are counted in the migration log and are not kind `run_source_unknown_label`. Announcement page cursors are `source_cursor` rows, one per feed.

`runs.kind` maps `collect` → `listings`, `networks` → `networks`, `announcements` → `announcements`. `run.job` is `listings`, `networks`, `announcements`, `logos`, or `dex_checks`. A DEX check inserts `job = dex_checks` and sets `dex_check.run_id`. Logo fetch writes `logo` and `logo_file` and does not insert a `run`. `seed csv` is not a `run_source`.

## Where the app writes now

The switch off the old tables is done. Pages still call the API routes, and those routes query schema `v3` only. The table below is the historical map of which module used to touch each public table. [`MIGRATION.md`](MIGRATION.md) is the archive and the rollback. The sentence under the table is historical and is not how `ensureSchema` works now.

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
| `selections` | `lib/logos/store.ts` | `lib/logos/store.ts` | `GET/POST /api/selections`, `GET/PUT /api/selections/[id]`. The desk (`components/board.tsx`, `components/logo-bar.tsx`) and Alpha (`/alpha?sel=`) both carry the id, which becomes `alpha_batch.id`. |
| `selection_tokens` | `lib/logos/store.ts`; Alpha loads the canonical list through `getSelection` | `lib/logos/store.ts` | Selection routes, then `GET /api/alpha/checklist`, `POST /api/alpha/check`, `GET /api/alpha/export`, and the logo routes, which expand those canonicals. The row becomes `alpha_batch_item`. |
| `logo_assets` | `lib/logos/store.ts`, `lib/alpha/store.ts` (status and whether bytes exist) | `lib/logos/store.ts` | `GET /api/logos/status`, `POST /api/logos/fetch`, `GET /api/logos/asset/[canonical]`, `POST /api/logos/export`. Desk logo bar. Alpha reads status for flags. Bytes move to `logo_file`. The pointer is `logo`. |
| `fa_catalog` | `lib/alpha/store.ts` | `lib/alpha/store.ts` (replace one exchange) | Alpha checklist, check, and export. Page `/alpha`. |
| `rango_tokens` | `lib/alpha/store.ts` | `lib/alpha/store.ts` (replace the whole cache) | `POST /api/alpha/check` refreshes it. The checklist read uses it while building rows. |
| `alpha_checks` | `lib/alpha/store.ts` (checklist shows the latest result) | `lib/alpha/store.ts` (`saveCheck` overwrites; reset sets `checked_at` null). `POST /api/alpha/check` today requires `selectionId` and only checks that selection. | Page `/alpha` and `GET /api/alpha/checklist` read the latest check. The writer becomes a DEX check for any `asset_contract`, appended to `dex_check` under `run.job = dex_checks`. The export writes `x_*` on the batch item and does not store check ids. |

`npm run db:migrate` and `ensureSchema` call `ensureV3`. That applies [`schema-v3.sql`](schema-v3.sql) when schema `v3` is missing, then adds `nobitex_content` and `rango_token` if they are not there. It does not apply the old public DDL.

`loadBoard` groups by asset and sums `volume_usd` across quotes. `loadOverview` counts distinct active assets per exchange and market, and the pair count beside that. `listing_current` is one row per pair. The main count is distinct active assets. The pair count sits beside it in a smaller, grayer font. The desk shows the same two numbers. The rule is under question 17.

## Decisions recorded in v3.1 and v3.2

These were open questions on the v3 map. The DDL now answers them. v3.2 renames the Alpha list, splits the logo into a pointer plus an immutable file, places both logo tables under Token identity, keeps `dex_check` in its own DEX markets group, and freezes one export on the batch itself.

1. **Where exceptions live.** `review_item` is the quarantine table. Every held-out case in the backfill is a row there (`kind`, `payload`, `status` `open` / `resolved` / `ignored`), not a file beside the migration.
5. **Stale pairs are delisted.** `delisted_on` is the first collect day the pair was missing, or the day after `last_seen_on` when that day cannot be derived. `delisted_origin` is `disappeared`. A matching delisting announcement replaces that with `announcement` and sets `delist_announcement_id`. `exchange_api` and `manual` stay available for later writers.
6. **A selection ticker with no contract is kept.** The table is now `alpha_batch_item`. `asset_id` is required. `asset_contract_id` is optional, and the composite foreign key checks that a contract belongs to that asset. This backfill writes the ticker, leaves the contract null, and sets `decision` to `pending`. The `?sel=` id is `alpha_batch.id`. `status` on the batch is `draft`. `exported_at`, `frozen_at`, and every `x_*` column stay null.
7. **Logos record the lookup and keep the file.** `logo` and `logo_file` are Token identity, after `asset_contract_source`. `logo` is the current pointer (`status` `found` / `missing` / `ambiguous`, nullable `cdn_path`, `on_cdn`, `checked_at`, optional `logo_file_id`). `logo_file` is immutable and holds `content` (`bytea`, SVG as UTF-8), `sha256`, and later `storage_url`. `png` and `svg` from `logo_assets` become one file plus one pointer. `png_black` still comes from `data/cdn_logos.csv` and is a pointer only, because the CSV has no bytes. The backfill loads them once `asset` exists, in the token-identity step, not with the Alpha batch. An export copies the file ids it used onto `x_logo_png_file_id` and `x_logo_svg_file_id`. It does not follow the pointer afterward, and it does not insert logo rows.
21. **One Persian name per token per exchange.** `exchange_asset_name` is unchanged. Two catalog strings that fold onto the same asset are not both stored. When the extra name belongs to an old ticker that was merged, the name on the exchange's current ticker is stored and the old name is logged. Any other disagreement goes to `review_item` kind `fa_name_clash` until someone picks one. An export copies the name strings onto `x_fa_name`, `x_fa_symbol`, and `x_fa_origin`, so a later change to `exchange_asset_name` does not change that batch.
25. **Natives are first-class.** `asset_contract.kind` is `native` or `token`. `address` is null only for `native`. One native per chain. Empty `contract_address` rows from `token_contracts` become `kind = native`.

## v3.2 export freeze

The freeze lives on the batch. `alpha_batch.exported_at` is the one export. `status` is set to `exported` in the same write. `alpha_batch_item` holds the snapshot in `x_chain_id`, `x_contract_kind`, `x_address`, `x_decimals`, `x_symbol`, `x_en_name`, `x_fa_name`, `x_fa_symbol`, `x_fa_origin`, `x_logo_png_file_id`, `x_logo_svg_file_id`, `x_logo_cdn_path`, and `frozen_at`. `asset_id` and `asset_contract_id` stay the live links. The logo file ids point at Token identity. Writing an export does not insert a `logo` or `logo_file` row, and it does not point at `dex_check`. Liquidity, volume, and slippage stay on the DEX row and can change after the export.

`frozen_at` is allowed only when `decision = include` and `x_chain_id`, `x_contract_kind`, `x_decimals`, `x_symbol`, `x_fa_name`, and `x_fa_symbol` are non-null. Pending and exclude rows stay unfrozen. A second send is a new `alpha_batch` with a new `?sel=` id, not a second `exported_at` on the same row.

There is nothing to backfill. The checklist CSV (`GET /api/alpha/export`, `toChecklistCsv` in `lib/alpha/text.ts`) and the logo ZIP (`POST /api/logos/export`, `exportSelection` in `lib/logos/store.ts`) are built and discarded. No table stores the file or the row that was sent.

## Resolved questions

No open questions remain.

### Decided (Meisam)

2. **Decided (Meisam). One ticker, two tokens.** When one ticker turns out to be two different tokens, insert `review_item` kind `ticker_collision`. `payload` lists the affected `exchange_ticker`, `listing`, and `alpha_batch_item` ids. There is no automatic split, in the backfill or later. Meisam creates the second `asset` and re-points the affected `exchange_ticker` rows and the affected `alpha_batch_item` rows to it. Listings stay on `exchange_ticker_id`, so they follow the ticker. `asset.symbol` stays non-unique so the second asset can share the ticker.
17. **Decided (Meisam). Desk and overview counts.** Counts are per exchange and market type, over `listing_current` where `status = 'active'`. The main number is `COUNT(DISTINCT asset_id)`. PEPE/USDT and PEPE/IRT count as one asset: same `asset_id`, same exchange, same market type, two quotes. Directly next to it, `COUNT(*)` (the markets, the pairs) is shown in a smaller, grayer font. The desk uses the same two numbers. A cell is still one asset on one exchange and one market, with volume summed across quotes. The 7-day and 30-day counts use that same asset grain, with the pair count beside them. Dual-read compares both numbers.

### Decided (default)

3. **Decided (Meisam). Shared contracts.** `(chain_id, address)` is one asset. Ambiguous CoinGecko claims are dropped and stored as resolved `ambiguous_contract_claim`. The remaining claimants merge. The winner has the most sources, with `RENDER` over `RNDR` and `FRAX` over `FXS` on a tie. The other symbols are a resolved `asset_alias`. An open `shared_contract` is only the case where both sides have other contracts and neither address set contains the other. There is no separate table for the claimants.
4. **Decided (default), then narrowed.** `1000BTTC` is multiplier 1000 of `BTT`. `10001000SATS` stays `unknown_multiplier` because LBank's `volumeMultiple` does not confirm a face factor of 1,000,000. Its listings wait with it.
8. **Decided (default), then narrowed.** `1k_bonk`, `1m_pepe`, `100k_floki`, `1b_babydoge`, `1m_nft`, and the same prefixes, attach to the base asset as `logo` rows with `cdn_path` set. The variant follows the file. They are the same project's art. A symbol-stem file for that variant keeps `cdn_path`. The multiplier path fills the variant only when that pointer does not already have one, and it does not open `logo_cdn_mismatch`. A stem that does not fold onto an existing asset is counted in the migration log. Kind `cdn_multiplier_stem` is not written.
9. **Decided (default). Kyber DEX names.** `kyber_dexes` is stored in `dex_check.dex_names` `text[]`. `top_dex` is not used for that list.
10. **Decided (default). Decimals retry clock.** `asset_contract.tried_at` keeps `contract_decimals.tried_at`. A final reading sets `verified_at` to `checked_at`.
11. **Decided (default). Rango meta cache.** The book is a disposable cache, not part of this model. It lives in an unmanaged table `cache_rango_token`, droppable at any time. `dex_check` still stores the per-contract quote. The backfill does not copy the cache and does not open a `review_item` for it.
12. **Decided (default). Job names.** `collect` → `listings`, `networks` → `networks`, `announcements` → `announcements`. Seed runs are not migrated. Legal `run.job` values are `listings`, `networks`, `announcements`, `logos`, `dex_checks`.
13. **Decided (default), then narrowed.** One `run_source` row per data source is enough. Per-market fetcher detail goes in `run_source.detail`. Announcement feeds do not share one cursor: `source_cursor` is keyed by `(data_source_id, job, feed)`, and each `announcement_cursors` row is loaded. Kind `cursor_grain` is not written.
14. **Decided (default). Announcement URL.** `url` stays unique across all exchanges. A duplicate goes to `review_item` kind `duplicate_announcement_url`. The smallest id is kept.
15. **Decided (default). Empty reference columns.** `coingecko_id`, `country`, and `website_url` stay null. `url_pattern` is filled from `marketUrl` in `lib/links.ts` during the migration, and stays null where that function has no pattern. `chain_source_ref` is filled only from a provider map that names one external id for one chain. `CHAIN_ALIASES` is not loaded.
16. **Decided (default). `chain:<id>`.** Those rows are `review_item` kind `unknown_chain`. No slug is invented.
18. **Decided (default). Listing dates.** Per-day `listing_date` history is dropped. The only date kept is `listing.listed_on` with `listed_on_origin`.
19. **Decided (default). Symbol mismatch.** During the DEX and decimals pass, a non-empty on-chain symbol that fails `symbolsMatch` against `asset.symbol` sets `asset_contract.status` to `symbol_mismatch`. An already `ambiguous` contract stays `ambiguous` and records the mismatch in `status_note`.
20. **Decided (default). Generated Persian.** `fa_name` and `fa_symbol` from the generator are stored on `exchange_asset_name` for Nobitex with `origin = generated`. A manual edit overwrites that row with `origin = manual`. A row with `origin = exchange` is never overwritten by a generated name.
22. **Decided (default). `dex_created`.** A date with no time is 00:00 UTC.
23. **Decided (default), then narrowed.** With no English name, `name` is the ticker and the load does not open a review row. The run report counts those fallbacks. Spellings that differ only by case, spacing, punctuation, or filler words (`the`, `network`, `protocol`, `token`, `coin`, `finance`, `labs`, `ai`, `x`) fold onto one display name. Names from tickers that share a contract fold too. Names that are different projects are kind `ticker_collision`, and `name` stays the ticker. Kind `name_clash` is not written.
24. **Decided (default). FX.** `rial_per_usdt` and `toman_per_usdt` stay in `app_setting` as JSON numbers.
26. **Decided (default). `float8` to `numeric`.** No rounding. `numeric` stores the `float8` value as PostgreSQL casts it.
