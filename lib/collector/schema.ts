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
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (canonical, chain, contract_address, source)
);

CREATE INDEX IF NOT EXISTS instruments_canon_idx ON instruments (canonical);
CREATE INDEX IF NOT EXISTS instruments_seen_idx ON instruments (exchange, market, last_seen);
CREATE INDEX IF NOT EXISTS presence_canon_idx ON presence (canonical);
CREATE INDEX IF NOT EXISTS snapshots_canon_idx ON snapshots (snapshot_date, canonical);
CREATE INDEX IF NOT EXISTS token_contracts_chain_idx ON token_contracts (chain);

ALTER TABLE instruments ADD COLUMN IF NOT EXISTS max_leverage DOUBLE PRECISION;
`;
