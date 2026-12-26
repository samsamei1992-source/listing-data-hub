-- Listing Desk data model v3 (PostgreSQL / Neon)
-- Conventions: singular snake_case tables; surrogate `id` PKs on entities, composite PKs on pure link tables;
-- FKs named <table>_id, indexed; *_at = timestamptz, *_on = date; money/volume = numeric; every row has created_at/updated_at
-- where it is mutable; closed value lists are Postgres enums, open lists are lookup tables.

-- ===== Enums (closed lists) =====
CREATE TYPE exchange_tier      AS ENUM ('tier1','tier2','local');
CREATE TYPE market_type        AS ENUM ('spot','futures','margin','alpha','convert');
CREATE TYPE listing_status     AS ENUM ('active','suspended','delisted');
CREATE TYPE delist_origin      AS ENUM ('disappeared','announcement','exchange_api','manual');
CREATE TYPE date_origin        AS ENUM ('exchange','first_seen','exchange_api');
CREATE TYPE contract_status    AS ENUM ('unverified','verified','ambiguous','symbol_mismatch','invalid');
CREATE TYPE value_origin       AS ENUM ('exchange','generated','manual');
CREATE TYPE logo_variant       AS ENUM ('png','svg','png_black');
CREATE TYPE logo_status        AS ENUM ('found','missing','ambiguous','skipped');
CREATE TYPE contract_kind      AS ENUM ('native','token');
CREATE TYPE review_status     AS ENUM ('open','resolved','ignored');
CREATE TYPE ann_category       AS ENUM ('delisting','rebrand','market_condition','listing','other');
CREATE TYPE match_confidence   AS ENUM ('high','medium','low');
CREATE TYPE run_status         AS ENUM ('running','ok','partial','failed');
CREATE TYPE source_kind        AS ENUM ('exchange','aggregator','dex_data','logo','chain_rpc','reference');

-- ===== Reference =====
CREATE TABLE exchange (
  id          smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]+$'),   -- 'binance','nobitex'
  name        text NOT NULL,
  tier        exchange_tier NOT NULL,
  country     text,
  website_url text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE market (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange_id  smallint NOT NULL REFERENCES exchange(id),
  type         market_type NOT NULL,
  local_name   text,                     -- 'Tdex', 'تعهدی', 'اهرم حرفه‌ای'
  url_pattern  text,                     -- deep-link template, e.g. https://…/{symbol}
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exchange_id, type),
  UNIQUE (id, exchange_id)                -- target for listing's same-exchange check
);

CREATE TABLE chain (
  id           text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]+$'),          -- 'ethereum','bsc','solana'
  name         text NOT NULL,
  is_evm       boolean NOT NULL,
  explorer_url text                                                   -- template with {address}
);

CREATE TABLE data_source (                                           -- every external system we read
  id    smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code  text NOT NULL UNIQUE,                                         -- 'binance','kyberswap','dexscreener','trustwallet'
  kind  source_kind NOT NULL,
  exchange_id smallint REFERENCES exchange(id)                        -- set when the source is an exchange
);

CREATE TABLE chain_source_ref (                                       -- the id each provider uses for a chain
  chain_id       text     NOT NULL REFERENCES chain(id),
  data_source_id smallint NOT NULL REFERENCES data_source(id),
  external_id    text     NOT NULL,                                   -- 'bsc' / '56' / 'BSC'
  PRIMARY KEY (chain_id, data_source_id)
);

