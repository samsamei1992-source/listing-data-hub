import { execFileSync } from "node:child_process";
import type { Pool, PoolClient } from "pg";
import { COLUMNS, EXCHANGES } from "../../lib/columns";
import { countTickerNameFallbacks } from "./backfill";
import { CHAINS } from "./rules";

const PUBLIC_TABLES = [
  "runs",
  "source_results",
  "instruments",
  "presence",
  "snapshots",
  "meta",
  "token_contracts",
  "contract_decimals",
  "announcements",
  "announcement_tokens",
  "announcement_cursors",
  "selections",
  "selection_tokens",
  "logo_assets",
  "fa_catalog",
  "rango_tokens",
  "alpha_checks",
] as const;

const V3_TABLES = [
  "exchange",
  "market",
  "chain",
  "data_source",
  "chain_source_ref",
  "asset",
  "asset_contract",
  "asset_contract_source",
  "logo_file",
  "logo",
  "exchange_ticker",
  "exchange_asset_name",
  "listing",
  "listing_daily",
  "announcement",
  "announcement_asset",
  "dex_check",
  "alpha_batch",
  "alpha_batch_item",
  "run",
  "run_source",
  "source_cursor",
  "review_item",
  "app_setting",
] as const;

export type VerifyCheck = { name: string; ok: boolean; detail: string };

export type VerifyReport = {
  ok: boolean;
  checks: VerifyCheck[];
  publicCounts: Record<string, string>;
  v3Counts: Record<string, string>;
  preflight: {
    runsKind: Array<{ kind: string; n: string }>;
    announcementCategory: Array<{ category: string; n: string }>;
    logoStatus: Array<{ status: string; n: string }>;
    emptyContractAddress: string;
    stalePairs: string;
  };
  reviewKinds: Array<{ kind: string; n: string }>;
  examples: Record<string, unknown[]>;
  tickerNameFallbacks: number;
};

