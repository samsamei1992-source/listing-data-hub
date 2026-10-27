# Migration plan for data model v3.2

[`README.md`](README.md) is the column map. This is the order of work. `scripts/migrate.ts` and `ensureSchema` keep applying `SCHEMA_SQL` until the writer cutover at the end of this plan. Phase 1 does not change `lib/collector/schema.ts`.

## Phase 1

Phase 1 is `npm run db:migrate-v3` (`scripts/migrate-v3/run.ts`). It creates every object from [`schema-v3.sql`](schema-v3.sql) in a schema named `v3` in the same database, then backfills that schema from `public`.

- The create step qualifies every DDL name with `v3.` and runs it once inside a transaction. It does not `SET search_path`. It does not alter, rename, drop, or write a `public` table. A later create is a no-op once `v3.asset` exists. `--reset` drops schema `v3` only.
- The backfill is one transaction. It truncates schema `v3` and loads it again, so it can be re-run. If any `public` `COUNT(*)` changes, the transaction rolls back.
- Pages, API routes, crons, and `lib/collector/schema.ts` still read and write the 17 `public` tables. `--verify-only` reruns the checks in this file with names qualified as `v3` or `public`.
- The script connects to `V3_MIGRATION_DATABASE_URL` when that is set, and otherwise to `DATABASE_URL`. It prints the host before it writes. A host whose name contains `-pooler` is refused. The backfill keeps temporary tables for one transaction, and a transaction-mode pooler drops them. Permanent names in the backfill and the checks are already schema-qualified (`v3.` / `public.`). Use the direct host.

`canonical_base_clash` does not insert a listing. `exchange_ticker` is unique on `(exchange_id, ticker)`, so two canonicals cannot both stay listed on that one ticker without choosing an asset. The load records the clash and holds those instruments out. The pair-count check uses `unknown_multiplier`, `unknown_exchange`, `unknown_market`, and `empty_quote`. A `canonical_base_clash` group would fail that check until the kind is added to it. Case-variant tickers are inserted when the multiplier is known, and each of those instruments is also kind `ticker_case_variant`. They are not folded.

The approved DDL is [`schema-v3.sql`](schema-v3.sql) (24 tables, 2 views, PostgreSQL 16). It uses `CREATE TYPE` and `CREATE TABLE` with no `IF NOT EXISTS`, so it runs once. It is not pasted into `SCHEMA_SQL`. A second boot would fail, and `ensureSchema` would not backfill anything.

v3.2 keeps the v3.1 listing, contract, and review rules. `logo` and `logo_file` belong to the token. They are loaded with the other token-identity tables, after `asset` exists. `dex_check` is DEX markets. It is loaded once `asset_contract` exists, for contracts the desk already has, and it is not part of an Alpha batch. The Alpha change is that `selections` becomes `alpha_batch`. One export per batch: `GET /api/alpha/export` or `POST /api/logos/export` fills `x_*` and `frozen_at` on included items and sets `alpha_batch.exported_at` and `status = exported`. A resend is a new batch. Past downloads were not stored, so the backfill leaves those columns null. The freeze points at `logo_file` ids. It does not own the logo tables, and it does not store Kyber, Rango, or Dexscreener check ids. `run.job` uses `dex_checks` for a check run.

## Side by side

New tables are created in the same database as the 17 current tables. Names do not collide: `instruments` stays, `listing` is new; `announcements` stays, `announcement` is new; `runs` stays, `run` is new. The same is true of `selections` / `alpha_batch`, `logo_assets` / `logo` and `logo_file`, `alpha_checks` / `dex_check`, `meta` / `app_setting`.

The application keeps reading and writing the old tables until the route in the cutover section flips. A failed backfill drops the new tables and types. The old tables are not altered by the load.

Ids that appear in URLs are copied: `selections.id` (12-hex, `?sel=`) into `alpha_batch.id`, `announcements.id`, and `runs.id` for every run that is inserted. After the copy, each identity sequence is set to `MAX(id)`. `asset`, `listing`, `asset_contract`, `alpha_batch_item`, `logo_file`, `dex_check`, and `review_item` get new ids. `logo` has no surrogate id.

`review_item.run_id` stays null for this load. The load is not one of `listings | networks | announcements | logos | dex_checks`. A backfilled `dex_check.run_id` stays null for the same reason: `alpha_checks` never wrote a `run`.

A held-out row is a `review_item`. The kind names are the ones in the README backfill (`shared_contract`, `unknown_multiplier`, `fa_name_clash`, and the rest). Three kinds are inserted already resolved, because the identity rule decides them: `asset_alias` (venue tickers of one contract), `ambiguous_contract_claim` (an ambiguous CoinGecko claim dropped from identity), and `selection_alias` (a second selection token for an asset already in that batch). English names that differ only by case, spacing, punctuation, or the filler words `the`, `network`, `protocol`, `token`, `coin`, `finance`, `labs`, `ai`, and `x` are one `asset.name` and are not a review. Names from tickers that were merged because they share a contract are the same. Names that are different tokens are an open `ticker_collision`. The load does not split the ticker. Meisam creates the second asset and re-points the affected `exchange_ticker` and `alpha_batch_item` rows. An open queue does not block cutover.

## Snapshot

Take a database snapshot before step 0, a second one immediately before the first writer flip (announcements cron), and a third immediately before the listings cron flips. Rollback before any writer flip is: redeploy the old readers and drop the new tables, or restore the first snapshot. Rollback after a writer flip is the snapshot from that flip plus the previous deploy. Old tables are dropped only after the gate at the end.

## Step 0 — empty v3.2 schema

Apply `schema-v3.sql` once, in one transaction. Do not change a current table. `cache_rango_token` is not one of the 24 tables. This DDL does not create it.

Checks:

- `information_schema.tables` has the 24 new names, and the 17 old names, and the views `listing_current` and `dex_check_latest`. `alpha_export` and `alpha_export_item` are not among them.
- Every new table has `COUNT(*) = 0`.
- Every old table has the same `COUNT(*)` as the preflight.

Preflight, saved before step 0, is `COUNT(*)` of each of the 17 tables plus:

- `runs.kind` histogram (`collect`, `seed`, `networks`, `announcements`)
- `announcements.category` histogram
- `logo_assets.status` histogram
- count of `token_contracts` with `contract_address = ''`
- count of `instruments` whose `last_seen` is strictly less than `MAX(last_seen)` for that `exchange, market` (the stale pairs)

## Step 1 — reference

Seed `exchange`, `market`, `chain`, `data_source`, and `chain_source_ref` from `lib/columns.ts`, `lib/collector/chains.ts`, `lib/logos/sources.ts` (`TW_CHAIN`, `CG_PLATFORM`), and `lib/alpha/chains.ts`, using the README rules. Today `COLUMNS` has 11 exchanges and 27 markets. The check is the length of `COLUMNS`, not a hard-coded 27, if that file changes before the load.

