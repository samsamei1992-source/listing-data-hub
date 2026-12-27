import type { Pool, PoolClient } from "pg";

import { getPool } from "../db";
import { createV3 } from "../../scripts/migrate-v3/create";
import { CHAINS, chainSourceRefs, exchangeRows, marketRows } from "../../scripts/migrate-v3/rules";

const ADDITIVE_SQL = `
CREATE TABLE IF NOT EXISTS v3.nobitex_content (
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
CREATE INDEX IF NOT EXISTS nobitex_content_canonical_idx ON v3.nobitex_content (canonical);

ALTER TABLE v3.run ADD COLUMN IF NOT EXISTS error text;

ALTER TABLE v3.announcement ADD COLUMN IF NOT EXISTS source_category text;

CREATE TABLE IF NOT EXISTS v3.telegram_post (
  announcement_id bigint PRIMARY KEY REFERENCES v3.announcement(id) ON DELETE CASCADE,
  chat_id         text NOT NULL,
  message_id      bigint,
  posted_at       timestamptz,
  status          text NOT NULL CHECK (status IN ('pending', 'sent', 'error')),
  error           text
);

CREATE TABLE IF NOT EXISTS v3.telegram_state (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  window_start   timestamptz,
  window_end     timestamptz,
  backfill_done  boolean NOT NULL DEFAULT false,
  last_note      text,
  last_run_at    timestamptz
);

CREATE TABLE IF NOT EXISTS v3.rango_token (
  blockchain  text NOT NULL,
  address     text NOT NULL,
  symbol      text NOT NULL DEFAULT '',
  fetched_at  timestamptz NOT NULL,
  PRIMARY KEY (blockchain, address)
);

ALTER TABLE v3.asset ADD COLUMN IF NOT EXISTS ucid integer CHECK (ucid IS NULL OR (ucid > 0 AND ucid <= 2147483647));
ALTER TABLE v3.dex_check ADD COLUMN IF NOT EXISTS quote_details jsonb;
`;