-- ===== Token identity =====
CREATE TABLE asset (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  symbol        text NOT NULL,                                        -- canonical ticker, not unique on purpose
  name          text NOT NULL,
  coingecko_id  text UNIQUE,
  ucid          integer CHECK (ucid IS NULL OR (ucid > 0 AND ucid <= 2147483647)), -- CoinMarketCap id
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_symbol_idx ON asset (symbol);

CREATE TABLE asset_contract (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id        bigint NOT NULL REFERENCES asset(id),
  chain_id        text   NOT NULL REFERENCES chain(id),
  kind            contract_kind NOT NULL DEFAULT 'token',             -- native = ETH on ethereum, BTC on bitcoin
  address         text,                                               -- NULL only for native; EVM stored lowercase
  decimals        smallint CHECK (decimals BETWEEN 0 AND 36),
  onchain_name    text,
  onchain_symbol  text,
  status          contract_status NOT NULL DEFAULT 'unverified',
  status_note     text,
  verified_at     timestamptz,                                         -- set when a final decimals reading is copied
  tried_at        timestamptz,                                         -- retry clock; null checked_at means try again
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_id, address),
  UNIQUE (id, asset_id),                                              -- target for selection_item's same-asset check
  CHECK ((kind = 'native') = (address IS NULL))
);
CREATE UNIQUE INDEX asset_contract_one_native_per_chain ON asset_contract (chain_id) WHERE kind = 'native';
CREATE INDEX asset_contract_asset_idx ON asset_contract (asset_id);

CREATE TABLE asset_contract_source (                                  -- who reported this contract (provenance)
  asset_contract_id bigint   NOT NULL REFERENCES asset_contract(id) ON DELETE CASCADE,
  data_source_id    smallint NOT NULL REFERENCES data_source(id),
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (asset_contract_id, data_source_id)
);

-- Logos belong to the token: logo_file = immutable versions, logo = current pointer + status.
CREATE TABLE logo_file (                                               -- immutable logo versions
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id        bigint       NOT NULL REFERENCES asset(id),
  variant         logo_variant NOT NULL,
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content         bytea,                                               -- file kept in DB for now
  storage_url     text,                                                -- later: object storage
  width_px        smallint,
  height_px       smallint,
  data_source_id  smallint REFERENCES data_source(id),
  source_url      text,
  source          text,                                                -- contract used to find the art; not a placeholder
  fetched_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, variant, sha256),
  UNIQUE (id, asset_id),
  CHECK (content IS NOT NULL OR storage_url IS NOT NULL)
);

CREATE TABLE logo (                                                    -- current logo per asset/variant (pointer + status)
  asset_id      bigint       NOT NULL REFERENCES asset(id),
  variant       logo_variant NOT NULL,
  status        logo_status  NOT NULL,                                 -- missing = we looked and found nothing
  logo_file_id  bigint,
  cdn_path      text,                                                  -- 'crypto/pepe.png' if already on the CDN
  on_cdn        boolean NOT NULL DEFAULT false,
  checked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (asset_id, variant),
  FOREIGN KEY (logo_file_id, asset_id) REFERENCES logo_file (id, asset_id),
  CHECK (status <> 'found' OR logo_file_id IS NOT NULL OR on_cdn)
);

-- ===== Per-exchange view of a token =====
CREATE TABLE exchange_ticker (                                        -- how an exchange writes a token (alias)
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange_id  smallint NOT NULL REFERENCES exchange(id),
  ticker       text     NOT NULL,                                     -- '1000PEPE', '1K_SHIB'
  asset_id     bigint   NOT NULL REFERENCES asset(id),
  multiplier   numeric  NOT NULL DEFAULT 1 CHECK (multiplier > 0),
  UNIQUE (exchange_id, ticker),
  UNIQUE (id, exchange_id)                -- target for listing's same-exchange check
);
CREATE INDEX exchange_ticker_asset_idx ON exchange_ticker (asset_id);

CREATE TABLE exchange_asset_name (                                    -- names differ per exchange
  exchange_id  smallint NOT NULL REFERENCES exchange(id),
  asset_id     bigint   NOT NULL REFERENCES asset(id),
  en_name      text,
  fa_name      text,
  fa_symbol    text,
  origin       value_origin NOT NULL,                                 -- exchange | generated | manual
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (exchange_id, asset_id)
);