`market.url_pattern` is filled from `marketUrl` in `lib/links.ts`, with the same placeholders, case, and default quote. Where that function returns null, including Nobitex convert, Wallex margin, Wallex convert, and Tabdeal convert, `url_pattern` stays null. Fixed pages are stored as written: Nobitex margin `https://nobitex.ir/margin`, Tabdeal alpha `https://tabdeal.org/tdex`. `exchange.country`, `exchange.website_url`, and `asset.coingecko_id` stay null. `chain_source_ref` is filled only from `CG_PLATFORM`, `TW_CHAIN`, and `chainProfile` (`dex`, `kyber`, `rango`). `CHAIN_ALIASES` is not loaded.

```sql
SELECT COUNT(*) FROM exchange;          -- 11, one per EXCHANGES entry
SELECT COUNT(*) FROM market;            -- one per COLUMNS entry
SELECT code FROM exchange WHERE code !~ '^[a-z0-9_]+$';  -- empty
SELECT e.name, m.type
FROM instruments i
LEFT JOIN exchange e ON e.name = i.exchange
LEFT JOIN market m ON m.exchange_id = e.id AND m.type::text = i.market
WHERE e.id IS NULL OR m.id IS NULL;     -- each miss is review_item kind unknown_exchange or unknown_market
```

`chain:<id>` values in `token_contracts.chain` and `alpha_checks.chain` are `review_item` kind `unknown_chain`. They are not inserted. Other display names are seeded in `scripts/migrate-v3/chain-seed.ts` and inserted.

## Step 2 — `run`, `run_source`, `app_setting`

Insert `run` from `runs` where `kind` is `collect` (`job = listings`), `networks`, or `announcements`. Derive `status` as the README does. Each `seed` run is written to the migration log and is not inserted. It is not kind `run_seed`.

Insert one `run_source` per `(run_id, data_source_id)` using the README label table. Several labels for one source in one run fold into `detail`: each label with its status, its row count, and its old `detail` text. The row is `failed` when any folded label failed, and `ok` when every folded label is `ok`. `row_count` is the sum when every folded label has a non-null count, and null when any count is null. There is no kind `run_source_collision`. `Contract decimals`, `seed csv`, and any other unmapped label are counted in the migration log. They are not kind `run_source_unknown_label`.

```sql
SELECT COUNT(*) FROM run;               -- runs where kind in ('collect','networks','announcements')
SELECT COUNT(*) FROM review_item WHERE kind = 'run_seed';  -- 0
SELECT job, status, COUNT(*) FROM run GROUP BY 1, 2;
```

`app_setting` is one row per `meta` row. `rial_per_usdt` and `toman_per_usdt` are JSON numbers when the text is a finite number. Anything else for those two keys is a JSON string plus kind `fx_not_numeric`.

```sql
SELECT COUNT(*) FROM app_setting;       -- equals COUNT(*) FROM meta
SELECT key, jsonb_typeof(value) FROM app_setting WHERE key IN ('rial_per_usdt','toman_per_usdt');
```

`source_cursor` is one row per announcement feed. The primary key is `(data_source_id, job, feed)`. `job` is `announcements`. `feed` is the `announcement_cursors.source` name, so one exchange can keep a page for each feed. `cursor` is `next_page` as text, and `backfill_done` and `updated_at` copy. A feed name that does not map to a data source is logged and skipped. Kind `cursor_grain` is not written.

## Step 3 — `asset` and `exchange_ticker`

One `asset` per distinct `canonical` in `instruments`, `presence`, `token_contracts`, `announcement_tokens`, `selection_tokens`, `logo_assets`, and `alpha_checks`, except canonicals that step 4 folds onto one asset. Those aliases are not separate asset rows. A catalog symbol that matches no asset becomes its own asset in step 10, with no contract. When one English name exists, `name` is that name. When none exists, `name` is the symbol and no review row is written. The run report includes `tickerNameFallbacks`. Spellings that differ only by case, spacing, or punctuation are one name: the spelling seen on the most exchanges, then the mixed-case spelling, then the longer one. Filler words (`the`, `network`, `protocol`, `token`, `coin`, `finance`, `labs`, `ai`, `x`, and the same words in the plural) are dropped before that comparison, so `Immutable` / `Immutable X` and `Graph` / `The Graph` are one name. Tokenized stocks and ETFs also drop issuer wording (`xStock`, `tokenized stock`, `bStock` / `(bStocks)`, `Ondo`, `ETF`, `tokenized fund`) and fan tokens drop `fan token` plus a leading `S.S.`. A name that is only the ticker is not a second project. Rebrands that do not fall out of those rules are an explicit alias table (`EIGEN`, `FET`, `POL`, `MAGIC`, `BURGER`, `RBTC`, `ELON`, `TSMON`, `AVA`). The display name is the spelling used by the most exchanges. `AVNT`, `MEGA`, `RON`, `BOB`, `LIT`, `PROS`, `FUEL`, `AI`, `BNCB`, `BTT`, `OM`, `KNC`, `NFT`, and `GRAM` stay open: different tokens, fiat beside a crypto name, or still unclear. A fiat name (`Romanian Lei`, `Bolivian boliviano`) is never the same project as a crypto name. Name rules do not run when the source tickers have different contracts on the same chain. `exchange_asset_name` still stores the name that exchange sent. Two name groups that arrived from different tickers and share any `(chain, address)` are the same asset, and the most common spelling is kept. A catalog `en_name` that is itself a multiplier stem of that asset (`1M_Pepe` on `PEPE`) is not a second name. When two spellings remain different projects on one ticker (`Fuel Network` and `Etherparty` on `FUEL`), `name` stays the symbol and the row is kind `ticker_collision`, with the affected `exchange_ticker`, `listing`, and `alpha_batch_item` ids in `payload`. Kind `name_clash` is not written. Names of merged aliases fold onto the winner before that choice. `coingecko_id` stays null. This step does not split a ticker.

`exchange_ticker` is one row per distinct `(instruments.exchange, instruments.base)` whose multiplier the alias rules can fill. `1000BTTC` is multiplier 1000 of `BTT`. `10001000SATS` stays kind `unknown_multiplier`: LBank's contract spec reports `volumeMultiple` 1 for that symbol, the same figure it reports for `1000SATS`, so a face factor of 1,000,000 is not confirmed. Any other unfolded mismatch is the same kind. Those listings are not inserted. Case variants of one ticker are kind `ticker_case_variant`.

```sql
SELECT COUNT(*) FROM asset;
-- distinct canonicals in that union, minus merged alias symbols, plus exchange-only assets from step 10
SELECT COUNT(*) FROM asset WHERE name IS NULL OR symbol IS NULL;  -- 0
SELECT COUNT(*) FROM exchange_ticker WHERE multiplier IS NULL OR multiplier <= 0;  -- 0
SELECT COUNT(*) FROM review_item WHERE kind = 'unknown_multiplier';
```

