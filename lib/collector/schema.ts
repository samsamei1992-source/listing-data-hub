/** Postgres schema applied by the Vercel build and the cron route.

Bundled as a string so the Vercel function does not need a file on disk.
*/

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS runs (
    id BIGSERIAL PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ,
    kind TEXT NOT NULL,
    ok_sources INT NOT NULL DEFAULT 0,
    failed_sources INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS source_results (
    run_id BIGINT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    row_count INT,
    detail TEXT,
    PRIMARY KEY (run_id, source)
);

CREATE TABLE IF NOT EXISTS instruments (
    exchange TEXT NOT NULL,
    market TEXT NOT NULL,
    symbol TEXT NOT NULL,
    base TEXT NOT NULL,
    canonical TEXT NOT NULL,
    quote TEXT NOT NULL,
    exchange_listing_date DATE,
    first_seen DATE NOT NULL,
    last_seen DATE NOT NULL,
    volume_quote DOUBLE PRECISION,
    volume_usd DOUBLE PRECISION,
    max_leverage DOUBLE PRECISION,
    fetched_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (exchange, market, symbol)
);

CREATE TABLE IF NOT EXISTS presence (
    exchange TEXT NOT NULL,
    market TEXT NOT NULL,
    base TEXT NOT NULL,
    canonical TEXT NOT NULL,
    first_seen DATE NOT NULL,
    last_seen DATE NOT NULL,
    exchange_listing_date DATE,
    PRIMARY KEY (exchange, market, base)
);

CREATE TABLE IF NOT EXISTS snapshots (
    snapshot_date DATE NOT NULL,
    exchange TEXT NOT NULL,
    market TEXT NOT NULL,
    symbol TEXT NOT NULL,
    base TEXT NOT NULL,
    canonical TEXT NOT NULL,
    quote TEXT NOT NULL,
    listing_date DATE,
    volume_quote DOUBLE PRECISION,
    volume_usd DOUBLE PRECISION,
    fetched_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (snapshot_date, exchange, market, symbol)
);

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS token_contracts (
    canonical TEXT NOT NULL,
    chain TEXT NOT NULL,
    contract_address TEXT NOT NULL,
    source TEXT NOT NULL,
    ambiguous BOOLEAN NOT NULL DEFAULT FALSE,
    decimals INT,
    decimals_note TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (canonical, chain, contract_address, source)
);

CREATE INDEX IF NOT EXISTS instruments_canon_idx ON instruments (canonical);
CREATE INDEX IF NOT EXISTS instruments_seen_idx ON instruments (exchange, market, last_seen);
CREATE INDEX IF NOT EXISTS presence_canon_idx ON presence (canonical);
CREATE INDEX IF NOT EXISTS snapshots_canon_idx ON snapshots (snapshot_date, canonical);
CREATE INDEX IF NOT EXISTS token_contracts_chain_idx ON token_contracts (chain);

ALTER TABLE token_contracts ADD COLUMN IF NOT EXISTS decimals INT;
ALTER TABLE token_contracts ADD COLUMN IF NOT EXISTS decimals_note TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS contract_decimals (
  chain TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  decimals INT,
  note TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ,
  tried_at TIMESTAMPTZ,
  PRIMARY KEY (chain, contract_address)
);

ALTER TABLE instruments ADD COLUMN IF NOT EXISTS max_leverage DOUBLE PRECISION;

CREATE TABLE IF NOT EXISTS announcements (
  id BIGSERIAL PRIMARY KEY,
  exchange TEXT NOT NULL,
  source_url TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  category TEXT NOT NULL,
  subcategory TEXT,
  language TEXT,
  raw_excerpt TEXT,
  fetched_at TIMESTAMPTZ NOT NULL,
  UNIQUE (exchange, source_url)
);

CREATE TABLE IF NOT EXISTS announcement_tokens (
  announcement_id BIGINT NOT NULL REFERENCES announcements (id) ON DELETE CASCADE,
  canonical TEXT NOT NULL,
  symbol_as_written TEXT NOT NULL,
  market TEXT,
  match_confidence TEXT NOT NULL,
  PRIMARY KEY (announcement_id, canonical)
);

CREATE TABLE IF NOT EXISTS announcement_cursors (
  source TEXT PRIMARY KEY,
  next_page INT NOT NULL DEFAULT 1,
  backfill_done BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS announcements_published_idx ON announcements (published_at DESC);
CREATE INDEX IF NOT EXISTS announcements_exchange_idx ON announcements (exchange, published_at DESC);
CREATE INDEX IF NOT EXISTS announcement_tokens_canonical_idx ON announcement_tokens (canonical);

CREATE TABLE IF NOT EXISTS selections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS selection_tokens (
  selection_id TEXT NOT NULL REFERENCES selections (id) ON DELETE CASCADE,
  canonical TEXT NOT NULL,
  PRIMARY KEY (selection_id, canonical)
);

CREATE TABLE IF NOT EXISTS logo_assets (
  canonical TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  status TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  png BYTEA,
  svg TEXT,
  source_url TEXT NOT NULL DEFAULT '',
  contract_address TEXT NOT NULL DEFAULT '',
  chain TEXT NOT NULL DEFAULT '',
  fetched_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS nobitex_content (
  symbol TEXT PRIMARY KEY,
  canonical TEXT NOT NULL,
  name TEXT NOT NULL,
  alt_symbol TEXT,
  fa_name TEXT NOT NULL,
  listing_at TIMESTAMPTZ,
  keywords TEXT,
  to_be_listed BOOLEAN NOT NULL,
  categories JSONB NOT NULL DEFAULT '[]',
  fetched_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS nobitex_content_canonical_idx ON nobitex_content (canonical);

CREATE TABLE IF NOT EXISTS fa_catalog (
  exchange TEXT NOT NULL,
  symbol TEXT NOT NULL,
  fa_name TEXT NOT NULL DEFAULT '',
  fa_symbol TEXT NOT NULL DEFAULT '',
  en_name TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (exchange, symbol)
);

CREATE TABLE IF NOT EXISTS rango_tokens (
  blockchain TEXT NOT NULL,
  address TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT '',
  fetched_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (blockchain, address)
);

CREATE TABLE IF NOT EXISTS alpha_checks (
  canonical TEXT NOT NULL,
  chain TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  onchain_name TEXT NOT NULL DEFAULT '',
  onchain_symbol TEXT NOT NULL DEFAULT '',
  name_note TEXT NOT NULL DEFAULT '',
  rango_supported TEXT NOT NULL DEFAULT '',
  rango_route TEXT NOT NULL DEFAULT '',
  rango_error TEXT NOT NULL DEFAULT '',
  kyber_route TEXT NOT NULL DEFAULT '',
  kyber_impact TEXT NOT NULL DEFAULT '',
  kyber_dexes TEXT NOT NULL DEFAULT '',
  kyber_error TEXT NOT NULL DEFAULT '',
  dex_pairs TEXT NOT NULL DEFAULT '',
  dex_top_url TEXT NOT NULL DEFAULT '',
  dex_top_dex TEXT NOT NULL DEFAULT '',
  dex_liquidity TEXT NOT NULL DEFAULT '',
  dex_volume TEXT NOT NULL DEFAULT '',
  dex_created TEXT NOT NULL DEFAULT '',
  dex_error TEXT NOT NULL DEFAULT '',
  dex_capped BOOLEAN NOT NULL DEFAULT FALSE,
  checked_at TIMESTAMPTZ,
  PRIMARY KEY (canonical, chain, contract_address)
);
`;