-- ===== Listings =====
CREATE TABLE listing (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange_id         smallint NOT NULL REFERENCES exchange(id),
  market_id           integer NOT NULL,
  exchange_ticker_id  bigint  NOT NULL,                                  -- base token
  quote_ticker        text    NOT NULL,
  symbol              text    NOT NULL,                                  -- exchange pair id, 'PEPEUSDT'
  listed_on           date,
  listed_on_origin    date_origin,                                 -- exchange_api = Nobitex content listingDate
  first_seen_on       date    NOT NULL,
  last_seen_on        date    NOT NULL,
  status              listing_status NOT NULL DEFAULT 'active',
  delisted_on         date,
  delisted_origin     delist_origin,                                 -- how we got the date
  delist_announcement_id bigint,                                     -- pending while the pair is still listed; required when origin = announcement
  max_leverage        numeric CHECK (max_leverage > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (market_id, symbol),
  FOREIGN KEY (market_id, exchange_id) REFERENCES market (id, exchange_id),
  FOREIGN KEY (exchange_ticker_id, exchange_id) REFERENCES exchange_ticker (id, exchange_id),  -- ticker must belong to the same exchange
  CHECK (last_seen_on >= first_seen_on),
  CHECK ((listed_on IS NULL) = (listed_on_origin IS NULL)),
  CHECK ((status = 'delisted') = (delisted_on IS NOT NULL)),
  CHECK ((delisted_on IS NULL) = (delisted_origin IS NULL)),
  CHECK (delisted_origin IS DISTINCT FROM 'announcement' OR delist_announcement_id IS NOT NULL)
);
CREATE INDEX listing_ticker_idx ON listing (exchange_ticker_id);

CREATE TABLE listing_daily (                                          -- one row per listing per day
  listing_id    bigint  NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
  day           date    NOT NULL,
  price_usd     numeric,
  volume_quote  numeric CHECK (volume_quote >= 0),
  volume_usd    numeric CHECK (volume_usd >= 0),
  run_id        bigint,                                                -- FK added below (lineage)
  PRIMARY KEY (listing_id, day)
);

-- ===== Announcements =====
CREATE TABLE announcement (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange_id   smallint NOT NULL REFERENCES exchange(id),
  url           text NOT NULL UNIQUE,
  title         text NOT NULL,
  language      text NOT NULL CHECK (language IN ('en','fa')),
  category      ann_category NOT NULL,
  subcategory   text,
  source_category text,                                                -- the exchange's own catalog, annType, or section
  excerpt       text,
  published_at  timestamptz,
  fetched_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX announcement_exchange_pub_idx ON announcement (exchange_id, published_at DESC);

CREATE TABLE announcement_asset (
  announcement_id  bigint NOT NULL REFERENCES announcement(id) ON DELETE CASCADE,
  asset_id         bigint NOT NULL REFERENCES asset(id),
  market_type      market_type,
  matched_text     text NOT NULL,
  confidence       match_confidence NOT NULL,
  PRIMARY KEY (announcement_id, asset_id)
);
CREATE INDEX announcement_asset_asset_idx ON announcement_asset (asset_id);

CREATE TABLE telegram_post (
  announcement_id bigint PRIMARY KEY REFERENCES announcement(id) ON DELETE CASCADE,
  chat_id         text NOT NULL,
  message_id      bigint,
  posted_at       timestamptz,
  status          text NOT NULL CHECK (status IN ('pending', 'sent', 'error')),
  error           text
);

CREATE TABLE telegram_state (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  window_start   timestamptz,
  window_end     timestamptz,
  backfill_done  boolean NOT NULL DEFAULT false,
  last_note      text,
  last_run_at    timestamptz
);

-- ===== DEX markets =====
-- DEX is its own market: we don't track every DEX token, only on-demand checks for contracts we already have
-- (exists on DEX? liquidity, volume, slippage). Independent of batches and exports.
CREATE TABLE dex_check (                                               -- append-only; one row per contract per provider per check
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_contract_id  bigint   NOT NULL REFERENCES asset_contract(id),
  data_source_id     smallint NOT NULL REFERENCES data_source(id),     -- kyberswap | rango | dexscreener
  checked_at         timestamptz NOT NULL DEFAULT now(),
  has_market         boolean,
  route_found        boolean,
  price_impact_1k_pct numeric,
  pair_count         integer CHECK (pair_count >= 0),
  liquidity_usd      numeric CHECK (liquidity_usd >= 0),
  volume_24h_usd     numeric CHECK (volume_24h_usd >= 0),
  top_pair_url       text,
  top_dex            text,
  dex_names          text[],                                           -- Kyber route venues; not collapsed into top_dex
  pair_created_at    timestamptz,
  results_capped     boolean NOT NULL DEFAULT false,
  error              text,
  run_id             bigint,                                            -- the check run that produced it (FK below)
  quote_details      jsonb                                              -- contract/market-scoped Rango $1k buy/sell evidence
);
CREATE INDEX dex_check_latest_idx ON dex_check (asset_contract_id, data_source_id, checked_at DESC);


-- ===== Nobitex Alpha workflow =====
-- A batch is the working list of tokens to add. On export, each included item's x_* columns are filled
-- with the exact values sent (logo by file version), so later changes to live data don't rewrite history.

CREATE TYPE batch_status   AS ENUM ('draft','checking','ready','exported','listed','cancelled');
CREATE TYPE item_decision  AS ENUM ('pending','include','exclude');

CREATE TABLE alpha_batch (                                             -- working list of tokens to add (was selection)
  id          text PRIMARY KEY,                                        -- short id used in ?sel= URLs
  name        text NOT NULL DEFAULT '',
  status      batch_status NOT NULL DEFAULT 'draft',
  exported_at timestamptz,                                             -- set once; to resend, start a new batch
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alpha_batch_item (                                        -- a token, optionally on one network
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alpha_batch_id     text   NOT NULL REFERENCES alpha_batch(id) ON DELETE CASCADE,
  asset_id           bigint NOT NULL REFERENCES asset(id),
  asset_contract_id  bigint,                                           -- NULL = no network/contract known yet
  decision           item_decision NOT NULL DEFAULT 'pending',
  decision_note      text,
  added_at           timestamptz NOT NULL DEFAULT now(),
  -- frozen at export: exactly what was sent to Nobitex (live tables may change later)
  x_chain_id         text REFERENCES chain(id),
  x_contract_kind    contract_kind,
  x_address          text,
  x_decimals         smallint CHECK (x_decimals BETWEEN 0 AND 36),
  x_symbol           text,
  x_en_name          text,
  x_fa_name          text,
  x_fa_symbol        text,
  x_fa_origin        value_origin,
  x_logo_png_file_id bigint REFERENCES logo_file(id),
  x_logo_svg_file_id bigint REFERENCES logo_file(id),
  x_logo_cdn_path    text,
  frozen_at          timestamptz,
  CHECK (frozen_at IS NULL OR (decision = 'include' AND x_chain_id IS NOT NULL AND x_contract_kind IS NOT NULL
         AND x_decimals IS NOT NULL AND x_symbol IS NOT NULL AND x_fa_name IS NOT NULL AND x_fa_symbol IS NOT NULL)),
  CHECK (x_contract_kind IS NULL OR (x_contract_kind = 'native') = (x_address IS NULL)),
  UNIQUE NULLS NOT DISTINCT (alpha_batch_id, asset_id, asset_contract_id),
  FOREIGN KEY (asset_contract_id, asset_id) REFERENCES asset_contract (id, asset_id)
);

-- ===== Jobs & ops =====
CREATE TABLE run (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job          text NOT NULL CHECK (job IN ('listings','networks','announcements','logos','dex_checks')),
  status       run_status NOT NULL DEFAULT 'running',
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  error        text,                                                  -- set when the job failed after this row was committed
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);

CREATE TABLE run_source (
  run_id          bigint   NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  data_source_id  smallint NOT NULL REFERENCES data_source(id),
  status          run_status NOT NULL,
  row_count       integer CHECK (row_count >= 0),
  detail          text,
  PRIMARY KEY (run_id, data_source_id)
);

ALTER TABLE listing ADD CONSTRAINT listing_delist_ann_fk FOREIGN KEY (delist_announcement_id) REFERENCES announcement(id);
ALTER TABLE dex_check ADD CONSTRAINT dex_check_run_fk FOREIGN KEY (run_id) REFERENCES run(id);
ALTER TABLE listing_daily ADD CONSTRAINT listing_daily_run_fk FOREIGN KEY (run_id) REFERENCES run(id);

CREATE TABLE source_cursor (                                           -- resumable paging, one row per announcement feed
  data_source_id  smallint NOT NULL REFERENCES data_source(id),
  job             text NOT NULL,
  feed            text NOT NULL,                                       -- announcement source name; '' for a job with one feed
  cursor          text NOT NULL,
  backfill_done   boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (data_source_id, job, feed)
);

CREATE TABLE review_item (                                             -- rows that could not be mapped automatically
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind          text NOT NULL,                                         -- 'shared_contract','unknown_multiplier','unknown_chain',…
  subject_table text,                                                  -- table the row was meant for
  subject_id    bigint,                                                -- set if a row exists
  payload       jsonb NOT NULL,                                        -- the raw source data
  detail        text,
  status        review_status NOT NULL DEFAULT 'open',
  resolution    text,
  run_id        bigint REFERENCES run(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  CHECK ((status = 'open') = (resolved_at IS NULL))
);
CREATE INDEX review_item_open_idx ON review_item (kind) WHERE status = 'open';

CREATE TABLE app_setting (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Nobitex's content catalog (names, fa names, official listing dates). Not a listing.
CREATE TABLE nobitex_content (
  symbol        text PRIMARY KEY,
  canonical     text NOT NULL,
  name          text NOT NULL,
  alt_symbol    text,
  fa_name       text NOT NULL,
  listing_at    timestamptz,
  keywords      text,
  to_be_listed  boolean NOT NULL,
  categories    jsonb NOT NULL DEFAULT '[]',
  fetched_at    timestamptz NOT NULL
);
CREATE INDEX nobitex_content_canonical_idx ON nobitex_content (canonical);

-- Rango's published token list, cached so a checklist can answer "is this on Rango?" without refetching.
CREATE TABLE rango_token (
  blockchain  text NOT NULL,
  address     text NOT NULL,
  symbol      text NOT NULL DEFAULT '',
  fetched_at  timestamptz NOT NULL,
  PRIMARY KEY (blockchain, address)
);

-- ===== Convenience views =====
CREATE VIEW listing_current AS
SELECT l.id AS listing_id, e.code AS exchange, m.type AS market_type, m.local_name,
       a.id AS asset_id, a.symbol AS asset_symbol, t.ticker, t.multiplier, l.symbol, l.quote_ticker,
       l.listed_on, l.listed_on_origin, l.status, l.max_leverage,
       d.volume_usd AS volume_usd_latest, d.day AS volume_day
FROM listing l
JOIN market m ON m.id = l.market_id
JOIN exchange e ON e.id = m.exchange_id
JOIN exchange_ticker t ON t.id = l.exchange_ticker_id
JOIN asset a ON a.id = t.asset_id
LEFT JOIN LATERAL (SELECT day, volume_usd FROM listing_daily x WHERE x.listing_id = l.id ORDER BY day DESC LIMIT 1) d ON true;

CREATE VIEW dex_check_latest AS
SELECT DISTINCT ON (asset_contract_id, data_source_id) *
FROM dex_check ORDER BY asset_contract_id, data_source_id, checked_at DESC;