Every `instruments` row that will become a listing must join to an `exchange_ticker`. The ones that do not are either kind `unknown_multiplier` or kind `canonical_base_clash` (several canonicals for one `(exchange, market, base)` are still listed on their own row when each row's own canonical is used; the clash is recorded, not used to drop the pair).

## Step 4 — `asset_contract`

Group `token_contracts` by chain and address after the chain map.

Non-empty address, one canonical, known chain: one row, `kind = token`, plus one `asset_contract_source` per source. Decimals prefer `contract_decimals` where `checked_at` is not null.

`(chain_id, address)` is one asset and is never duplicated. A placeholder address starts with `invalid-`. The numbered Gate form (`invalid-<symbol>-<digits>-<digits>`, including a CJK symbol such as `invalid-币安人生-870823-380`) and the short form (`invalid-BIT`) are each one open `placeholder_contract` with the pattern, the count, and up to five examples. They are not inserted. When several canonicals claim one non-empty address, ambiguous CoinGecko rows (`source = coingecko` and `ambiguous`) are dropped from identity and stored as resolved `ambiguous_contract_claim`. A known rebrand is kept: `FXS` stays with `FRAX`. If every remaining claimant is non-ambiguous, they merge into one asset. The winner is the symbol with the most distinct sources. A tie breaks toward the newer ticker (`RENDER` over `RNDR`, `FRAX` over `FXS`), then more exchanges, then more instrument rows, then the earlier symbol. Every venue ticker points at that asset. The merge is a resolved `asset_alias`. It stays an open `shared_contract` only when both sides also have other contracts and neither address set is a subset of the other. A single remaining canonical is inserted on that symbol, or on the merged asset when the symbol is an alias. Alpha checks for an address with no `asset_contract` are kind `skipped_contract`. A placeholder is not that kind.

Empty address: `kind = native`, `address` null, one per chain, using `isNativeAsset` only as the tie-break in the README. Leftovers are kind `native_contender` or `shared_native`.

```sql
SELECT COUNT(*) FROM asset_contract
WHERE (kind = 'native') IS DISTINCT FROM (address IS NULL);  -- 0

SELECT chain_id, COUNT(*) FROM asset_contract
WHERE kind = 'native' GROUP BY chain_id HAVING COUNT(*) > 1;  -- empty

SELECT COUNT(*) FROM asset_contract_source s
JOIN asset_contract c ON c.id = s.asset_contract_id
WHERE c.kind = 'token';
-- equals inserted token_contracts rows, counting an alias canonical as the winner and excluding a dropped ambiguous claim
```

For every inserted contract that has a final decimals reading, `asset_contract.decimals` equals that reading when the value is between 0 and 36. A null `contract_decimals.decimals` with a note does not disagree with a non-null reading. The copied value is the only non-null decimals, and `verified_at` is the earliest `checked_at` on a row that carries it. Out-of-range values are kind `decimals_out_of_range` and the column is null. Kind `decimals_disagree` is two non-null decimals, or two non-null `token_contracts.decimals` when no final reading exists.

`tried_at` copies `contract_decimals.tried_at` even when the reading is not final. When `checked_at` is set and the decimals were copied (0–36), `verified_at` is that `checked_at`. A null `checked_at` leaves `verified_at` null. `verified_at` means the decimals reading is final. It does not by itself set `status` to `verified`.

## Step 5 — `dex_check`

DEX markets, as soon as `asset_contract` exists. This step does not read `selections` or write `alpha_batch`. The desk does not copy a list of every DEX token. Each `alpha_checks` row with a non-null `checked_at` becomes up to three `dex_check` rows (Rango, KyberSwap, Dexscreener) for that contract, under the README blank-field rules. A check whose chain is empty is not stored and is not a review. A native asset with no chain, including tokenized stocks and `BERA`, is that case. A placeholder address is skipped the same way. A skipped contract on a known chain is kind `skipped_contract` and produces no `dex_check`. A `chain:<id>` value is still kind `unknown_chain`. Non-empty `kyber_dexes` is split on `|`, trimmed, empties dropped, and stored in `dex_names`. `top_dex` stays null on that Kyber row. The check reads `dex_check_latest` and the latest `alpha_checks` row per chain and address. Older rows stay as history. There is no kind `kyber_dex_list`. Unparseable numbers and dates are kind `dex_unparsed`. A date-only `dex_created` is that date at 00:00 UTC.

`run_id` is null on every row. There is no historical `run` with `job = dex_checks`.

`onchain_name` and `onchain_symbol` copy onto the contract here. A non-empty `onchain_symbol` that fails `symbolsMatch` in `lib/alpha/text.ts` (trim, uppercase, both sides non-empty) against `asset.symbol` sets `status = symbol_mismatch`. A contract step 4 already marked `ambiguous` stays `ambiguous`, and the mismatch is appended to `status_note`. `invalid` is unused.

`rango_tokens` is not copied and does not open kind `rango_cache`. The live cache stays outside this model. The app may keep refreshing `rango_tokens` until cutover. If that table is renamed, the unmanaged name is `cache_rango_token`. It is not in `schema-v3.sql` and can be dropped at any time. `dex_check` still stores the per-contract Rango quote.

```sql
SELECT COUNT(*) FROM dex_check WHERE run_id IS NOT NULL;  -- 0
SELECT COUNT(*) FROM dex_check d
JOIN asset_contract c ON c.id = d.asset_contract_id
WHERE c.kind = 'native' AND c.address IS NOT NULL;  -- 0
SELECT data_source_id, COUNT(*) FROM dex_check GROUP BY 1;
-- three groups at most: rango, kyberswap, dexscreener
SELECT COUNT(*) FROM run WHERE job = 'dex_checks';  -- 0
```

## Step 6 — `logo` and `logo_file`

Token identity, after `asset` exists. These tables do not wait for the Alpha batch. `logo_file` holds bytes. `logo` is the pointer. From `logo_assets` and `data/cdn_logos.csv`:

- `png` bytes → one `logo_file` variant `png`, `content` copied, `sha256` = `encode(sha256(content), 'hex')`, `fetched_at` copied. The pointer's `logo_file_id` is that id and `status` is copied.
- SVG text → one `logo_file` variant `svg`, `content` = UTF-8 bytes of `svg`, same hash and pointer rule.
- Stored `missing` or `ambiguous` with neither file → both variant pointers, that status, `logo_file_id` null, `checked_at` = `fetched_at`. No `logo_file` row.
- CSV path for a stem that equals `asset.symbol` → pointer `on_cdn` true, `cdn_path` set, `status = found`. `png_black` only from `black_variant`. No `logo_file` unless the database also has bytes for that variant.
- Both a CDN path and database bytes on one variant → pointer holds `cdn_path` and `logo_file_id`, file holds the bytes, plus kind `logo_cdn_mismatch`. A multiplier stem that fills a variant the asset already has (`1m_nft` on `NFT`) is the same file family. It sets `cdn_path` and does not open that review.
- A multiplier stem (`1k_bonk`, `1m_pepe`, `100k_floki`, `1b_babydoge`, `1m_nft`, and the same prefixes as `lib/collector/aliases.ts`) attaches to the base asset as a `logo` pointer with `cdn_path` set. The variant follows the file. A symbol-stem file for that variant keeps `cdn_path`. The multiplier path fills the variant only when that pointer does not already have one. A stem that does not fold onto an existing asset is counted in the migration log and has no logo row. `logo_file.asset_id` is not nullable, so the file is not stored without an asset. Kind `cdn_multiplier_stem` is not written.
- `logo_file.source` stores the chain and address used to find the art (`chain:address`). A placeholder address, or a lookup with neither chain nor address, stores null. That fact is not a review. Kind `logo_fetch_contract` is not written.
- `logo_assets.symbol` is kind `logo_symbol` only when it differs from `canonical` after an uppercase fold (`hfof` and `HFOF` are the same).
- `storage_url` stays null. A repeated hash for the same asset and variant inserts one `logo_file`. Identical png bytes that fold onto one asset after an alias merge (`$PAAL` and `PAAL`) are one file. The check counts distinct `(asset, sha256)` among rows that fold onto an asset, not raw `logo_assets` rows.

```sql
SELECT COUNT(*) FROM logo_file WHERE variant = 'png';
-- equals distinct (asset id, sha256) of logo_assets png bytes that fold onto an asset
SELECT COUNT(*) FROM logo_assets WHERE svg IS NOT NULL AND svg <> '';  -- equals svg logo_file rows
SELECT asset_id, variant FROM logo
WHERE status = 'found' AND logo_file_id IS NULL AND NOT on_cdn;  -- empty
SELECT COUNT(*) FROM logo_file WHERE content IS NULL AND storage_url IS NULL;  -- 0
SELECT canonical FROM logo_assets WHERE status = 'missing'
  AND NOT EXISTS (
    SELECT 1 FROM logo g
    JOIN asset a ON a.id = g.asset_id
    WHERE a.symbol = logo_assets.canonical AND g.status = 'missing'
  );  -- empty
```

## Step 7 — `listing` and `listing_daily`

One `listing` per `instruments` row that has an exchange, a market, a non-empty quote, a symbol, and an `exchange_ticker`. Dates blend `presence` only when the canonicals agree. Orphans in `presence` are kind `orphan_presence`. A Bitunix futures orphan is resolved: the 2026-10-09 collect truncated the base, and the instrument row is the one kept. Other exchanges stay open.

`status = active` when `last_seen_on` equals the max `last_seen_on` among inserted listings of that market. `last_seen_on` is `GREATEST(instruments.last_seen, presence.last_seen)` when the canonicals agree. Held-out instruments do not move that max. Every other inserted listing starts as `delisted`, `delisted_origin = disappeared`, `delist_announcement_id` null. Step 9 may change that origin to `announcement`, and may set `delist_announcement_id` on an active listing as a pending delist. `delisted_on` is the earliest later `last_seen` on that market, else the day after `last_seen_on`.

`listing_daily` is one row per snapshot of an inserted listing. Volume is the snapshot's, cast from `float8` to `numeric` with PostgreSQL's cast and no rounding. The instrument's own volume fills `last_seen` only when that day has no snapshot. `price_usd` stays null. `run_id` is set only when `snapshots.fetched_at` equals exactly one `listings` run's `started_at`. Otherwise `run_id` stays null and no review row is written. A snapshot `canonical`, `base`, or `quote` that disagrees with the listing is kind `snapshot_disagrees`. The daily row is still stored. A Bitunix futures snapshot on 2026-10-09 is resolved: that collect truncated symbols (`LTCUSDT` stored as `LTCUSD`, bases cut to two letters) and recorded USDC as USDT. The instrument parse is kept. A snapshot symbol from that day that is a unique prefix of exactly one longer instrument symbol, and that did not join a listing, is stored on the longer listing with the same resolved review. Other disagreements stay open. Per-day `listing_date` history is dropped. A differing `listing_date` is not kind `snapshot_disagrees`. The only date kept is `listing.listed_on` with `listed_on_origin`. For a Nobitex listing, `nobitex_content.listing_at` is also applied when that Tehran calendar day is earlier than the stored `listed_on`, or when the stored origin is `first_seen` and the content day is on or before `first_seen_on`. The origin becomes `exchange_api`. A later content day does not move `listed_on`. An earlier `exchange` date is kept. The live Bitunix ticker feed returns full `USDT` and `USDC` symbols. Coin-margined `USD` contracts (`LTCUSD` with quote `USD`) are parsed as `USD`, after `USDT` and `USDC`, so they are not labeled `USDT`.

```sql
-- fresh inserted pairs = COUNT(*) FROM listing WHERE status = 'active'
-- stale inserted pairs = COUNT(*) FROM listing
--   WHERE status = 'delisted' AND delisted_origin IN ('disappeared', 'announcement')

SELECT COUNT(*) FROM listing
WHERE (status = 'delisted') IS DISTINCT FROM (delisted_on IS NOT NULL)
   OR (delisted_on IS NULL) IS DISTINCT FROM (delisted_origin IS NULL);  -- 0
```

The pair count of `listing` plus the held-out instrument rows (kinds `unknown_multiplier`, `unknown_exchange`, `unknown_market`, `empty_quote`) equals `COUNT(*) FROM instruments`.

## Step 8 — announcements

Insert `announcement` with copied ids, `market_change` renamed to `market_condition`, and `languageOf(title)` where `language` is null. A repeated `url` keeps the smallest `announcements.id`. The others, with their token rows, are kind `duplicate_announcement_url`.

Then `announcement_asset`. The old primary key is already one row per `(announcement_id, canonical)`.

```sql
SELECT COUNT(*) FROM announcement a
JOIN announcements o ON o.id = a.id
WHERE o.category = 'market_change' AND a.category::text <> 'market_condition';  -- 0

SELECT COUNT(*) FROM announcements o
WHERE NOT EXISTS (SELECT 1 FROM announcement a WHERE a.id = o.id);
-- equals review rows that skipped an announcement (duplicate url, unknown exchange, bad category)

SELECT COUNT(*) FROM source_cursor WHERE job = 'announcements' AND btrim(feed) <> '';
-- equals announcement_cursors whose source name maps to a data source
SELECT COUNT(*) FROM review_item WHERE kind = 'cursor_grain';  -- 0
```

## Step 9 — prefer a delisting announcement

Link a delisting when it matches the exchange, category `delisting`, and the asset, and `published_at` is not null. The market agrees when `announcement_asset.market_type` equals the listing's market. A null market with subcategory `futures_delisting` or `spot_delisting` uses that market. A null market with no such subcategory links only when that asset has a single market type on the exchange. It does not attach a futures notice to a spot listing, or an unscoped notice to every market of an asset that trades more than one. The exchange on the announcement is the exchange on the listing. The earliest `published_at`, then the smallest `announcement.id`, wins. `last_seen_on` is the later of `instruments.last_seen` and `presence.last_seen`. A listing is active when that date is the latest seen date of its market, which is the day the collector wrote the snapshot.

A listing that has already disappeared keeps `delisted_on` as that disappearance date. `delisted_origin` becomes `announcement` and `delist_announcement_id` is that id. The date is not moved back to `published_at`. An announcement published before the pair disappeared is normal.

A listing that is still active stays active. `delist_announcement_id` is the pending delist. `delisted_on` and `delisted_origin` stay null. The only review is kind `delist_still_trading`: `last_seen_on` is more than 14 days after the announcement's UTC date. Kinds `delist_announcement_before_last_seen` and `delist_announcement_unscoped` are not written.

```sql
SELECT l.id FROM listing l
LEFT JOIN announcement a ON a.id = l.delist_announcement_id
WHERE l.delisted_origin = 'announcement'
  AND (a.id IS NULL OR a.category::text <> 'delisting'
       OR a.published_at::date > l.delisted_on);  -- empty

SELECT COUNT(*) FROM listing
WHERE status = 'active' AND delist_announcement_id IS NOT NULL
  AND (delisted_on IS NOT NULL OR delisted_origin IS NOT NULL);  -- 0

SELECT COUNT(*) FROM listing WHERE delisted_origin = 'disappeared' AND delist_announcement_id IS NOT NULL;  -- 0
```

## Step 10 — `exchange_asset_name`

When `nobitex_content` has rows, those rows are the Nobitex names and the Nobitex `fa_catalog` rows are not also loaded. `en_name` is the content `name`. `fa_name` is `faName` with a `1k_` / `100k_` / `1m_` / `1b_` prefix removed, because `exchange_asset_name` is one row per asset and the other Iranian exchanges store the base project's name (`شیبا`, not `1k_شیبا`). The factor stays on `exchange_ticker.multiplier`, using `altSymbol` as the base (`1k_shib` → 1000 × SHIB). `fa_symbol` stays null: Nobitex publishes no Persian ticker. `rls` / `irt` is the toman quote and is not an asset. A content symbol that matches no asset becomes its own asset, with one Nobitex ticker and this name, and no contract. A content symbol with no Nobitex listing is `to_be_listed` when that flag is set and `convert_only` otherwise. Keyword aliases are logged and not merged. The Persian generator learns these `faName` values before the reference file.

From `fa_catalog` first, `origin = exchange`. Skip empty names. A symbol that does not fold onto an asset becomes its own asset: one `exchange_ticker` on that exchange and one `exchange_asset_name` with the catalog `en_name`, `fa_name`, and `fa_symbol` (`origin = exchange`). No contract is invented, and no name is written for another exchange. The same symbol on a second exchange, with no shared contract, is an open `symbol_only_match`. Kind `fa_catalog_unmatched` is not written. Two non-empty names that fold onto one `(exchange, asset)` are kind `fa_name_clash` and no name row is written, unless one of them is the old ticker of a merge and the other is the ticker that exchange lists now. The current ticker's name is stored. The old ticker's name is logged and is not a review. A Nobitex clash does not also get a generated row.

Then fill Nobitex gaps for assets that already had a contract or a listing. Exchange-only assets are skipped, so a Bitpin-only catalog token does not also get a Nobitex name. Each remaining asset with no Nobitex `exchange_asset_name` and no Nobitex `fa_name_clash` uses the same generator as the checklist (`lib/alpha/fa-generate.ts`). A ticker that contains CJK is not translated. The English name has to already be stored: a catalog `en_name`, `data/fa_names_reference.csv`, or one `asset_contract.onchain_name`. When that English name exists, `fa_name` is generated from it, `fa_symbol` stays blank, and `origin = generated`. When it does not, `fa_name` and `fa_symbol` stay blank: no name row is written, and `generated_empty` is not opened. A Latin ticker that still generates nothing is `generated_empty`. Generated does not replace `exchange` or `manual`. This backfill writes no `manual` rows. The reference file is training data. It is not loaded as catalog rows.

```sql
SELECT COUNT(*) FROM exchange_asset_name n
JOIN exchange e ON e.id = n.exchange_id
WHERE n.origin::text = 'generated' AND e.code <> 'nobitex';  -- 0

SELECT COUNT(*) FROM exchange_asset_name WHERE origin::text = 'manual';  -- 0

SELECT COUNT(*) FROM exchange_asset_name
WHERE origin::text = 'generated'
  AND fa_name IS NULL AND fa_symbol IS NULL;  -- 0

SELECT COUNT(*) FROM exchange_asset_name
WHERE en_name IS NULL AND fa_name IS NULL AND fa_symbol IS NULL;  -- 0
```

## Step 11 — `alpha_batch`

`alpha_batch` copies `selections`, including ids. `status` is `draft` on every row.

`alpha_batch_item` is one row per asset in a selection. `asset_id` is that asset. `asset_contract_id` is null. `decision` is `pending`. `decision_note` is null. `added_at` is `selections.created_at`. A ticker with no contract still has a row. A second selection token that folds onto an asset already in that batch is a resolved `selection_alias`. A canonical with no asset is `selection_asset_missing`. Those two review counts plus `alpha_batch_item` equal `selection_tokens`.

There is no `alpha_export` table. `exported_at` stays null and every `x_*` column and `frozen_at` stay null. There is no stored checklist CSV and no stored logo ZIP to copy. Logo rows already exist from step 6. DEX rows already exist from step 5. The export routes in the cutover section fill `x_*` on included items and set `exported_at` and `status = exported`. Those columns store logo file ids and the name strings. They do not store `dex_check` ids.

```sql
SELECT COUNT(*) FROM alpha_batch_item
  + (SELECT COUNT(*) FROM review_item WHERE kind = 'selection_alias')
  + (SELECT COUNT(*) FROM review_item WHERE kind = 'selection_asset_missing');
-- equals COUNT(*) FROM selection_tokens
SELECT COUNT(*) FROM alpha_batch_item WHERE asset_contract_id IS NOT NULL;  -- 0
SELECT COUNT(*) FROM alpha_batch_item WHERE decision::text <> 'pending';    -- 0
SELECT COUNT(*) FROM alpha_batch WHERE status::text <> 'draft';             -- 0
SELECT s.id FROM selections s
WHERE NOT EXISTS (SELECT 1 FROM alpha_batch n WHERE n.id = s.id);  -- empty
SELECT COUNT(*) FROM alpha_batch WHERE exported_at IS NOT NULL;  -- 0
SELECT COUNT(*) FROM alpha_batch_item
WHERE frozen_at IS NOT NULL OR x_chain_id IS NOT NULL OR x_symbol IS NOT NULL
   OR x_fa_name IS NOT NULL OR x_logo_png_file_id IS NOT NULL;  -- 0
```

## Reconciliation before any reader flips

```sql
SELECT kind, COUNT(*) FROM review_item WHERE status = 'open' GROUP BY kind ORDER BY kind;
```

That histogram is the queue. Then:

- Sum of `listing` rows and held-out instrument keys equals `COUNT(*) FROM instruments`.
- `COUNT(*) FROM listing WHERE status = 'active'` equals the fresh inserted pairs. Stale inserted pairs are `delisted` with `delisted_origin` `disappeared` or `announcement`. Freshness uses `GREATEST(instruments.last_seen, presence.last_seen)` and the max among inserted listings of that market.
- `COUNT(*) FROM alpha_batch_item` plus `selection_alias` plus `selection_asset_missing` equals `COUNT(*) FROM selection_tokens`.
- Kind `fa_catalog_unmatched` is absent. An open `shared_contract` has no `asset_contract` on that chain and address. Alias symbols are not themselves assets.
- A batch reloaded from `selections` is `draft` with `exported_at` null, and its items are `pending` with no `x_*`, unless a frozen export was snapshotted before the truncate and written back. Unfrozen items still have no contract and no export columns.
- `COUNT(*) FROM dex_check WHERE run_id IS NOT NULL` is 0.
- `verified_at` is set only where a final decimals reading was copied (`decimals` between 0 and 36). A null decimals note does not block that copy. A contract with no non-null reading has `verified_at` null. `tried_at` may still be set.
- A Kyber row whose source `kyber_dexes` was non-empty has `dex_names` set and `top_dex` null. Kinds `kyber_dex_list`, `rango_cache`, `run_source_collision`, `cursor_grain`, `run_seed`, `run_source_unknown_label`, `logo_fetch_contract`, `cdn_multiplier_stem`, `name_clash`, `delist_announcement_before_last_seen`, and `delist_announcement_unscoped` are absent. Kind `ticker_collision` is present only where two English names are different projects, after filler words are removed and after names that share a contract are folded.
- Generated `exchange_asset_name` rows are Nobitex only, and none sit on an asset that has a Nobitex `fa_name_clash`.
- Copied announcement ids that exist on both sides have the same `source_url` / `url` and the same `title`.
- A sample of 20 `listing_daily.volume_usd` values equals `snapshots.volume_usd::numeric` for the same pair and day, with no rounding beyond PostgreSQL's cast.
- Application reads of `listing`, `asset`, `announcement`, `dex_check`, and `review_item` are schema-qualified (`v3.`). An unqualified `FROM listing` in `lib/` or `app/` is still a miss, because `search_path` would hit `public`.

## Read switch

The pages read schema `v3` by default. Public stays the write source and is not dropped. After a collect that stored at least one source, the cron applies an incremental refresh of that job only: listings refresh new and updated listings, that day's `listing_daily` rows, new tickers and assets, and the FX settings; networks refresh new contracts, their sources, and decimals; announcements refresh new rows and links. The refresh is one transaction. A second run of the same day changes nothing when public has not changed. It does not truncate v3 and it does not call `backfillV3`. `npm run db:migrate-v3` remains the full rebuild, for the first load and for recovery. A full rebuild measured about 9 minutes on production at `8a8adac`, which does not fit a 60 second Hobby function. The incremental refresh uses `V3_MIGRATION_DATABASE_URL` when it is set, otherwise `DATABASE_URL`, and it refuses a host whose name contains `-pooler`. If schema v3 is missing, the refresh fails and tells you to run the full rebuild. It does not start that rebuild inside the cron.

`READ_SCHEMA=public` or `READ_SCHEMA=v3` wins over the database. When the env var is unset, `public.meta` key `read_schema` (`public` or `v3`) is next, then the same key in `v3.app_setting`. The cron does not delete `read_schema`. When none of those is set and `v3.listing` exists, the read is v3. When v3 has not been built, the read stays on public.

Overview and the desk show `COUNT(DISTINCT asset_id)` as the large number and the active pair count in a smaller, grayer font. The 7-day and 30-day cells use the same two numbers, from `listed_on` (v3) or the exchange-or-first-seen date (public). "Collected at" stays on `source_results`. Announcement category `market_condition` is shown as `market_change`. The Nobitex content list stays in `public.nobitex_content`. A checklist check written after the last refresh still shows, because a newer `alpha_checks` row wins over `dex_check_latest` until the next full rebuild. Selections stay in `public.selections`. The cron does not reload `alpha_batch`. A frozen `alpha_batch_item` (`frozen_at` and the `x_*` columns) is left as it was. The full rebuild still reloads selections as draft, then writes any snapshotted frozen rows back onto the matching asset and batch. If a frozen row cannot be matched, the rebuild rolls back and the previous v3 copy, including the freeze, stays. The export route does not write `x_*` yet. Writer steps that stop writing public are later.

## Dual-read, then cutover

The read half of this sequence is what shipped, in the section above. The steps below are the original order. The writer flip that stops writing public is not part of that change.

Old tables stay the write source until that cron flips. A route dual-reads by computing the v3 answer, returning the old answer, and recording a mismatch. A mismatch is a log line with the route, the key, and both values. It is not a second copy of the whole payload in `review_item`. After a clean stretch of that route's traffic, the route returns the v3 answer. The writer for that data flips only after the read has flipped.

The Rango book stays outside this model. A DEX check can append `dex_check` for any stored `asset_contract` and may still refresh `rango_tokens` until cutover. That cache is not copied and is not kind `rango_cache`. If it is renamed, the unmanaged name is `cache_rango_token`, droppable at any time, and it is not one of the 24 tables. `run_source` is one row per data source; several labels fold into `detail`. Announcement feeds are one `source_cursor` each, keyed by `(data_source_id, job, feed)`. The overview "collected at" cell stays on `source_results`. `lib/overview.ts` can read `listing_current` for the two counts below and still read `source_results` for the timestamp.

### 1. Announcements read

`lib/announcements/query.ts`, `GET /api/announcements`, page `/announcements` (`components/announcements-feed.tsx`).

Compare count, id, title, url, category (`market_change` read as `market_condition`), and the canonical set. Rows skipped as `duplicate_announcement_url` are expected diffs. The listed-on filter joins `instruments` today (`lib/announcements/query.ts`). The v3 side of that filter joins `listing` where `status = active`.

Flip the read. `GET /api/cron/announcements` (05:10 UTC, `vercel.json`) still writes `announcements` only.

### 2. Overview counts

`lib/overview.ts`, `GET /api/overview`, page `/overview`.

Per exchange and market type, over `listing_current` where `status = 'active'`:

- The main number is `COUNT(DISTINCT asset_id)`. PEPE/USDT and PEPE/IRT count once: same `asset_id`, same exchange, same market type, two quotes. Dual-read compares this to today's distinct-canonical count (`COUNT(*)` of the grouped `(canonical, exchange, market)` rows in `lib/overview.ts`).
- Directly beside it, `COUNT(*)` is the number of markets (pairs), in a smaller, grayer font. Dual-read compares that to the pair count of fresh `instruments` rows, not to today's headline number.

The 7-day and 30-day counts use `listed_on` against `COALESCE(presence.exchange_listing_date, presence.first_seen)` at the same asset grain: distinct assets as the main number, and the pair count beside them in the same smaller, grayer font. The 7-day announcement count is unchanged. Leave the "collected at" cell on `source_results`.

The desk uses these same two numbers wherever it shows a count. The cell itself stays one cell per asset, exchange, and market.

### 3. Token networks

The network list inside `lib/desk.ts` `loadBoard`, shown on `/` and `/token/[token]`.

Compare chain and address. An empty `contract_address` lines up with `kind = native` and a null address. `ambiguous = true` lines up with `status = ambiguous`. Ship this on `GET /api/token/[token]` before the board grid flips. The grid still uses `instruments` for cells.

### 4. Selections and logos

`lib/logos/store.ts`. Routes `GET/POST /api/selections`, `GET/PUT /api/selections/[id]`, `GET /api/logos/status`, `POST /api/logos/fetch`, `GET /api/logos/asset/[canonical]`, `POST /api/logos/export`. Desk pieces: `components/board.tsx`, `components/logo-bar.tsx`.

Selections read and write `alpha_batch` / `alpha_batch_item`. Logos read and write Token identity: `logo` is the pointer, `logo_file` holds the bytes. The two groups share this module. They are not the same tables.

The selection API returns the same canonical list. It does not expand a null `asset_contract_id` into one entry per contract. Logo status and byte lengths match, variant by variant. `on_cdn` on the `logo` pointer replaces the CSV-only computation once this route flips. `storage_url` is unused.

`POST /api/logos/export` (`exportSelection`, manifest from `toManifestCsv`) returns the ZIP and, when `exported_at` is still null, runs the same freeze as `GET /api/alpha/export` below. It points `x_logo_png_file_id` and `x_logo_svg_file_id` at the `logo_file` rows packed in that ZIP, and copies `x_logo_cdn_path` from the pointer. It does not insert a `logo` or `logo_file` row. Backfill leaves `decision` at `pending`, so this route freezes nothing until the UI has set `decision = include`. It does not flip `pending` to `include`.

Flip these reads before Alpha. Alpha flags call `logoStatus`. The logo ZIP freeze waits until this read is the one the route returns.

### 5. DEX checks

`dex_check` is DEX markets. It is not an Alpha table and not part of an export. Today `POST /api/alpha/check` (`runChecklistBatch` in `lib/alpha/store.ts`) requires `selectionId` and only checks contracts on that selection.

After the switch, the writer runs for any `asset_contract` the desk already has. The caller passes that contract, by id or by chain and address that resolve to one row. It does not require an `alpha_batch`, a selection, or `?sel=`. One call appends up to three `dex_check` rows for that contract (Rango, KyberSwap, Dexscreener), inserts one `run` with `job = dex_checks`, and sets `dex_check.run_id`. The checklist page may still ask for the contracts on a batch, by calling that same writer once per contract. A contract on no batch is a legal target. The desk does not ingest every DEX token, and there is no DEX listing table. The recorded facts are whether the contract exists on that DEX, liquidity, volume, and slippage.

`GET /api/alpha/checklist` can show `dex_check_latest` for a contract while the page is open. That read does not copy the check onto the batch item.

While the old checklist is still what the route returns, a selection-scoped call keeps overwriting `alpha_checks` and also appends `dex_check` with `run_id` set. After the DEX read flips, the writer appends `dex_check` and `run` only, and it accepts a contract outside any selection. `rango_tokens` may keep its 12-hour replace-the-table behavior until cutover. It is not part of this model. The unmanaged name, if renamed, is `cache_rango_token`.

### 6. Alpha

`lib/alpha/store.ts` for the batch, the names, and the file. Page `/alpha`. Routes `GET /api/alpha/checklist`, `GET /api/alpha/export`. The check route is the DEX writer in the previous section.

Compare row identity `(canonical, chain, address)`, on-chain name and symbol, and `fa_name` / `fa_symbol` after the same catalog-then-generate rule. Generated names are still computed in `lib/alpha/fa-generate.ts`. They are not read from `exchange_asset_name`. Provider columns on the page come from `dex_check_latest`. They are not batch columns.

`GET /api/alpha/export` (`toChecklistCsv` in `lib/alpha/text.ts`) returns the CSV. When `alpha_batch.exported_at` is null, the same request freezes the batch:

- Set `status = exported` and `exported_at` to the request time. That pair is written once. The DDL does not check the pair. The route keeps them together.
- For each item with `decision = include`, fill `x_chain_id`, `x_contract_kind`, `x_address`, `x_decimals`, `x_symbol`, `x_en_name`, `x_fa_name`, `x_fa_symbol`, `x_fa_origin`, `x_logo_png_file_id`, `x_logo_svg_file_id`, `x_logo_cdn_path`, and `frozen_at`.
- `frozen_at` is legal only for `include`, and only when chain, kind, decimals, symbol, `x_fa_name`, and `x_fa_symbol` are non-null. `x_decimals` is 0–36. Native means `x_address` is null. `x_en_name`, `x_fa_origin`, and the logo columns are written when the route has them. The check does not require them.
- Use the item's `asset_contract_id` when it is set. When it is null and that asset has exactly one contract, use that contract. Several contracts and a null `asset_contract_id`: do not pick a chain. Leave the item unfrozen.
- Do not guess a blank decimal as 0. Do not invent a Persian name. `x_fa_origin` is `exchange` when the catalog supplied the name and `generated` when the generator did. A blank `fa_name` or `fa_symbol` leaves the item unfrozen. `fa_source` of `none` has no legal `value_origin`.
- Pending and exclude rows stay unfrozen. The route does not change `decision`.
- A batch that already has `exported_at` is not written again. The file is built from the frozen `x_*` columns. A resend is a new `alpha_batch` with a new `?sel=` id, `status = draft`, `exported_at` null, and items copied with `asset_id`, `asset_contract_id`, `decision`, and `decision_note` only. The new items have null `x_*` and null `frozen_at`.
- The route does not insert `logo`, `logo_file`, or `dex_check` rows. Past downloads are not reconstructed.

### 7. Desk

`lib/desk.ts` `loadBoard`, `GET /api/board`, `GET /api/token/[token]` for the cells, pages `/` and `/token/[token]` (`components/board.tsx`, `components/token-detail.tsx`).

The v3 query must aggregate the way the desk does now, not return one row per pair. Group active listings by asset, exchange, and market. Sum `volume_usd` across quotes. `listed_on` is the cell date. FX rates come from `app_setting`. A pair with `status = delisted` is absent, which is what `last_seen = MAX(last_seen)` does today.

Any count on the desk uses the same two numbers as the overview: `COUNT(DISTINCT asset_id)` as the main number, and `COUNT(*)` (pairs) beside it in a smaller, grayer font, over `listing_current` where `status = 'active'`, grouped by exchange and market type. The cell itself is still one cell per asset, exchange, and market.

This read flips last. The diff to clear is: same canonical set per cell, same summed volume within the `float8` cast, same listed date, and the same two counts as the overview dual-read.

### 8. Writers

After the matching read is on v3, and not before:

| Order | Cron | Schedule | Module | What dual-write means |
| --- | --- | --- | --- | --- |
| 1 | `GET /api/cron/announcements` | 05:10 UTC | `lib/announcements/store.ts` | Insert into `announcement` and `announcements`. Until this cron flips, page cursors stay in `announcement_cursors`. The backfill already filled `source_cursor` with one row per feed. When the writer flips, it writes that same grain: `job = announcements` and `feed` equal to the source name. |
| 2 | `GET /api/cron/networks` | 04:40 UTC | `lib/collector/networks.ts`, `lib/collector/decimals.ts` | Write `token_contracts` and `asset_contract` / `asset_contract_source`. Empty address becomes `kind = native`. Decimals land on `asset_contract` only, and still copy onto `token_contracts` while the old read exists. |
| 3 | `GET /api/cron` | 04:20 UTC | `lib/collector/store.ts` | Write `instruments` and `listing` / `listing_daily`. A pair missing from this collect, previously `active`, becomes `delisted`, `delisted_origin = disappeared`, `delisted_on` = this collect's UTC day (`seenOn`). |

Scripts follow the module: `scripts/announcements.ts`, `scripts/networks.ts`, `scripts/decimals.ts`, `scripts/collect.ts`. `scripts/seed.ts` writes the old tables only. `seed` has no `run.job`. Those rows are loaded into `listing` by re-running step 7 for the new instrument keys, not by inventing a job name.

`POST /api/logos/fetch` writes `logo_assets` and, until the logo read has flipped, also writes a `logo_file` (`content` holds the bytes, `sha256` is the hash of those bytes) and updates the `logo` pointer (`logo_file_id`, `status`, `checked_at`). `storage_url` stays null. After the logo read flips, it writes `logo_file` and `logo` only. It does not set `exported_at`.

The DEX check writer inserts a `run` with `job = dex_checks` and appends `dex_check` for the requested `asset_contract`. The contract does not have to sit on an `alpha_batch`. Until the checklist read has flipped, a call that still arrives with a selection also overwrites `alpha_checks` for the contracts it touched.

Stop dual-write on the next successful cron after the read flip has been clean. The old table then freezes.

`ensureSchema` stays on `SCHEMA_SQL` through all of this. Replacing that string with `schema-v3.sql` is a later change, done in the same deploy that drops the old tables, with `IF NOT EXISTS` or an equivalent guard so a second boot does not fail on `CREATE TYPE`.

## Rollback

| Point | What is true | What to do |
| --- | --- | --- |
| Steps 0–11 done, no reader flipped | Old tables are the product. New tables are a copy. | Drop the new tables and types, or restore the pre-step-0 snapshot. Redeploy is unnecessary. |
| Dual-read | The route returns the old payload. | Turn the comparison off. Leave the new tables. |
| Read flipped, writer still old | Old tables are still current. | Redeploy the previous reader. Rebuild the new tables from the old ones if the copy drifted. |
| Dual-write | Both sides receive the cron. | Stop the cron, redeploy the old writer and reader. Trust the old tables. Rebuild v3 from them. |
| Writer flipped, old tables frozen | v3 is the product. | Restore the snapshot taken just before that writer flip, and redeploy the previous release. |

Do not drop an old table until all three of these are true:

- One `/api/cron`, one `/api/cron/networks`, and one `/api/cron/announcements` have finished on v3 alone.
- The desk, overview, announcements, Alpha, and DEX-check dual-read diffs are empty on that same window.
- The third snapshot is restorable.

## Switch order

1. `lib/announcements/query.ts` and `GET /api/announcements`.
2. `lib/overview.ts` counts. The main number is distinct active assets per exchange and market type. The pair count sits beside it in a smaller, grayer font. Leave `source_results` in place for the timestamp.
3. Network list in `lib/desk.ts` for `GET /api/token/[token]`.
4. `lib/logos/store.ts` for selections (`alpha_batch`) and for logos (`logo`, `logo_file`). Logo reads and writes are Token identity. `POST /api/logos/export` freezes included items and sets `exported_at` and `status = exported` once that read is what the route returns. A batch already exported is not written again.
5. DEX check writer. It accepts any `asset_contract`, inserts `run` with `job = dex_checks`, and appends `dex_check` with `run_id` set. A selection is not required. `rango_tokens` stays an unmanaged cache (`cache_rango_token` if renamed), not one of the 24 tables.
6. `lib/alpha/store.ts` for the checklist and `GET /api/alpha/export`. The export fills `x_*` and `frozen_at` on included items and sets `alpha_batch.exported_at` and `status = exported` in the same request that returns the CSV. It does not store `dex_check` ids and it does not write the logo tables. A resend is a new batch.
7. `loadBoard` cell grid for `GET /api/board` and the token page.
8. `lib/announcements/store.ts` with the 05:10 cron.
9. `lib/collector/networks.ts` and `lib/collector/decimals.ts` with the 04:40 cron.
10. `lib/collector/store.ts` with the 04:20 cron.
11. Logo fetch route, in the same change as switch-order item 4's writer half, once that read is clean. New bytes create a `logo_file` and update the `logo` pointer.
12. Later, not in the first cutover: replace `SCHEMA_SQL` and drop the 17 tables, in the same deploy, with `IF NOT EXISTS` or an equivalent guard so a second boot does not fail on `CREATE TYPE`. `cache_rango_token` stays unmanaged and is not dropped by that step unless someone drops it on purpose. `source_cursor` keeps one row per announcement feed (`data_source_id`, `job`, `feed`). `run_source` stays one row per data source.