async function counts(client: PoolClient, schema: "public" | "v3", tables: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of tables) {
    const result = await client.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${schema}.${table}`);
    out[table] = result.rows[0]?.n ?? "0";
  }
  return out;
}

async function check(client: PoolClient, name: string, sql: string, params: unknown[] = []): Promise<VerifyCheck> {
  const result = await client.query<{ ok: boolean; detail: string }>(sql, params);
  const row = result.rows[0];
  return { name, ok: row?.ok === true, detail: row?.detail ?? "no row" };
}

function appReaders(): VerifyCheck {
  try {
    const out = execFileSync(
      "rg",
      ["-n", "--glob", "!**/*.md", "\\bFROM (listing|asset|announcement|dex_check|review_item)\\b|\\bv3\\.(listing|asset|announcement|dex_check|review_item)\\b", "lib", "app"],
      { encoding: "utf8" },
    );
    const detail = out.trim();
    return { name: "app code does not read v3", ok: detail === "", detail: detail || "no matches" };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; message?: string };
    if (failed.status === 1) return { name: "app code does not read v3", ok: true, detail: "no matches" };
    return { name: "app code does not read v3", ok: false, detail: failed.stdout?.trim() || failed.message || "rg failed" };
  }
}

export async function verifyV3(pool: Pool): Promise<VerifyReport> {
  const client = await pool.connect();
  try {
    const publicCounts = await counts(client, "public", PUBLIC_TABLES);
    const v3Counts = await counts(client, "v3", V3_TABLES);
    const displays = CHAINS.flatMap((chain) => chain.displays);
    const chainIds = CHAINS.flatMap((chain) => chain.displays.map(() => chain.id));

    const checks: VerifyCheck[] = [];
    const add = async (name: string, sql: string, params?: unknown[]) => {
      checks.push(await check(client, name, sql, params));
    };

    await add(
      "24 v3 tables and 2 views, no alpha_export",
      `SELECT
         (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'v3' AND table_type = 'BASE TABLE') = 24
         AND (SELECT COUNT(*) FROM information_schema.views WHERE table_schema = 'v3' AND table_name IN ('listing_current', 'dex_check_latest')) = 2
         AND NOT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_name IN ('alpha_export', 'alpha_export_item')
             AND table_schema IN ('public', 'v3')
         ) AS ok,
         'tables=' || (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'v3' AND table_type = 'BASE TABLE')::text
           || ' views=' || (SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.views WHERE table_schema = 'v3') AS detail`,
    );
    await add(
      "public still has the 17 tables",
      `SELECT COUNT(*) = 17 AS ok, COUNT(*)::text AS detail
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         AND table_name = ANY($1::text[])`,
      [PUBLIC_TABLES],
    );
    await add(
      "exchange count equals EXCHANGES",
      `SELECT COUNT(*) = $1 AS ok, COUNT(*)::text AS detail FROM v3.exchange`,
      [EXCHANGES.length],
    );
    await add(
      "market count equals COLUMNS",
      `SELECT COUNT(*) = $1 AS ok, COUNT(*)::text AS detail FROM v3.market`,
      [COLUMNS.length],
    );
    await add(
      "exchange codes match the pattern",
      `SELECT COUNT(*) = 0 AS ok, COALESCE(string_agg(code, ','), '') AS detail
       FROM v3.exchange WHERE code !~ '^[a-z0-9_]+$'`,
    );
    await add(
      "instrument exchange/market misses are unknown_exchange or unknown_market",
      `WITH miss AS (
         SELECT i.exchange, i.market
         FROM public.instruments i
         LEFT JOIN v3.exchange e ON e.name = i.exchange
         LEFT JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
         WHERE e.id IS NULL OR m.id IS NULL
       )
       SELECT (SELECT COUNT(*) FROM miss) = (
         SELECT COUNT(*) FROM v3.review_item WHERE kind IN ('unknown_exchange', 'unknown_market') AND subject_table = 'listing'
       ) AS ok,
       (SELECT COUNT(*) FROM miss)::text || ' misses, ' || (
         SELECT COUNT(*) FROM v3.review_item WHERE kind IN ('unknown_exchange', 'unknown_market') AND subject_table = 'listing'
       )::text || ' reviews' AS detail`,
    );
    await add(
      "run count equals collect/networks/announcements",
      `SELECT (SELECT COUNT(*) FROM v3.run) = (SELECT COUNT(*) FROM public.runs WHERE kind IN ('collect', 'networks', 'announcements')) AS ok,
              (SELECT COUNT(*) FROM v3.run)::text || ' v3 / ' || (SELECT COUNT(*) FROM public.runs WHERE kind IN ('collect', 'networks', 'announcements'))::text || ' public' AS detail`,
    );
    await add(
      "run_seed equals seed runs",
      `SELECT (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'run_seed') = (SELECT COUNT(*) FROM public.runs WHERE kind = 'seed') AS ok,
              (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'run_seed')::text AS detail`,
    );
    await add(
      "app_setting equals meta",
      `SELECT (SELECT COUNT(*) FROM v3.app_setting) = (SELECT COUNT(*) FROM public.meta) AS ok,
              (SELECT COUNT(*) FROM v3.app_setting)::text AS detail`,
    );
    await add(
      "FX settings are JSON numbers",
      `SELECT COUNT(*) = 2 AND BOOL_AND(jsonb_typeof(value) = 'number') AS ok,
              COALESCE(string_agg(key || '=' || jsonb_typeof(value), ', '), 'none') AS detail
       FROM v3.app_setting WHERE key IN ('rial_per_usdt', 'toman_per_usdt')`,
    );
    await add(
      "source_cursor is empty",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.source_cursor`,
    );
    await add(
      "cursor_grain equals announcement_cursors",
      `SELECT (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'cursor_grain') = (SELECT COUNT(*) FROM public.announcement_cursors) AS ok,
              (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'cursor_grain')::text AS detail`,
    );
    await add(
      "asset count equals distinct canonicals",
      `WITH symbols AS (
         SELECT canonical FROM public.instruments
         UNION SELECT canonical FROM public.presence
         UNION SELECT canonical FROM public.token_contracts
         UNION SELECT canonical FROM public.announcement_tokens
         UNION SELECT canonical FROM public.selection_tokens
         UNION SELECT canonical FROM public.logo_assets
         UNION SELECT canonical FROM public.alpha_checks
       )
       SELECT (SELECT COUNT(*) FROM v3.asset) = (SELECT COUNT(*) FROM symbols WHERE canonical IS NOT NULL AND btrim(canonical) <> '') AS ok,
              (SELECT COUNT(*) FROM v3.asset)::text || ' assets / ' || (SELECT COUNT(*) FROM symbols WHERE canonical IS NOT NULL AND btrim(canonical) <> '')::text || ' canonicals' AS detail`,
    );
    await add(
      "v3.chain has one row per seeded chain",
      `SELECT COUNT(*) = $1 AS ok, COUNT(*)::text AS detail FROM v3.chain`,
      [CHAINS.length],
    );
    await add(
      "missing_name is not queued",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.review_item WHERE kind = 'missing_name'`,
    );
    await add(
      "snapshot_run_unmatched is not queued",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.review_item WHERE kind = 'snapshot_run_unmatched'`,
    );
    await add(
      "unknown_chain is only an unidentifiable chain id",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.review_item
       WHERE kind = 'unknown_chain'
         AND COALESCE(payload->>'chain', '') !~ '^chain:(ct_)?[0-9]+$'`,
    );
    await add(
      "listing_daily.run_id points at a listings run when set",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text || ' daily rows, ' || COUNT(*) FILTER (WHERE run_id IS NOT NULL)::text || ' with a run' AS detail
       FROM v3.listing_daily d
       WHERE d.run_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM v3.run r WHERE r.id = d.run_id AND r.job = 'listings')`,
    );
    await add(
      "asset name and symbol are present",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.asset WHERE name IS NULL OR symbol IS NULL`,
    );
    await add(
      "ticker multiplier is positive",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.exchange_ticker WHERE multiplier IS NULL OR multiplier <= 0`,
    );
    await add(
      "listing plus held-out instruments equals instruments",
      `SELECT
         (SELECT COUNT(*) FROM v3.listing)
         + (SELECT COUNT(*) FROM v3.review_item WHERE kind IN ('unknown_multiplier', 'unknown_exchange', 'unknown_market', 'empty_quote') AND subject_table = 'listing')
         = (SELECT COUNT(*) FROM public.instruments) AS ok,
         (SELECT COUNT(*) FROM v3.listing)::text || ' listings + ' ||
         (SELECT COUNT(*) FROM v3.review_item WHERE kind IN ('unknown_multiplier', 'unknown_exchange', 'unknown_market', 'empty_quote') AND subject_table = 'listing')::text ||
         ' held out = ' || (SELECT COUNT(*) FROM public.instruments)::text || ' instruments' AS detail`,
    );
    await add(
      "native contracts have a null address, and only those do",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.asset_contract WHERE (kind = 'native') IS DISTINCT FROM (address IS NULL)`,
    );
    await add(
      "one native per chain",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM (
         SELECT chain_id FROM v3.asset_contract WHERE kind = 'native' GROUP BY chain_id HAVING COUNT(*) > 1
       ) extra`,
    );
    await add(
      "token provenance equals inserted known token_contracts rows",
      `WITH display AS (
         SELECT * FROM unnest($1::text[], $2::text[]) AS row(display, chain_id)
       ),
       inserted_rows AS (
         SELECT DISTINCT d.chain_id, t.contract_address, t.source
         FROM public.token_contracts t
         JOIN display d ON d.display = t.chain
         JOIN v3.asset_contract c ON c.chain_id = d.chain_id AND c.address IS NOT DISTINCT FROM NULLIF(t.contract_address, '')
         JOIN v3.asset a ON a.id = c.asset_id AND a.symbol = t.canonical
         WHERE t.source IN ('binance-alpha', 'gate', 'bitget', 'coingecko')
           AND btrim(t.contract_address) <> ''
           AND c.kind = 'token'
       )
       SELECT (SELECT COUNT(*) FROM v3.asset_contract_source s JOIN v3.asset_contract c ON c.id = s.asset_contract_id WHERE c.kind = 'token')
              = (SELECT COUNT(*) FROM inserted_rows) AS ok,
              (SELECT COUNT(*) FROM v3.asset_contract_source s JOIN v3.asset_contract c ON c.id = s.asset_contract_id WHERE c.kind = 'token')::text
              || ' sources / ' || (SELECT COUNT(*) FROM inserted_rows)::text || ' token rows' AS detail`,
      [displays, chainIds],
    );
    await add(
      "a final decimals reading is copied, and a null final reading is not replaced",
      `WITH display AS (
         SELECT * FROM unnest($1::text[], $2::text[]) AS row(display, chain_id)
       ),
       agreed AS (
         SELECT d.chain_id, NULLIF(cd.contract_address, '') AS address
         FROM public.contract_decimals cd
         JOIN display d ON d.display = cd.chain
         GROUP BY d.chain_id, NULLIF(cd.contract_address, '')
         HAVING
           COUNT(DISTINCT cd.decimals) FILTER (WHERE cd.decimals IS NOT NULL)
             + CASE WHEN BOOL_OR(cd.decimals IS NULL) THEN 1 ELSE 0 END <= 1
           AND COUNT(DISTINCT cd.checked_at) FILTER (WHERE cd.checked_at IS NOT NULL)
             + CASE WHEN BOOL_OR(cd.checked_at IS NULL) THEN 1 ELSE 0 END <= 1
       ),
       joined AS (
         SELECT c.decimals AS stored, c.verified_at, cd.decimals AS reading, cd.checked_at
         FROM public.contract_decimals cd
         JOIN display d ON d.display = cd.chain
         JOIN agreed g ON g.chain_id = d.chain_id AND g.address IS NOT DISTINCT FROM NULLIF(cd.contract_address, '')
         JOIN v3.asset_contract c ON c.chain_id = d.chain_id AND c.address IS NOT DISTINCT FROM NULLIF(cd.contract_address, '')
         WHERE cd.checked_at IS NOT NULL
       )
       SELECT COUNT(*) FILTER (
                WHERE reading BETWEEN 0 AND 36 AND (stored IS DISTINCT FROM reading OR verified_at IS DISTINCT FROM checked_at)
              ) = 0
              AND COUNT(*) FILTER (
                WHERE reading IS NULL AND (stored IS NOT NULL OR verified_at IS NOT NULL)
              ) = 0
              AND COUNT(*) FILTER (
                WHERE reading IS NOT NULL AND (reading < 0 OR reading > 36) AND (stored IS NOT NULL OR verified_at IS NOT NULL)
              ) = 0 AS ok,
              COUNT(*)::text || ' final readings' AS detail
       FROM joined`,
      [displays, chainIds],
    );
    await add(
      "verified_at is set only with copied decimals",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.asset_contract
       WHERE verified_at IS NOT NULL AND (decimals IS NULL OR decimals < 0 OR decimals > 36)`,
    );
    await add(
      "dex_check.run_id is null and no dex_checks run exists",
      `SELECT (SELECT COUNT(*) FROM v3.dex_check WHERE run_id IS NOT NULL) = 0
              AND (SELECT COUNT(*) FROM v3.run WHERE job = 'dex_checks') = 0 AS ok,
              (SELECT COUNT(*) FROM v3.dex_check)::text || ' dex rows' AS detail`,
    );
    await add(
      "no dex_check on a native that has an address",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.dex_check d
       JOIN v3.asset_contract c ON c.id = d.asset_contract_id
       WHERE c.kind = 'native' AND c.address IS NOT NULL`,
    );
    await add(
      "dex providers are only rango, kyberswap, dexscreener",
      `SELECT COUNT(*) FILTER (WHERE s.code NOT IN ('rango', 'kyberswap', 'dexscreener')) = 0
              AND COUNT(DISTINCT s.code) <= 3 AS ok,
              COALESCE(string_agg(DISTINCT s.code || '=' || cnt.n::text, ', '), 'none') AS detail
       FROM v3.dex_check d
       JOIN v3.data_source s ON s.id = d.data_source_id
       JOIN (SELECT data_source_id, COUNT(*) AS n FROM v3.dex_check GROUP BY 1) cnt ON cnt.data_source_id = s.id`,
    );
    await add(
      "absent review kinds",
      `SELECT COUNT(*) = 0 AS ok, COALESCE(string_agg(DISTINCT kind, ','), '') AS detail
       FROM v3.review_item
       WHERE kind IN ('kyber_dex_list', 'rango_cache', 'run_source_collision', 'ticker_collision')`,
    );
    await add(
      "kyber dex_names are set and top_dex is null",
      `WITH display AS (
         SELECT * FROM unnest($1::text[], $2::text[]) AS row(display, chain_id)
       )
       SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM public.alpha_checks a
       JOIN display d ON d.display = a.chain
       JOIN v3.asset_contract c ON c.chain_id = d.chain_id AND c.address = NULLIF(a.contract_address, '')
       JOIN v3.dex_check x ON x.asset_contract_id = c.id
       JOIN v3.data_source s ON s.id = x.data_source_id AND s.code = 'kyberswap'
       WHERE btrim(a.kyber_dexes) <> ''
         AND (x.dex_names IS NULL OR cardinality(x.dex_names) = 0 OR x.top_dex IS NOT NULL)`,
      [displays, chainIds],
    );
    await add(
      "png logo_file count equals logo_assets png bytes",
      `SELECT (SELECT COUNT(*) FROM v3.logo_file WHERE variant = 'png') = (SELECT COUNT(*) FROM public.logo_assets WHERE png IS NOT NULL) AS ok,
              (SELECT COUNT(*) FROM v3.logo_file WHERE variant = 'png')::text || ' files / ' || (SELECT COUNT(*) FROM public.logo_assets WHERE png IS NOT NULL)::text || ' assets' AS detail`,
    );
    await add(
      "svg logo_file count equals non-empty svg text",
      `SELECT (SELECT COUNT(*) FROM v3.logo_file WHERE variant = 'svg')
              = (SELECT COUNT(*) FROM public.logo_assets WHERE svg IS NOT NULL AND svg <> '') AS ok,
              (SELECT COUNT(*) FROM v3.logo_file WHERE variant = 'svg')::text AS detail`,
    );
    await add(
      "found logos have a file or a CDN path",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.logo WHERE status = 'found' AND logo_file_id IS NULL AND NOT on_cdn`,
    );
    await add(
      "logo_file has bytes or a storage url",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.logo_file WHERE content IS NULL AND storage_url IS NULL`,
    );
    await add(
      "missing logo_assets have a missing pointer",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM public.logo_assets src
       WHERE src.status = 'missing'
         AND NOT EXISTS (
           SELECT 1 FROM v3.logo g
           JOIN v3.asset a ON a.id = g.asset_id
           WHERE a.symbol = src.canonical AND g.status = 'missing'
         )`,
    );
    await add(
      "fresh inserted pairs are active and stale inserted pairs are disappeared",
      `WITH fresh AS (
         SELECT exchange, market, MAX(last_seen) AS last_seen
         FROM public.instruments GROUP BY exchange, market
       ),
       paired AS (
         SELECT (i.last_seen = f.last_seen) AS is_fresh
         FROM public.instruments i
         JOIN fresh f USING (exchange, market)
         JOIN v3.exchange e ON e.name = i.exchange
         JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
         JOIN v3.listing l ON l.market_id = m.id AND l.symbol = i.symbol
       )
       SELECT
         (SELECT COUNT(*) FROM paired WHERE is_fresh) = (SELECT COUNT(*) FROM v3.listing WHERE status = 'active')
         AND (SELECT COUNT(*) FROM paired WHERE NOT is_fresh) = (SELECT COUNT(*) FROM v3.listing WHERE status = 'delisted' AND delisted_origin = 'disappeared')
         AS ok,
         (SELECT COUNT(*) FROM paired WHERE is_fresh)::text || ' fresh / ' || (SELECT COUNT(*) FROM paired WHERE NOT is_fresh)::text || ' stale' AS detail`,
    );
    await add(
      "delisted listings have a date and an origin",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.listing
       WHERE (status = 'delisted') IS DISTINCT FROM (delisted_on IS NOT NULL)
          OR (delisted_on IS NULL) IS DISTINCT FROM (delisted_origin IS NULL)`,
    );
    await add(
      "announcement category rename",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.announcement a
       JOIN public.announcements o ON o.id = a.id
       WHERE o.category = 'market_change' AND a.category::text <> 'market_condition'`,
    );
    await add(
      "skipped announcements are review rows",
      `SELECT (SELECT COUNT(*) FROM public.announcements o WHERE NOT EXISTS (SELECT 1 FROM v3.announcement a WHERE a.id = o.id))
              = (SELECT COUNT(*) FROM v3.review_item WHERE kind IN ('duplicate_announcement_url', 'unknown_exchange', 'announcement_category', 'announcement_language') AND subject_table = 'announcement') AS ok,
              (SELECT COUNT(*) FROM public.announcements)::text || ' public announcements' AS detail`,
    );
    await add(
      "copied announcements keep url and title",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.announcement a
       JOIN public.announcements o ON o.id = a.id
       WHERE a.url IS DISTINCT FROM o.source_url OR a.title IS DISTINCT FROM o.title`,
    );
    await add(
      "source_cursor and cursor_grain stay aligned with empty cursors",
      `SELECT (SELECT COUNT(*) FROM v3.source_cursor) = 0
              AND (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'cursor_grain') = (SELECT COUNT(*) FROM public.announcement_cursors) AS ok,
              (SELECT COUNT(*) FROM public.announcement_cursors)::text AS detail`,
    );
    await add(
      "announcement delist origin points at a delisting on the same date",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.listing l
       LEFT JOIN v3.announcement a ON a.id = l.delist_announcement_id
       WHERE l.delisted_origin = 'announcement'
         AND (a.id IS NULL OR a.category::text <> 'delisting' OR a.published_at::date IS DISTINCT FROM l.delisted_on)`,
    );
    await add(
      "disappeared listings have no delist announcement",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.listing WHERE delisted_origin = 'disappeared' AND delist_announcement_id IS NOT NULL`,
    );
    await add(
      "listing_daily volume matches the snapshot cast",
      `WITH compared AS (
         SELECT d.volume_usd IS DISTINCT FROM s.volume_usd::numeric AS differs
         FROM v3.listing_daily d
         JOIN v3.listing l ON l.id = d.listing_id
         JOIN v3.market m ON m.id = l.market_id
         JOIN v3.exchange e ON e.id = l.exchange_id
         JOIN public.snapshots s
           ON s.exchange = e.name AND s.market = m.type::text AND s.symbol = l.symbol AND s.snapshot_date = d.day
         WHERE s.volume_usd IS NULL OR s.volume_usd >= 0
       )
       SELECT COUNT(*) FILTER (WHERE differs) = 0 AND COUNT(*) > 0 AS ok,
              COUNT(*)::text || ' compared, ' || COUNT(*) FILTER (WHERE differs)::text || ' differ' AS detail
       FROM compared`,
    );
    await add(
      "generated names are Nobitex only",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.exchange_asset_name n
       JOIN v3.exchange e ON e.id = n.exchange_id
       WHERE n.origin::text = 'generated' AND e.code <> 'nobitex'`,
    );
    await add(
      "no manual names",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail FROM v3.exchange_asset_name WHERE origin::text = 'manual'`,
    );
    await add(
      "generated names have Persian text",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.exchange_asset_name
       WHERE origin::text = 'generated' AND fa_name IS NULL AND fa_symbol IS NULL`,
    );
    await add(
      "no all-null name rows",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.exchange_asset_name
       WHERE en_name IS NULL AND fa_name IS NULL AND fa_symbol IS NULL`,
    );
    await add(
      "alpha_batch_item equals selection_tokens",
      `SELECT (SELECT COUNT(*) FROM v3.alpha_batch_item) = (SELECT COUNT(*) FROM public.selection_tokens) AS ok,
              (SELECT COUNT(*) FROM v3.alpha_batch_item)::text AS detail`,
    );
    await add(
      "batch items have no contract and are pending",
      `SELECT (SELECT COUNT(*) FROM v3.alpha_batch_item WHERE asset_contract_id IS NOT NULL) = 0
              AND (SELECT COUNT(*) FROM v3.alpha_batch_item WHERE decision::text <> 'pending') = 0 AS ok,
              (SELECT COUNT(*) FROM v3.alpha_batch_item)::text AS detail`,
    );
    await add(
      "every selection was copied and is still a draft",
      `SELECT (SELECT COUNT(*) FROM public.selections s WHERE NOT EXISTS (SELECT 1 FROM v3.alpha_batch n WHERE n.id = s.id)) = 0
              AND (SELECT COUNT(*) FROM v3.alpha_batch WHERE status::text <> 'draft') = 0
              AND (SELECT COUNT(*) FROM v3.alpha_batch WHERE exported_at IS NOT NULL) = 0 AS ok,
              (SELECT COUNT(*) FROM v3.alpha_batch)::text AS detail`,
    );
    await add(
      "no frozen export columns",
      `SELECT COUNT(*) = 0 AS ok, COUNT(*)::text AS detail
       FROM v3.alpha_batch_item
       WHERE frozen_at IS NOT NULL OR x_chain_id IS NOT NULL OR x_symbol IS NOT NULL
          OR x_fa_name IS NOT NULL OR x_logo_png_file_id IS NOT NULL`,
    );
    checks.push(appReaders());
    const tickerNameFallbacks = await countTickerNameFallbacks(client);

    const preflight = {
      runsKind: (await client.query<{ kind: string; n: string }>("SELECT kind, COUNT(*)::text AS n FROM public.runs GROUP BY kind ORDER BY kind")).rows,
      announcementCategory: (await client.query<{ category: string; n: string }>("SELECT category, COUNT(*)::text AS n FROM public.announcements GROUP BY category ORDER BY category")).rows,
      logoStatus: (await client.query<{ status: string; n: string }>("SELECT status, COUNT(*)::text AS n FROM public.logo_assets GROUP BY status ORDER BY status")).rows,
      emptyContractAddress: (await client.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM public.token_contracts WHERE contract_address = ''")).rows[0]?.n ?? "0",
      stalePairs: (await client.query<{ n: string }>(`
        SELECT COUNT(*)::text AS n FROM public.instruments i
        WHERE i.last_seen < (
          SELECT MAX(other.last_seen) FROM public.instruments other
          WHERE other.exchange = i.exchange AND other.market = i.market
        )`)).rows[0]?.n ?? "0",
    };
    const reviewKinds = (await client.query<{ kind: string; n: string }>(
      "SELECT kind, COUNT(*)::text AS n FROM v3.review_item WHERE status = 'open' GROUP BY kind ORDER BY COUNT(*) DESC, kind",
    )).rows;
    const examples: Record<string, unknown[]> = {};
    for (const kind of reviewKinds.slice(0, 3)) {
      const sample = await client.query<{ payload: unknown }>(
        "SELECT payload FROM v3.review_item WHERE kind = $1 ORDER BY id LIMIT 3",
        [kind.kind],
      );
      examples[kind.kind] = sample.rows.map((row) => row.payload);
    }

    return { ok: checks.every((row) => row.ok), checks, publicCounts, v3Counts, preflight, reviewKinds, examples, tickerNameFallbacks };
  } finally {
    client.release();
  }
}