/** Create schema v3 when it is missing, seed reference rows, and add tables introduced after the first load. */
export async function ensureV3(): Promise<void> {
  const pool = getPool();
  await createV3(pool, false);
  const client = await pool.connect();
  try {
    await client.query(ADDITIVE_SQL);
    await client.query("ALTER TYPE v3.logo_status ADD VALUE IF NOT EXISTS 'skipped'");
    await client.query("BEGIN");
    try {
      // Serialize reference creation across requests so a new code is allocated once.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('listing-desk:v3:reference'))");
      await repairReferenceSequences(client);
      await seedReference(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    await adoptPublicCatalogs(client);
  } finally {
    client.release();
  }
}

/** Recover counters consumed by historical INSERT ... ON CONFLICT calls, preserving every row/ID. */
export async function repairReferenceSequences(client: PoolClient): Promise<void> {
  const exhausted = await client.query<{ table_name: string; sequence_name: string; max_value: string }>(`
    SELECT ref.table_name, pg_get_serial_sequence('v3.' || ref.table_name, 'id') AS sequence_name,
           seq.seqmax::text AS max_value
    FROM (VALUES ('exchange'), ('market'), ('data_source')) AS ref(table_name)
    JOIN pg_sequence seq ON seq.seqrelid = pg_get_serial_sequence('v3.' || ref.table_name, 'id')::regclass
    WHERE pg_sequence_last_value(seq.seqrelid) >= seq.seqmax
  `);
  for (const row of exhausted.rows) {
    if (!["exchange", "market", "data_source"].includes(row.table_name)) throw new Error("Unexpected reference table");
    // The table lock also excludes inserts from callers outside ensureV3.
    await client.query(`LOCK TABLE v3.${row.table_name} IN SHARE ROW EXCLUSIVE MODE`);
    await client.query(
      `SELECT setval($1::regclass, GREATEST(COALESCE(MAX(id), 0), 1), COUNT(*) > 0)
       FROM v3.${row.table_name} HAVING COALESCE(MAX(id), 0) < $2::bigint`,
      [row.sequence_name, row.max_value],
    );
  }
}

async function seedReference(client: PoolClient): Promise<void> {
  const exchanges = exchangeRows();
  await client.query(
    `INSERT INTO v3.exchange (code, name, tier)
     SELECT code, name, tier::v3.exchange_tier
     FROM unnest($1::text[], $2::text[], $3::text[]) AS row(code, name, tier)
     WHERE NOT EXISTS (SELECT 1 FROM v3.exchange existing WHERE existing.code = row.code)
     ON CONFLICT (code) DO NOTHING`,
    [exchanges.map((row) => row.code), exchanges.map((row) => row.name), exchanges.map((row) => row.tier)],
  );
  const markets = marketRows();
  await client.query(
    `INSERT INTO v3.market (exchange_id, type, local_name, url_pattern)
     SELECT e.id, row.type::v3.market_type, NULLIF(row.local_name, ''), NULLIF(row.url_pattern, '')
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS row(exchange, type, local_name, url_pattern)
     JOIN v3.exchange e ON e.name = row.exchange
     WHERE NOT EXISTS (SELECT 1 FROM v3.market existing WHERE existing.exchange_id = e.id AND existing.type = row.type::v3.market_type)
     ON CONFLICT (exchange_id, type) DO NOTHING`,
    [
      markets.map((row) => row.exchange),
      markets.map((row) => row.type),
      markets.map((row) => row.localName ?? ""),
      markets.map((row) => row.urlPattern ?? ""),
    ],
  );
  await client.query(
    `INSERT INTO v3.chain (id, name, is_evm, explorer_url)
     SELECT id, name, is_evm, explorer
     FROM unnest($1::text[], $2::text[], $3::boolean[], $4::text[]) AS row(id, name, is_evm, explorer)
     ON CONFLICT (id) DO NOTHING`,
    [CHAINS.map((row) => row.id), CHAINS.map((row) => row.name), CHAINS.map((row) => row.isEvm), CHAINS.map((row) => row.explorer)],
  );
  const sourceRows: Array<{ code: string; kind: string; exchange: string | null }> = [
    ...exchanges.map((row) => ({ code: row.code, kind: "exchange", exchange: row.code })),
    { code: "binance-alpha", kind: "exchange", exchange: "binance" },
    { code: "nobitex-content-api", kind: "exchange", exchange: "nobitex" },
    { code: "nobitex-alpha-options", kind: "exchange", exchange: "nobitex" },
    { code: "gate", kind: "aggregator", exchange: null },
    { code: "bitget", kind: "aggregator", exchange: null },
    { code: "coingecko", kind: "reference", exchange: null },
    { code: "kyberswap", kind: "dex_data", exchange: null },
    { code: "rango", kind: "dex_data", exchange: null },
    { code: "dexscreener", kind: "dex_data", exchange: null },
    { code: "geckoterminal", kind: "dex_data", exchange: null },
    { code: "honeypot", kind: "dex_data", exchange: null },
    { code: "trustwallet", kind: "logo", exchange: null },
    { code: "network-job", kind: "reference", exchange: null },
  ];
  await client.query(
    `INSERT INTO v3.data_source (code, kind, exchange_id)
     SELECT row.code, row.kind::v3.source_kind, e.id
     FROM unnest($1::text[], $2::text[], $3::text[]) AS row(code, kind, exchange)
     LEFT JOIN v3.exchange e ON e.code = NULLIF(row.exchange, '')
     WHERE NOT EXISTS (SELECT 1 FROM v3.data_source existing WHERE existing.code = row.code)
     ON CONFLICT (code) DO NOTHING`,
    [sourceRows.map((row) => row.code), sourceRows.map((row) => row.kind), sourceRows.map((row) => row.exchange ?? "")],
  );
  const refs = chainSourceRefs();
  if (refs.rows.length) {
    await client.query(
      `INSERT INTO v3.chain_source_ref (chain_id, data_source_id, external_id)
       SELECT chain_id, s.id, external_id
       FROM unnest($1::text[], $2::text[], $3::text[]) AS row(chain_id, source, external_id)
       JOIN v3.data_source s ON s.code = row.source
       ON CONFLICT (chain_id, data_source_id) DO NOTHING`,
      [refs.rows.map((row) => row.chainId), refs.rows.map((row) => row.source), refs.rows.map((row) => row.externalId)],
    );
  }
}

/** Copy catalogs that still live only in public, once, so the first v3 boot does not wait for the next fetch. */
async function adoptPublicCatalogs(client: PoolClient): Promise<void> {
  const nobitex = await client.query<{ n: string; legacy: string | null }>(`
    SELECT (SELECT COUNT(*)::text FROM v3.nobitex_content) AS n,
           to_regclass('public.nobitex_content')::text AS legacy
  `);
  if (nobitex.rows[0]?.legacy && Number(nobitex.rows[0]?.n ?? 0) === 0) {
    await client.query(`
      INSERT INTO v3.nobitex_content (
        symbol, canonical, name, alt_symbol, fa_name, listing_at, keywords, to_be_listed, categories, fetched_at
      )
      SELECT symbol, canonical, name, alt_symbol, fa_name, listing_at, keywords, to_be_listed, categories, fetched_at
      FROM public.nobitex_content
      ON CONFLICT (symbol) DO NOTHING
    `);
  }
  const rango = await client.query<{ n: string; legacy: string | null }>(`
    SELECT (SELECT COUNT(*)::text FROM v3.rango_token) AS n,
           to_regclass('public.rango_tokens')::text AS legacy
  `);
  if (rango.rows[0]?.legacy && Number(rango.rows[0]?.n ?? 0) === 0) {
    await client.query(`
      INSERT INTO v3.rango_token (blockchain, address, symbol, fetched_at)
      SELECT blockchain, address, symbol, fetched_at
      FROM public.rango_tokens
      ON CONFLICT (blockchain, address) DO NOTHING
    `);
  }
}

export async function listingCount(pool: Pool = getPool()): Promise<number> {
  const result = await pool.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM v3.listing");
  return Number(result.rows[0]?.n ?? 0);
}
