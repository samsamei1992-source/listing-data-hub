import type { Pool, PoolClient } from "pg";
import { symbolsMatch } from "../../lib/alpha/text";
import { englishText, isNonLatinTicker, normFa, resolveFa, useNobitexNames } from "../../lib/alpha/fa-generate";
import { normAddress, planIdentity, type IdentityPlan } from "./identity";
import { chooseMergedCatalogName, clusterProjectNames, contractsDisagreeOnChain, groupsShareOneContract } from "./name-fold";
import { canonicalBase } from "../../lib/collector/aliases";
import { classifyNobitexSymbol, nobitexCanonical, nobitexDisplayFaName } from "../../lib/collector/nobitex-content";
import { isNativeAsset } from "../../lib/collector/chains";
import { cdnInventory } from "../../lib/logos/inventory";
import { restoreFrozenExports, snapshotFrozenExports } from "./frozen";
import { insertReviews, type Review } from "./reviews";
import {
  assertRules,
  chainByDisplay,
  chainSourceRefs,
  CHAINS,
  exchangeRows,
  KNOWN_CONTRACT_SOURCES,
  labelSource,
  marketRows,
  multiplierFor,
  placeholderAddress,
  placeholderPattern,
  prefixBase,
} from "./rules";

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

export type CountMap = Record<string, string>;

type AssetRef = { id: string; name: string; symbol: string };

async function publicCounts(client: PoolClient): Promise<CountMap> {
  const counts: CountMap = {};
  for (const table of PUBLIC_TABLES) {
    const result = await client.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM public.${table}`);
    counts[table] = result.rows[0]?.n ?? "0";
  }
  return counts;
}

function sameCounts(before: CountMap, after: CountMap): boolean {
  return PUBLIC_TABLES.every((table) => before[table] === after[table]);
}

export async function capturePublicCounts(client: PoolClient): Promise<CountMap> {
  return publicCounts(client);
}

export function publicCountsUnchanged(before: CountMap, after: CountMap): boolean {
  return sameCounts(before, after);
}

function textOrNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed ? trimmed : null;
}

function finiteNumber(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function parseCreated(value: string): { at: Date | null; bad: boolean } {
  const text = value.trim();
  if (!text) return { at: null, bad: false };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { at: new Date(`${text}T00:00:00.000Z`), bad: false };
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return { at: null, bad: true };
  return { at: parsed, bad: false };
}

async function seedReference(client: PoolClient, reviews: Review[]): Promise<Map<string, number>> {
  const exchanges = exchangeRows();
  const inserted = await client.query<{ id: number; code: string; name: string }>(
    `INSERT INTO v3.exchange (code, name, tier)
     SELECT code, name, tier::v3.exchange_tier
     FROM unnest($1::text[], $2::text[], $3::text[]) AS row(code, name, tier)
     RETURNING id, code, name`,
    [exchanges.map((row) => row.code), exchanges.map((row) => row.name), exchanges.map((row) => row.tier)],
  );
  const byCode = new Map(inserted.rows.map((row) => [row.code, row.id]));
  const byName = new Map(inserted.rows.map((row) => [row.name, row.id]));

  const markets = marketRows();
  await client.query(
    `INSERT INTO v3.market (exchange_id, type, local_name, url_pattern)
     SELECT id, type::v3.market_type, local_name, url_pattern
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS row(exchange, type, local_name, url_pattern)
     JOIN v3.exchange e ON e.name = row.exchange`,
    [
      markets.map((row) => row.exchange),
      markets.map((row) => row.type),
      markets.map((row) => row.localName),
      markets.map((row) => row.urlPattern),
    ],
  );

  await client.query(
    `INSERT INTO v3.chain (id, name, is_evm, explorer_url)
     SELECT id, name, is_evm, explorer
     FROM unnest($1::text[], $2::text[], $3::boolean[], $4::text[]) AS row(id, name, is_evm, explorer)`,
    [CHAINS.map((row) => row.id), CHAINS.map((row) => row.name), CHAINS.map((row) => row.isEvm), CHAINS.map((row) => row.explorer)],
  );

  const sourceRows: Array<{ code: string; kind: string; exchange: string | null }> = [
    ...exchanges.map((row) => ({ code: row.code, kind: "exchange", exchange: row.code })),
    { code: "binance-alpha", kind: "exchange", exchange: "binance" },
    { code: "nobitex-content-api", kind: "exchange", exchange: "nobitex" },
    { code: "gate", kind: "aggregator", exchange: null },
    { code: "bitget", kind: "aggregator", exchange: null },
    { code: "coingecko", kind: "reference", exchange: null },
    { code: "kyberswap", kind: "dex_data", exchange: null },
    { code: "rango", kind: "dex_data", exchange: null },
    { code: "dexscreener", kind: "dex_data", exchange: null },
    { code: "trustwallet", kind: "logo", exchange: null },
  ];
  const sources = await client.query<{ id: number; code: string }>(
    `INSERT INTO v3.data_source (code, kind, exchange_id)
     SELECT row.code, row.kind::v3.source_kind, e.id
     FROM unnest($1::text[], $2::text[], $3::text[]) AS row(code, kind, exchange)
     LEFT JOIN v3.exchange e ON e.code = row.exchange
     RETURNING id, code`,
    [sourceRows.map((row) => row.code), sourceRows.map((row) => row.kind), sourceRows.map((row) => row.exchange)],
  );
  const sourceByCode = new Map(sources.rows.map((row) => [row.code, row.id]));

  const refs = chainSourceRefs();
  reviews.push(...refs.ambiguous.map((row) => ({ ...row, subjectId: null })));
  if (refs.rows.length) {
    await client.query(
      `INSERT INTO v3.chain_source_ref (chain_id, data_source_id, external_id)
       SELECT chain_id, s.id, external_id
       FROM unnest($1::text[], $2::text[], $3::text[]) AS row(chain_id, source, external_id)
       JOIN v3.data_source s ON s.code = row.source`,
      [refs.rows.map((row) => row.chainId), refs.rows.map((row) => row.source), refs.rows.map((row) => row.externalId)],
    );
  }
  void byName;
  return sourceByCode.size ? sourceByCode : byCode;
}

async function loadRuns(client: PoolClient, reviews: Review[], sourceByCode: Map<string, number>): Promise<void> {
  await client.query(`
    INSERT INTO v3.run (id, job, status, started_at, finished_at)
    OVERRIDING SYSTEM VALUE
    SELECT id,
      CASE kind
        WHEN 'collect' THEN 'listings'
        WHEN 'networks' THEN 'networks'
        WHEN 'announcements' THEN 'announcements'
      END,
      CASE
        WHEN finished_at IS NULL THEN 'running'
        WHEN ok_sources > 0 AND failed_sources > 0 THEN 'partial'
        WHEN failed_sources > 0 AND ok_sources = 0 THEN 'failed'
        ELSE 'ok'
      END::v3.run_status,
      started_at,
      finished_at
    FROM public.runs
    WHERE kind IN ('collect', 'networks', 'announcements')
  `);
  await client.query(`
    SELECT setval(
      pg_get_serial_sequence('v3.run', 'id'),
      COALESCE((SELECT MAX(id) FROM v3.run), 1),
      (SELECT MAX(id) FROM v3.run) IS NOT NULL
    )
  `);

  const seedRuns = await client.query<{ id: string }>("SELECT id::text FROM public.runs WHERE kind = 'seed'");
  console.log(`[v3] seed runs not migrated: ${seedRuns.rows.length}${seedRuns.rows.length ? ` (ids ${seedRuns.rows.map((row) => row.id).join(", ")})` : ""}`);
  const otherRuns = await client.query<Record<string, unknown>>(
    "SELECT * FROM public.runs WHERE kind NOT IN ('collect', 'networks', 'announcements', 'seed')",
  );
  for (const row of otherRuns.rows) {
    reviews.push({ kind: "run_unknown_kind", subjectTable: "run", payload: row, detail: "no run.job for this kind" });
  }

  const loaded = new Set(
    (await client.query<{ id: string }>("SELECT id::text AS id FROM v3.run")).rows.map((row) => row.id),
  );
  const results = await client.query<{
    run_id: string;
    source: string;
    status: string;
    row_count: number | null;
    detail: string | null;
  }>("SELECT run_id::text, source, status, row_count, detail FROM public.source_results");

  type Fold = {
    runId: string;
    sourceId: number;
    labels: Array<{ source: string; status: "ok" | "failed"; rowCount: number | null; detail: string | null }>;
  };
  const folds = new Map<string, Fold>();
  const skippedLabels: string[] = [];
  for (const row of results.rows) {
    const known = labelSource(row.source);
    const mapped = row.status === "ok" ? "ok" : row.status === "fail" || row.status === "failed" ? "failed" : null;
    if (!known || !mapped || row.source === "Contract decimals" || row.source === "seed csv" || !loaded.has(row.run_id)) {
      skippedLabels.push(row.source);
      continue;
    }
    const sourceId = sourceByCode.get(known);
    if (!sourceId) {
      skippedLabels.push(row.source);
      continue;
    }
    const key = `${row.run_id}\0${sourceId}`;
    const fold = folds.get(key) ?? { runId: row.run_id, sourceId, labels: [] };
    fold.labels.push({ source: row.source, status: mapped, rowCount: row.row_count, detail: row.detail });
    folds.set(key, fold);
  }

  const runIds: string[] = [];
  const sourceIds: number[] = [];
  const statuses: string[] = [];
  const rowCounts: Array<number | null> = [];
  const details: string[] = [];
  for (const fold of folds.values()) {
    const failed = fold.labels.some((label) => label.status === "failed");
    const counts = fold.labels.map((label) => label.rowCount);
    runIds.push(fold.runId);
    sourceIds.push(fold.sourceId);
    statuses.push(failed ? "failed" : "ok");
    rowCounts.push(counts.every((count) => count !== null) ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0) : null);
    details.push(
      fold.labels
        .map((label) => `${label.source} status=${label.status} row_count=${label.rowCount ?? "null"} detail=${label.detail ?? ""}`)
        .join("\n"),
    );
  }
  if (runIds.length) {
    await client.query(
      `INSERT INTO v3.run_source (run_id, data_source_id, status, row_count, detail)
       SELECT run_id, data_source_id, status::v3.run_status, row_count, detail
       FROM unnest($1::bigint[], $2::int[], $3::text[], $4::int[], $5::text[])
         AS row(run_id, data_source_id, status, row_count, detail)`,
      [runIds, sourceIds, statuses, rowCounts, details],
    );
  }

  const meta = await client.query<{ key: string; value: string; updated_at: Date }>("SELECT key, value, updated_at FROM public.meta");
  const keys: string[] = [];
  const values: string[] = [];
  const updated: Date[] = [];
  for (const row of meta.rows) {
    const fx = row.key === "rial_per_usdt" || row.key === "toman_per_usdt";
    const number = Number(row.value);
    if (fx && Number.isFinite(number)) {
      keys.push(row.key);
      values.push(JSON.stringify(number));
      updated.push(row.updated_at);
    } else {
      keys.push(row.key);
      values.push(JSON.stringify(row.value));
      updated.push(row.updated_at);
      if (fx) {
        reviews.push({
          kind: "fx_not_numeric",
          subjectTable: "app_setting",
          payload: row,
          detail: "stored as a JSON string",
        });
      }
    }
  }
  if (keys.length) {
    await client.query(
      `INSERT INTO v3.app_setting (key, value, updated_at)
       SELECT key, value::jsonb, updated_at
       FROM unnest($1::text[], $2::text[], $3::timestamptz[]) AS row(key, value, updated_at)`,
      [keys, values, updated],
    );
  }

  const labelCounts = new Map<string, number>();
  for (const label of skippedLabels) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  const labelSummary = [...labelCounts].map(([label, count]) => `${label} x${count}`).join(", ");
  console.log(`[v3] run_source labels not loaded: ${skippedLabels.length}${labelSummary ? ` (${labelSummary})` : ""}`);

  const cursors = await client.query<{ source: string; next_page: number; backfill_done: boolean; updated_at: Date }>(
    "SELECT source, next_page, backfill_done, updated_at FROM public.announcement_cursors",
  );
  const feedIds: number[] = [];
  const feeds: string[] = [];
  const feedCursors: string[] = [];
  const feedDone: boolean[] = [];
  const feedUpdated: Date[] = [];
  let unmappedFeeds = 0;
  for (const row of cursors.rows) {
    const code = labelSource(row.source);
    const sourceId = code ? sourceByCode.get(code) : undefined;
    if (!sourceId) {
      unmappedFeeds += 1;
      console.log(`[v3] announcement cursor has no data source: ${row.source}`);
      continue;
    }
    feedIds.push(sourceId);
    feeds.push(row.source);
    feedCursors.push(String(row.next_page));
    feedDone.push(row.backfill_done);
    feedUpdated.push(row.updated_at);
  }
  if (feedIds.length) {
    await client.query(
      `INSERT INTO v3.source_cursor (data_source_id, job, feed, cursor, backfill_done, updated_at)
       SELECT data_source_id, 'announcements', feed, cursor, backfill_done, updated_at
       FROM unnest($1::int[], $2::text[], $3::text[], $4::boolean[], $5::timestamptz[])
         AS row(data_source_id, feed, cursor, backfill_done, updated_at)`,
      [feedIds, feeds, feedCursors, feedDone, feedUpdated],
    );
  }
  console.log(`[v3] announcement cursors migrated: ${feedIds.length}; unmapped: ${unmappedFeeds}`);
}

export async function countTickerNameFallbacks(client: PoolClient): Promise<number> {
  const plan = await readIdentityPlan(client);
  const planned = await planAssetNames(client, null, plan.aliases);
  return planned.fallbacks;
}

async function readIdentityPlan(client: PoolClient): Promise<IdentityPlan> {
  const contracts = await client.query<{
    canonical: string;
    chain: string;
    contract_address: string;
    source: string;
    ambiguous: boolean;
  }>("SELECT canonical, chain, contract_address, source, ambiguous FROM public.token_contracts");
  const weights = await client.query<{ canonical: string; exchanges: number; rows: number }>(
    "SELECT canonical, COUNT(DISTINCT exchange)::int AS exchanges, COUNT(*)::int AS rows FROM public.instruments GROUP BY canonical",
  );
  const rows = [];
  for (const row of contracts.rows) {
    const chain = chainByDisplay(row.chain);
    if (!chain || !row.contract_address.trim() || placeholderAddress(row.contract_address)) continue;
    rows.push({
      canonical: row.canonical,
      chainId: chain.id,
      chain: chain.name,
      address: row.contract_address,
      source: row.source,
      ambiguous: row.ambiguous,
    });
  }
  const weight = new Map(weights.rows.map((row) => [row.canonical, { exchanges: row.exchanges, rows: row.rows }]));
  return planIdentity(rows, weight);
}

type PlannedCollision = { symbol: string; names: string[] };
export type NameCollision = PlannedCollision & { assetId: string };

function coinGeckoStyle(value: string): number {
  const letters = value.replace(/[^A-Za-z]/g, "");
  return /[a-z]/.test(letters) && /[A-Z]/.test(letters) ? 2 : 0;
}

async function planAssetNames(
  client: PoolClient,
  reviews: Review[] | null,
  aliases: Map<string, string>,
): Promise<{ symbols: string[]; allSymbols: string[]; chosen: string[]; fallbacks: number; collisions: PlannedCollision[] }> {
  const canonicals = await client.query<{ canonical: string }>(`
    SELECT canonical FROM (
      SELECT canonical FROM public.instruments
      UNION SELECT canonical FROM public.presence
      UNION SELECT canonical FROM public.token_contracts
      UNION SELECT canonical FROM public.announcement_tokens
      UNION SELECT canonical FROM public.selection_tokens
      UNION SELECT canonical FROM public.logo_assets
      UNION SELECT canonical FROM public.alpha_checks
    ) symbols
    WHERE canonical IS NOT NULL AND btrim(canonical) <> ''
  `);
  const symbols = [...new Set(canonicals.rows.map((row) => row.canonical))];
  const symbolSet = new Set(symbols);

  type Spelling = { text: string; sources: Set<string>; canonicals: Set<string> };
  const names = new Map<string, Map<string, Spelling>>();
  const fold = (symbol: string) => aliases.get(symbol) ?? symbol;
  const addName = (symbol: string, name: string, source: string) => {
    const trimmed = name.trim();
    if (!trimmed || !symbolSet.has(symbol)) return;
    const target = fold(symbol);
    const spellings = names.get(target) ?? new Map<string, Spelling>();
    const spelling = spellings.get(trimmed) ?? { text: trimmed, sources: new Set<string>(), canonicals: new Set<string>() };
    spelling.sources.add(source);
    spelling.canonicals.add(symbol);
    spellings.set(trimmed, spelling);
    names.set(target, spellings);
  };
  const faNames = await client.query<{ exchange: string; symbol: string; en_name: string }>(
    "SELECT exchange, symbol, en_name FROM public.fa_catalog WHERE btrim(en_name) <> ''",
  );
  for (const row of faNames.rows) {
    const symbol = canonicalBase(row.symbol);
    const target = (aliases.get(symbol) ?? symbol).toUpperCase();
    if (prefixBase(row.en_name) === target) continue;
    addName(symbol, row.en_name, row.exchange.trim().toLowerCase());
  }
  const logoNames = await client.query<{ canonical: string; name: string }>(
    "SELECT canonical, name FROM public.logo_assets WHERE btrim(name) <> ''",
  );
  for (const row of logoNames.rows) addName(row.canonical, row.name, "logo");

  const contractRows = await client.query<{ canonical: string; chain: string; contract_address: string }>(
    `SELECT canonical, chain, contract_address
     FROM public.token_contracts
     WHERE btrim(contract_address) <> ''`,
  );
  const contractsByCanonical = new Map<string, Set<string>>();
  for (const row of contractRows.rows) {
    if (placeholderAddress(row.contract_address)) continue;
    const chain = chainByDisplay(row.chain);
    if (!chain) continue;
    const key = `${chain.id}\0${normAddress(row.contract_address)}`;
    const set = contractsByCanonical.get(row.canonical) ?? new Set<string>();
    set.add(key);
    contractsByCanonical.set(row.canonical, set);
  }

  const chosen: string[] = [];
  const collisions: PlannedCollision[] = [];
  let fallbacks = 0;
  let folded = 0;
  const winners = [...new Set(symbols.map((symbol) => fold(symbol)))];
  const exchangeSources = (spelling: Spelling) => {
    let count = 0;
    for (const source of spelling.sources) if (source !== "logo") count += 1;
    return count;
  };
  for (const symbol of winners) {
    const spellings = [...(names.get(symbol)?.values() ?? [])];
    if (spellings.length === 0) {
      chosen.push(symbol);
      fallbacks += 1;
      continue;
    }
    const items = spellings.filter((spelling) => spelling.text.trim());
    if (items.length === 0) {
      chosen.push(symbol);
      fallbacks += 1;
      continue;
    }
    const canonicals = new Set<string>();
    for (const item of items) for (const canonical of item.canonicals) canonicals.add(canonical);
    const contractBlock = contractsDisagreeOnChain([canonicals], contractsByCanonical);
    if (contractBlock && reviews) {
      console.log(`[v3] name rules skipped for ${symbol}: contracts differ on one chain`);
    }
    const cluster = clusterProjectNames(symbol, items.map((item) => item.text), !contractBlock);
    const byRoot = new Map<number, Spelling[]>();
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item) continue;
      const root = cluster[i] ?? i;
      const group = byRoot.get(root) ?? [];
      group.push(item);
      byRoot.set(root, group);
    }
    const groups = [...byRoot.values()];
    const prefer = (left: Spelling, right: Spelling) => {
      if (exchangeSources(right) !== exchangeSources(left)) return exchangeSources(right) - exchangeSources(left);
      if (right.sources.size !== left.sources.size) return right.sources.size - left.sources.size;
      if (coinGeckoStyle(right.text) !== coinGeckoStyle(left.text)) return coinGeckoStyle(right.text) - coinGeckoStyle(left.text);
      if (right.text.length !== left.text.length) return right.text.length - left.text.length;
      return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
    };
    const canonicalsOf = (group: Spelling[]) => {
      const set = new Set<string>();
      for (const spelling of group) for (const canonical of spelling.canonicals) set.add(canonical);
      return set;
    };
    const sameAsset = groups.length > 1 && groupsShareOneContract(groups.map(canonicalsOf), contractsByCanonical);
    if (groups.length === 1 || sameAsset) {
      const group = groups.flat().sort(prefer);
      chosen.push(group[0]?.text ?? symbol);
      if (group.length > 1) folded += 1;
      continue;
    }
    chosen.push(symbol);
    const representatives = groups
      .map((group) => [...group].sort(prefer)[0]?.text)
      .filter((text): text is string => Boolean(text))
      .sort();
    collisions.push({ symbol, names: representatives });
  }
  if (reviews) {
    console.log(`[v3] display names folded: ${folded}; ticker collisions: ${collisions.length}`);
    if (collisions.length) {
      console.log(`[v3] ticker collisions remaining: ${collisions.map((row) => `${row.symbol} (${row.names.join(" / ")})`).join("; ")}`);
    }
  }

  return { symbols: winners, chosen, fallbacks, allSymbols: symbols, collisions };
}

async function loadAssets(
  client: PoolClient,
  reviews: Review[],
  plan: IdentityPlan,
): Promise<{ assets: Map<string, AssetRef>; tickerNameFallbacks: number; collisions: NameCollision[] }> {
  const planned = await planAssetNames(client, reviews, plan.aliases);
  const inserted = await client.query<{ id: string; symbol: string; name: string }>(
    `INSERT INTO v3.asset (symbol, name)
     SELECT symbol, name FROM unnest($1::text[], $2::text[]) AS row(symbol, name)
     RETURNING id::text, symbol, name`,
    [planned.symbols, planned.chosen],
  );
  console.log(`[v3] asset names fell back to the ticker: ${planned.fallbacks}`);
  const assets = new Map<string, AssetRef>();
  for (const row of inserted.rows) assets.set(row.symbol, { id: row.id, name: row.name, symbol: row.symbol });
  for (const [alias, winner] of plan.aliases) {
    const asset = assets.get(winner);
    if (asset) assets.set(alias, asset);
  }
  for (const merge of plan.merges) {
    const chains = merge.contracts.map((row) => row.chainId).join(", ");
    console.log(`[v3] merge ${merge.aliases.join(", ")} -> ${merge.winner} (${chains})`);
    reviews.push({
      kind: "asset_alias",
      subjectTable: "asset",
      payload: merge,
      detail: "venue tickers of one asset",
      status: "resolved",
      resolution: `${merge.aliases.join(", ")} folded onto ${merge.winner}`,
    });
  }
  const linkSymbols: string[] = [];
  const linkIds: string[] = [];
  const linkAssetSymbols: string[] = [];
  for (const symbol of planned.allSymbols) {
    const winner = plan.assetSymbol.get(symbol) ?? symbol;
    const asset = assets.get(winner);
    if (!asset) continue;
    linkSymbols.push(symbol);
    linkIds.push(asset.id);
    linkAssetSymbols.push(asset.symbol);
  }
  await client.query(`
    CREATE TEMP TABLE symbol_asset (
      symbol text PRIMARY KEY,
      asset_id bigint NOT NULL,
      asset_symbol text NOT NULL
    ) ON COMMIT DROP
  `);
  if (linkSymbols.length) {
    await client.query(
      `INSERT INTO symbol_asset (symbol, asset_id, asset_symbol)
       SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[])`,
      [linkSymbols, linkIds, linkAssetSymbols],
    );
  }
  const collisions = planned.collisions.flatMap((row) => {
    const asset = assets.get(row.symbol);
    return asset ? [{ symbol: row.symbol, assetId: asset.id, names: row.names }] : [];
  });
  return { assets, tickerNameFallbacks: planned.fallbacks, collisions };
}

async function loadTickers(
  client: PoolClient,
  assets: Map<string, AssetRef>,
): Promise<void> {
  const pairs = await client.query<{ exchange: string; base: string; canonical: string }>(`
    SELECT exchange, base, canonical
    FROM public.instruments
    GROUP BY 1, 2, 3
  `);
  const grouped = new Map<string, { exchange: string; base: string; canonicals: Set<string> }>();
  const spellings = new Map<string, Set<string>>();
  for (const row of pairs.rows) {
    const key = `${row.exchange}\0${row.base}`;
    const group = grouped.get(key) ?? { exchange: row.exchange, base: row.base, canonicals: new Set<string>() };
    group.canonicals.add(row.canonical);
    grouped.set(key, group);
    const caseKey = `${row.exchange}\0${row.base.toUpperCase()}`;
    const set = spellings.get(caseKey) ?? new Set<string>();
    set.add(row.base);
    spellings.set(caseKey, set);
  }
  const caseBases = new Set<string>();
  for (const [key, set] of spellings) {
    if (set.size < 2) continue;
    const exchange = key.split("\0")[0] ?? "";
    for (const base of set) caseBases.add(`${exchange}\0${base}`);
  }

  const exchange: string[] = [];
  const base: string[] = [];
  const assetSymbol: Array<string | null> = [];
  const multiplier: Array<string | null> = [];
  const blockKind: Array<string | null> = [];
  const caseVariant: boolean[] = [];
  for (const group of grouped.values()) {
    const canonicals = [...group.canonicals];
    let block: string | null = null;
    let symbol: string | null = null;
    let factor: string | null = null;
    if (canonicals.length !== 1) {
      block = "canonical_base_clash";
    } else {
      const canonical = canonicals[0] ?? "";
      const asset = assets.get(canonical);
      const value = multiplierFor(group.base, canonical);
      if (value == null || !asset) block = "unknown_multiplier";
      else {
        symbol = asset.symbol;
        factor = String(value);
      }
    }
    exchange.push(group.exchange);
    base.push(group.base);
    assetSymbol.push(symbol);
    multiplier.push(factor);
    blockKind.push(block);
    caseVariant.push(caseBases.has(`${group.exchange}\0${group.base}`));
  }

  await client.query(`
    CREATE TEMP TABLE ticker_plan (
      exchange text NOT NULL,
      base text NOT NULL,
      asset_symbol text,
      multiplier numeric,
      block_kind text,
      case_variant boolean NOT NULL,
      PRIMARY KEY (exchange, base)
    ) ON COMMIT DROP
  `);
  await client.query(
    `INSERT INTO ticker_plan (exchange, base, asset_symbol, multiplier, block_kind, case_variant)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[], $5::text[], $6::boolean[])`,
    [exchange, base, assetSymbol, multiplier, blockKind, caseVariant],
  );
  await client.query(`
    INSERT INTO v3.exchange_ticker (exchange_id, ticker, asset_id, multiplier)
    SELECT e.id, p.base, a.id, p.multiplier
    FROM ticker_plan p
    JOIN v3.exchange e ON e.name = p.exchange
    JOIN v3.asset a ON a.symbol = p.asset_symbol
    WHERE p.block_kind IS NULL
  `);
}

/** Copy one agreed `contract_decimals` reading onto the contract. A null or split reading leaves the stored decimals. */
export async function syncContractDecimals(client: PoolClient): Promise<number> {
  const updated = await client.query(
    `WITH display AS (
       SELECT * FROM unnest($1::text[], $2::text[]) AS row(name, chain_id)
     ),
     agreed AS (
       SELECT display.chain_id,
              NULLIF(cd.contract_address, '') AS address,
              MIN(cd.decimals) FILTER (WHERE cd.decimals IS NOT NULL) AS decimals,
              MIN(cd.checked_at) FILTER (WHERE cd.decimals IS NOT NULL) AS checked_at,
              MIN(cd.tried_at) AS tried_at
       FROM public.contract_decimals cd
       JOIN display ON display.name = cd.chain
       GROUP BY display.chain_id, NULLIF(cd.contract_address, '')
       HAVING COUNT(DISTINCT cd.decimals) FILTER (WHERE cd.decimals IS NOT NULL) <= 1
     )
     UPDATE v3.asset_contract c
     SET tried_at = agreed.tried_at,
         decimals = CASE
           WHEN agreed.checked_at IS NOT NULL AND agreed.decimals BETWEEN 0 AND 36 THEN agreed.decimals
           ELSE c.decimals
         END,
         verified_at = CASE
           WHEN agreed.checked_at IS NOT NULL AND agreed.decimals BETWEEN 0 AND 36 THEN agreed.checked_at
           ELSE c.verified_at
         END,
         updated_at = now()
     FROM agreed
     WHERE c.chain_id = agreed.chain_id
       AND c.address IS NOT DISTINCT FROM agreed.address
       AND (
         c.tried_at IS DISTINCT FROM agreed.tried_at
         OR (
           agreed.checked_at IS NOT NULL
           AND agreed.decimals BETWEEN 0 AND 36
           AND (c.decimals IS DISTINCT FROM agreed.decimals OR c.verified_at IS DISTINCT FROM agreed.checked_at)
         )
       )`,
    [CHAINS.flatMap((chain) => chain.displays), CHAINS.flatMap((chain) => chain.displays.map(() => chain.id))],
  );
  return updated.rowCount ?? 0;
}

async function loadContracts(
  client: PoolClient,
  assets: Map<string, AssetRef>,
  sourceByCode: Map<string, number>,
  reviews: Review[],
  plan: IdentityPlan,
): Promise<Map<string, { id: string; assetId: string; symbol: string; status: string }>> {
  type ContractRow = {
    canonical: string;
    chain: string;
    contract_address: string;
    source: string;
    ambiguous: boolean;
    decimals: number | null;
    decimals_note: string;
    updated_at: Date;
  };
  type DecimalRow = {
    chain: string;
    contract_address: string;
    decimals: number | null;
    note: string;
    origin: string;
    checked_at: Date | null;
    tried_at: Date | null;
  };
  const contracts = (await client.query<ContractRow>("SELECT canonical, chain, contract_address, source, ambiguous, decimals, decimals_note, updated_at FROM public.token_contracts")).rows;
  const decimals = (await client.query<DecimalRow>("SELECT chain, contract_address, decimals, note, origin, checked_at, tried_at FROM public.contract_decimals")).rows;
  const decimalsByKey = new Map<string, DecimalRow[]>();
  for (const row of decimals) {
    const chain = chainByDisplay(row.chain);
    if (!chain) continue;
    const key = `${chain.id}\0${row.contract_address}`;
    const list = decimalsByKey.get(key) ?? [];
    list.push(row);
    decimalsByKey.set(key, list);
  }

  type Group = { chainId: string; display: string; address: string | null; rows: ContractRow[] };
  const tokenGroups = new Map<string, Group>();
  const nativeGroups = new Map<string, Group>();
  const placeholders: ContractRow[] = [];
  for (const row of contracts) {
    if (placeholderAddress(row.contract_address)) {
      placeholders.push(row);
      continue;
    }
    const chain = chainByDisplay(row.chain);
    if (!chain) {
      reviews.push({ kind: "unknown_chain", subjectTable: "asset_contract", payload: row, detail: "no chain slug invented" });
      continue;
    }
    if (!row.contract_address) {
      const group = nativeGroups.get(chain.id) ?? { chainId: chain.id, display: chain.name, address: null, rows: [] };
      group.rows.push(row);
      nativeGroups.set(chain.id, group);
    } else {
      const key = `${chain.id}\0${row.contract_address}`;
      const group = tokenGroups.get(key) ?? { chainId: chain.id, display: chain.name, address: row.contract_address, rows: [] };
      group.rows.push(row);
      tokenGroups.set(key, group);
    }
  }

  const accepted: Array<Group & { symbol: string }> = [];
  for (const group of tokenGroups.values()) {
    const key = `${group.chainId}\0${group.address ?? ""}`;
    const decision = plan.multi.get(key);
    if (decision?.action === "conflict") {
      reviews.push({
        kind: "shared_contract",
        subjectTable: "asset_contract",
        payload: { chain: group.display, chainId: group.chainId, address: group.address, canonicals: decision.canonicals, rows: group.rows },
        detail: "claimants each have other contracts",
      });
      for (const dropped of decision.dropped) {
        reviews.push({
          kind: "ambiguous_contract_claim",
          subjectTable: "asset_contract",
          payload: { chain: group.display, chainId: group.chainId, address: group.address, ...dropped, attached: null },
          detail: "ambiguous CoinGecko claim dropped from identity",
          status: "resolved",
          resolution: "dropped; contract stays an open shared_contract",
        });
      }
      continue;
    }
    if (decision?.action === "insert") {
      const keep = new Set(decision.keepKeys);
      const rows = group.rows.filter((row) => keep.has(`${row.canonical}\0${row.source}`));
      const symbol = decision.symbol;
      if (!assets.has(symbol)) {
        reviews.push({ kind: "unknown_chain", subjectTable: "asset_contract", payload: group.rows, detail: "canonical has no asset" });
        continue;
      }
      accepted.push({ ...group, symbol, rows });
      for (const dropped of decision.dropped) {
        reviews.push({
          kind: "ambiguous_contract_claim",
          subjectTable: "asset_contract",
          payload: { chain: group.display, chainId: group.chainId, address: group.address, ...dropped, attached: symbol },
          detail: "ambiguous CoinGecko claim dropped from identity",
          status: "resolved",
          resolution: `attached to ${symbol}`,
        });
      }
      continue;
    }
    const raw = [...new Set(group.rows.map((row) => row.canonical))][0] ?? "";
    const symbol = plan.assetSymbol.get(raw) ?? raw;
    if (!assets.has(symbol)) {
      reviews.push({ kind: "unknown_chain", subjectTable: "asset_contract", payload: group.rows, detail: "canonical has no asset" });
      continue;
    }
    accepted.push({ ...group, symbol });
  }
  for (const group of nativeGroups.values()) {
    const canonicals = [...new Set(group.rows.map((row) => row.canonical))];
    const matches = canonicals.filter((canonical) => isNativeAsset(canonical, group.display));
    if (canonicals.length === 1) {
      accepted.push({ ...group, symbol: canonicals[0] ?? "" });
      continue;
    }
    if (matches.length === 1) {
      const chosen = matches[0] ?? "";
      accepted.push({ ...group, symbol: chosen, rows: group.rows.filter((row) => row.canonical === chosen) });
      for (const canonical of canonicals) {
        if (canonical === chosen) continue;
        reviews.push({
          kind: "native_contender",
          subjectTable: "asset_contract",
          payload: { chain: group.display, chainId: group.chainId, canonical, chosen },
          detail: "another canonical is the native",
        });
      }
      continue;
    }
    for (const canonical of canonicals) {
      reviews.push({
        kind: "shared_native",
        subjectTable: "asset_contract",
        payload: { chain: group.display, chainId: group.chainId, canonical, canonicals },
        detail: matches.length > 1 ? "several natives match" : "no native match",
      });
    }
  }

  const addressCount = new Map<string, Set<string>>();
  for (const group of accepted) {
    if (!group.address) continue;
    const key = `${group.symbol}\0${group.chainId}`;
    const set = addressCount.get(key) ?? new Set<string>();
    set.add(group.address);
    addressCount.set(key, set);
  }

  const assetIds: string[] = [];
  const chainIds: string[] = [];
  const kinds: string[] = [];
  const addresses: Array<string | null> = [];
  const decimalValues: Array<number | null> = [];
  const statuses: string[] = [];
  const notes: Array<string | null> = [];
  const verifiedAt: Array<Date | null> = [];
  const triedAt: Array<Date | null> = [];
  const sourceLinks: Array<{ index: number; sourceId: number; at: Date }> = [];

  let nextIndex = 0;
  for (const group of accepted) {
    const asset = assets.get(group.symbol);
    if (!asset) continue;
    const index = nextIndex;
    const siblings = group.address ? addressCount.get(`${group.symbol}\0${group.chainId}`) : undefined;
    const sourceAmbiguous = group.rows.some((row) => row.ambiguous);
    const multi = (siblings?.size ?? 0) > 1;
    const noteParts: string[] = [];
    if (sourceAmbiguous) noteParts.push("source marked ambiguous");
    if (multi && siblings) noteParts.push(`sibling addresses: ${[...siblings].sort().join(", ")}`);

    const decimalKey = `${group.chainId}\0${group.address ?? ""}`;
    const decimalRows = decimalsByKey.get(decimalKey) ?? [];
    let decimalsValue: number | null = null;
    let verified: Date | null = null;
    let tried: Date | null = null;
    const realDecimals = [...new Set(decimalRows.map((row) => row.decimals).filter((value): value is number => value != null))];
    const sameDecimals = realDecimals.length <= 1;
    if (!sameDecimals) {
      reviews.push({
        kind: "decimals_disagree",
        subjectTable: "asset_contract",
        payload: { chainId: group.chainId, address: group.address, rows: decimalRows },
        detail: "two non-null decimals differ",
      });
    } else if (decimalRows.length) {
      const reading = realDecimals[0] ?? null;
      tried = decimalRows.reduce<Date | null>((latest, row) => {
        if (!row.tried_at) return latest;
        if (!latest || row.tried_at > latest) return row.tried_at;
        return latest;
      }, null);
      for (const row of decimalRows) {
        if (textOrNull(row.note)) noteParts.push(`contract_decimals.note: ${row.note}`);
        if (textOrNull(row.origin)) noteParts.push(`contract_decimals.origin: ${row.origin}`);
      }
      const checked = decimalRows
        .filter((row) => row.decimals === reading && row.checked_at)
        .map((row) => row.checked_at)
        .sort((left, right) => (left && right ? left.getTime() - right.getTime() : 0));
      if (reading != null && checked.length) {
        if (reading >= 0 && reading <= 36) {
          decimalsValue = reading;
          verified = checked[0] ?? null;
        } else {
          reviews.push({
            kind: "decimals_out_of_range",
            subjectTable: "asset_contract",
            payload: { chainId: group.chainId, address: group.address, decimals: reading, checked_at: checked[0] },
            detail: "final reading outside 0..36",
          });
        }
      }
    }
    const finalReading = decimalsValue != null && verified != null;
    if (sameDecimals && !finalReading && realDecimals.length === 0) {
      const votes = [...new Set(group.rows.map((row) => row.decimals).filter((value): value is number => value != null))];
      if (votes.length > 1) {
        reviews.push({
          kind: "decimals_disagree",
          subjectTable: "asset_contract",
          payload: { chainId: group.chainId, address: group.address, decimals: votes, symbol: group.symbol },
          detail: "token_contracts decimals disagree",
        });
      } else if (votes.length === 1) {
        const vote = votes[0] ?? null;
        if (vote != null && vote >= 0 && vote <= 36) decimalsValue = vote;
        else {
          reviews.push({
            kind: "decimals_out_of_range",
            subjectTable: "asset_contract",
            payload: { chainId: group.chainId, address: group.address, decimals: vote, symbol: group.symbol },
            detail: "token_contracts decimals outside 0..36",
          });
        }
      }
    }
    for (const row of group.rows) {
      if (textOrNull(row.decimals_note)) noteParts.push(`decimals_note (${row.source}): ${row.decimals_note}`);
      const sourceId = sourceByCode.get(row.source);
      if (!KNOWN_CONTRACT_SOURCES.has(row.source) || !sourceId) {
        reviews.push({
          kind: "unknown_contract_source",
          subjectTable: "asset_contract_source",
          payload: row,
          detail: "provenance row skipped",
        });
        continue;
      }
      sourceLinks.push({ index, sourceId, at: row.updated_at });
    }

    assetIds.push(asset.id);
    chainIds.push(group.chainId);
    kinds.push(group.address ? "token" : "native");
    addresses.push(group.address);
    decimalValues.push(decimalsValue);
    statuses.push(sourceAmbiguous || multi ? "ambiguous" : "unverified");
    notes.push(noteParts.length ? noteParts.join("\n") : null);
    verifiedAt.push(verified);
    triedAt.push(tried);
    nextIndex += 1;
  }
  const placeholdersByPattern = new Map<string, ContractRow[]>();
  for (const row of placeholders) {
    const pattern = placeholderPattern(row.contract_address);
    const group = placeholdersByPattern.get(pattern) ?? [];
    group.push(row);
    placeholdersByPattern.set(pattern, group);
  }
  for (const [pattern, rows] of placeholdersByPattern) {
    reviews.push({
      kind: "placeholder_contract",
      subjectTable: "asset_contract",
      payload: {
        pattern,
        count: rows.length,
        examples: rows.slice(0, 5).map((row) => ({ canonical: row.canonical, chain: row.chain, address: row.contract_address, source: row.source })),
      },
      detail: "placeholder addresses are not contracts",
    });
    console.log(`[v3] placeholder contracts skipped: ${rows.length} (${pattern})`);
  }

  const inserted = await client.query<{ id: string; chain_id: string; address: string | null; asset_id: string; status: string }>(
    `INSERT INTO v3.asset_contract (
       asset_id, chain_id, kind, address, decimals, status, status_note, verified_at, tried_at
     )
     SELECT asset_id, chain_id, kind::v3.contract_kind, address, decimals, status::v3.contract_status,
            status_note, verified_at, tried_at
     FROM unnest(
       $1::bigint[], $2::text[], $3::text[], $4::text[], $5::int[], $6::text[], $7::text[], $8::timestamptz[], $9::timestamptz[]
     ) AS row(asset_id, chain_id, kind, address, decimals, status, status_note, verified_at, tried_at)
     RETURNING id::text, chain_id, address, asset_id::text, status::text`,
    [assetIds, chainIds, kinds, addresses, decimalValues, statuses, notes, verifiedAt, triedAt],
  );
  await syncContractDecimals(client);

  const symbolByAsset = new Map<string, string>();
  for (const [symbol, row] of assets) {
    if (symbol === row.symbol) symbolByAsset.set(row.id, symbol);
  }
  const byKey = new Map<string, { id: string; assetId: string; symbol: string; status: string }>();
  for (const row of inserted.rows) {
    byKey.set(`${row.chain_id}\0${row.address ?? ""}`, {
      id: row.id,
      assetId: row.asset_id,
      symbol: symbolByAsset.get(row.asset_id) ?? "",
      status: row.status,
    });
  }

  const idByKey = new Map(inserted.rows.map((row) => [`${row.chain_id}\0${row.address ?? ""}`, row.id]));
  const seenSource = new Set<string>();
  const contractIds: string[] = [];
  const sourceIds: number[] = [];
  const seenAt: Date[] = [];
  for (const link of sourceLinks) {
    const contractId = idByKey.get(`${chainIds[link.index]}\0${addresses[link.index] ?? ""}`);
    if (!contractId) continue;
    const key = `${contractId}\0${link.sourceId}`;
    if (seenSource.has(key)) continue;
    seenSource.add(key);
    contractIds.push(contractId);
    sourceIds.push(link.sourceId);
    seenAt.push(link.at);
  }
  if (contractIds.length) {
    await client.query(
      `INSERT INTO v3.asset_contract_source (asset_contract_id, data_source_id, first_seen_at, last_seen_at)
       SELECT contract_id, source_id, seen_at, seen_at
       FROM unnest($1::bigint[], $2::int[], $3::timestamptz[]) AS row(contract_id, source_id, seen_at)`,
      [contractIds, sourceIds, seenAt],
    );
  }
  return byKey;
}

type CheckRow = {
  canonical: string;
  chain: string;
  contract_address: string;
  onchain_name: string;
  onchain_symbol: string;
  name_note: string;
  rango_supported: string;
  rango_route: string;
  rango_error: string;
  kyber_route: string;
  kyber_impact: string;
  kyber_dexes: string;
  kyber_error: string;
  dex_pairs: string;
  dex_top_url: string;
  dex_top_dex: string;
  dex_liquidity: string;
  dex_volume: string;
  dex_created: string;
  dex_error: string;
  dex_capped: boolean;
  checked_at: Date | null;
};

async function loadDex(
  client: PoolClient,
  contracts: Map<string, { id: string; assetId: string; symbol: string; status: string }>,
  sourceByCode: Map<string, number>,
  reviews: Review[],
): Promise<void> {
  const checks = (await client.query<CheckRow>("SELECT * FROM public.alpha_checks")).rows;
  const onchain = new Map<string, { names: Set<string>; symbols: Set<string>; notes: string[]; status: string; symbol: string }>();

  for (const check of checks) {
    if (!check.chain.trim()) continue;
    if (placeholderAddress(check.contract_address)) continue;
    const chain = chainByDisplay(check.chain);
    if (!chain) {
      reviews.push({ kind: "unknown_chain", subjectTable: "dex_check", payload: check, detail: "check chain has no slug" });
      continue;
    }
    const key = `${chain.id}\0${check.contract_address}`;
    const contract = contracts.get(key);
    if (!contract) {
      reviews.push({
        kind: "skipped_contract",
        subjectTable: "dex_check",
        payload: check,
        detail: "no asset_contract for this chain and address",
      });
      continue;
    }
    const bucket = onchain.get(contract.id) ?? { names: new Set<string>(), symbols: new Set<string>(), notes: [], status: contract.status, symbol: contract.symbol };
    if (textOrNull(check.onchain_name)) bucket.names.add(check.onchain_name.trim());
    if (textOrNull(check.onchain_symbol)) bucket.symbols.add(check.onchain_symbol.trim());
    if (textOrNull(check.name_note)) bucket.notes.push(check.name_note.trim());
    onchain.set(contract.id, bucket);
    if (!check.checked_at) continue;

    const rangoBlank = [check.rango_supported, check.rango_route, check.rango_error].every((value) => !value.trim());
    if (!rangoBlank) {
      let hasMarket: boolean | null = null;
      if (check.rango_supported === "yes") hasMarket = true;
      else if (check.rango_supported === "no") hasMarket = false;
      else if (check.rango_supported.trim()) {
        reviews.push({ kind: "dex_unparsed", subjectTable: "dex_check", payload: { field: "rango_supported", check }, detail: "not yes/no/blank" });
      }
      const routeFound = check.rango_route.trim() ? true : hasMarket != null && !check.rango_error.trim() ? false : null;
      await insertDex(client, {
        contractId: contract.id,
        sourceId: sourceByCode.get("rango") ?? 0,
        checkedAt: check.checked_at,
        hasMarket,
        routeFound,
        error: textOrNull(check.rango_error),
      });
    }

    const kyberBlank = [check.kyber_route, check.kyber_impact, check.kyber_dexes, check.kyber_error].every((value) => !value.trim());
    if (!kyberBlank) {
      const routeFound = check.kyber_route.trim() ? true : !check.kyber_error.trim() ? false : null;
      let impact: number | null = null;
      if (check.kyber_impact.trim()) {
        const number = finiteNumber(check.kyber_impact);
        if (number == null) {
          reviews.push({ kind: "dex_unparsed", subjectTable: "dex_check", payload: { field: "kyber_impact", check }, detail: "not a finite number" });
        } else impact = number;
      }
      const names = check.kyber_dexes.split("|").map((part) => part.trim()).filter(Boolean);
      await insertDex(client, {
        contractId: contract.id,
        sourceId: sourceByCode.get("kyberswap") ?? 0,
        checkedAt: check.checked_at,
        routeFound,
        impact,
        dexNames: names.length ? names : null,
        error: textOrNull(check.kyber_error),
      });
    }

    const dexBlank = [check.dex_pairs, check.dex_top_url, check.dex_top_dex, check.dex_liquidity, check.dex_volume, check.dex_created, check.dex_error].every((value) => !value.trim()) && !check.dex_capped;
    if (!dexBlank) {
      let pairCount: number | null = null;
      let hasMarket: boolean | null = null;
      if (check.dex_pairs.trim()) {
        if (!/^\d+$/.test(check.dex_pairs.trim())) {
          reviews.push({ kind: "dex_unparsed", subjectTable: "dex_check", payload: { field: "dex_pairs", check }, detail: "not an integer >= 0" });
        } else {
          pairCount = Number(check.dex_pairs.trim());
          hasMarket = pairCount > 0;
        }
      }
      const liquidity = numericField(check.dex_liquidity, "dex_liquidity", check, reviews);
      const volume = numericField(check.dex_volume, "dex_volume", check, reviews);
      const created = parseCreated(check.dex_created);
      if (created.bad) {
        reviews.push({ kind: "dex_unparsed", subjectTable: "dex_check", payload: { field: "dex_created", check }, detail: "unparseable timestamp" });
      }
      await insertDex(client, {
        contractId: contract.id,
        sourceId: sourceByCode.get("dexscreener") ?? 0,
        checkedAt: check.checked_at,
        hasMarket,
        pairCount,
        liquidity,
        volume,
        topUrl: textOrNull(check.dex_top_url),
        topDex: textOrNull(check.dex_top_dex),
        createdAt: created.bad ? null : created.at,
        capped: check.dex_capped,
        error: textOrNull(check.dex_error),
      });
    }
  }

  const ids: string[] = [];
  const names: Array<string | null> = [];
  const symbols: Array<string | null> = [];
  const statuses: string[] = [];
  const notes: Array<string | null> = [];
  for (const [id, bucket] of onchain) {
    const nameList = [...bucket.names];
    const symbolList = [...bucket.symbols];
    const note = [...bucket.notes];
    if (nameList.length > 1) note.push(`onchain names disagree: ${nameList.join(" | ")}`);
    if (symbolList.length > 1) note.push(`onchain symbols disagree: ${symbolList.join(" | ")}`);
    const mismatched = symbolList.filter((symbol) => !symbolsMatch(symbol, bucket.symbol));
    let status = bucket.status;
    if (mismatched.length && status === "ambiguous") note.push(`symbol mismatch: ${mismatched.join(" | ")} vs ${bucket.symbol}`);
    else if (mismatched.length) status = "symbol_mismatch";
    ids.push(id);
    names.push(nameList.length === 1 ? nameList[0] ?? null : null);
    symbols.push(symbolList.length === 1 ? symbolList[0] ?? null : null);
    statuses.push(status);
    notes.push(note.length ? note.join("\n") : null);
  }
  if (ids.length) {
    await client.query(
      `UPDATE v3.asset_contract c
       SET onchain_name = row.name,
           onchain_symbol = row.symbol,
           status = row.status::v3.contract_status,
           status_note = NULLIF(concat_ws(E'\\n', c.status_note, row.note), ''),
           updated_at = now()
       FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[])
         AS row(id, name, symbol, status, note)
       WHERE c.id = row.id`,
      [ids, names, symbols, statuses, notes],
    );
  }
}

function numericField(value: string, field: string, check: CheckRow, reviews: Review[]): number | null {
  if (!value.trim()) return null;
  const number = finiteNumber(value);
  if (number == null || number < 0) {
    reviews.push({ kind: "dex_unparsed", subjectTable: "dex_check", payload: { field, check }, detail: "not a finite number >= 0" });
    return null;
  }
  return number;
}

async function insertDex(
  client: PoolClient,
  row: {
    contractId: string;
    sourceId: number;
    checkedAt: Date;
    hasMarket?: boolean | null;
    routeFound?: boolean | null;
    impact?: number | null;
    pairCount?: number | null;
    liquidity?: number | null;
    volume?: number | null;
    topUrl?: string | null;
    topDex?: string | null;
    dexNames?: string[] | null;
    createdAt?: Date | null;
    capped?: boolean;
    error?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO v3.dex_check (
       asset_contract_id, data_source_id, checked_at, has_market, route_found, price_impact_1k_pct,
       pair_count, liquidity_usd, volume_24h_usd, top_pair_url, top_dex, dex_names, pair_created_at,
       results_capped, error, run_id
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NULL
     )`,
    [
      row.contractId,
      row.sourceId,
      row.checkedAt,
      row.hasMarket ?? null,
      row.routeFound ?? null,
      row.impact ?? null,
      row.pairCount ?? null,
      row.liquidity ?? null,
      row.volume ?? null,
      row.topUrl ?? null,
      row.topDex ?? null,
      row.dexNames ?? null,
      row.createdAt ?? null,
      row.capped ?? false,
      row.error ?? null,
    ],
  );
}

async function loadLogos(client: PoolClient, assets: Map<string, AssetRef>, reviews: Review[]): Promise<void> {
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'logo_symbol', 'logo', jsonb_build_object('canonical', canonical, 'symbol', symbol),
           'logo symbol differs from the asset symbol'
    FROM public.logo_assets
    WHERE upper(symbol) IS DISTINCT FROM upper(canonical)
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'logo_status', 'logo', to_jsonb(l), 'status is not found, missing, or ambiguous'
    FROM public.logo_assets l
    WHERE l.status NOT IN ('found', 'missing', 'ambiguous')
  `);
  await client.query(`
    INSERT INTO v3.logo_file (asset_id, variant, sha256, content, data_source_id, source_url, source, fetched_at)
    SELECT DISTINCT ON (sa.asset_id, encode(sha256(l.png), 'hex'))
      sa.asset_id, 'png', encode(sha256(l.png), 'hex'), l.png,
      CASE
        WHEN l.source_url ILIKE '%trustwallet%' THEN (SELECT id FROM v3.data_source WHERE code = 'trustwallet')
        WHEN l.source_url ILIKE '%bnbstatic%' OR l.source_url ILIKE '%binance%' THEN (SELECT id FROM v3.data_source WHERE code = 'binance')
        ELSE NULL
      END,
      NULLIF(l.source_url, ''),
      CASE
        WHEN l.contract_address ~* '^invalid-' THEN NULL
        WHEN btrim(l.contract_address) = '' AND btrim(l.chain) = '' THEN NULL
        ELSE NULLIF(btrim(l.chain) || ':' || btrim(l.contract_address), ':')
      END,
      l.fetched_at
    FROM public.logo_assets l
    JOIN symbol_asset sa ON sa.symbol = l.canonical
    WHERE l.png IS NOT NULL AND l.status IN ('found', 'missing', 'ambiguous')
    ORDER BY sa.asset_id, encode(sha256(l.png), 'hex'), (l.canonical = sa.asset_symbol) DESC
  `);
  await client.query(`
    INSERT INTO v3.logo_file (asset_id, variant, sha256, content, data_source_id, source_url, source, fetched_at)
    SELECT DISTINCT ON (sa.asset_id, encode(sha256(convert_to(l.svg, 'UTF8')), 'hex'))
      sa.asset_id, 'svg', encode(sha256(convert_to(l.svg, 'UTF8')), 'hex'), convert_to(l.svg, 'UTF8'),
      CASE
        WHEN l.source_url ILIKE '%trustwallet%' THEN (SELECT id FROM v3.data_source WHERE code = 'trustwallet')
        WHEN l.source_url ILIKE '%bnbstatic%' OR l.source_url ILIKE '%binance%' THEN (SELECT id FROM v3.data_source WHERE code = 'binance')
        ELSE NULL
      END,
      NULLIF(l.source_url, ''),
      CASE
        WHEN l.contract_address ~* '^invalid-' THEN NULL
        WHEN btrim(l.contract_address) = '' AND btrim(l.chain) = '' THEN NULL
        ELSE NULLIF(btrim(l.chain) || ':' || btrim(l.contract_address), ':')
      END,
      l.fetched_at
    FROM public.logo_assets l
    JOIN symbol_asset sa ON sa.symbol = l.canonical
    WHERE l.svg IS NOT NULL AND l.svg <> '' AND l.status IN ('found', 'missing', 'ambiguous')
    ORDER BY sa.asset_id, encode(sha256(convert_to(l.svg, 'UTF8')), 'hex'), (l.canonical = sa.asset_symbol) DESC
  `);
  await client.query(`
    INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, on_cdn, checked_at)
    SELECT DISTINCT ON (f.asset_id, f.variant)
      f.asset_id, f.variant, l.status::v3.logo_status, f.id, false, l.fetched_at
    FROM v3.logo_file f
    JOIN symbol_asset sa ON sa.asset_id = f.asset_id
    JOIN public.logo_assets l ON l.canonical = sa.symbol AND (
      (f.variant = 'png' AND l.png IS NOT NULL) OR (f.variant = 'svg' AND l.svg IS NOT NULL AND l.svg <> '')
    )
    ORDER BY f.asset_id, f.variant, (l.canonical = sa.asset_symbol) DESC, f.id
  `);
  await client.query(`
    INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, on_cdn, checked_at)
    SELECT DISTINCT ON (sa.asset_id, v.variant)
      sa.asset_id, v.variant, l.status::v3.logo_status, NULL, false, l.fetched_at
    FROM public.logo_assets l
    JOIN symbol_asset sa ON sa.symbol = l.canonical
    CROSS JOIN (VALUES ('png'::v3.logo_variant), ('svg'::v3.logo_variant)) AS v(variant)
    WHERE l.status IN ('missing', 'ambiguous')
      AND l.png IS NULL
      AND (l.svg IS NULL OR l.svg = '')
      AND NOT EXISTS (
        SELECT 1 FROM v3.logo g WHERE g.asset_id = sa.asset_id AND g.variant = v.variant
      )
    ORDER BY sa.asset_id, v.variant, (l.canonical = sa.asset_symbol) DESC
  `);

  const pointers = new Map<string, { assetId: string; variant: string; hasFile: boolean; cdn: string | null }>();
  const existing = await client.query<{ asset_id: string; variant: string; has_file: boolean; cdn_path: string | null }>(
    "SELECT asset_id::text, variant::text, logo_file_id IS NOT NULL AS has_file, cdn_path FROM v3.logo",
  );
  for (const row of existing.rows) {
    pointers.set(`${row.asset_id}\0${row.variant}`, { assetId: row.asset_id, variant: row.variant, hasFile: row.has_file, cdn: row.cdn_path });
  }
  const symbols = new Set(assets.keys());
  type CdnJob = { symbol: string; variant: "png" | "svg" | "png_black"; path: string; multiplier: boolean };
  const jobs: CdnJob[] = [];
  let cdnUntracked = 0;
  for (const file of cdnInventory().values()) {
    const upper = file.symbol.trim().toUpperCase();
    const base = prefixBase(file.symbol);
    let target: string | null = null;
    let multiplier = false;
    if (symbols.has(upper)) target = upper;
    else if (base && symbols.has(base)) {
      target = base;
      multiplier = true;
    } else {
      cdnUntracked += 1;
      continue;
    }
    const paths: Array<{ variant: "png" | "svg" | "png_black"; path: string }> = [];
    if (file.pngPath) paths.push({ variant: "png", path: file.pngPath });
    if (file.svgPath) paths.push({ variant: "svg", path: file.svgPath });
    if (file.blackVariant) paths.push({ variant: "png_black", path: file.blackVariant });
    for (const path of paths) jobs.push({ symbol: target, variant: path.variant, path: path.path, multiplier });
  }
  jobs.sort((left, right) => Number(left.multiplier) - Number(right.multiplier));
  const updates: Array<{ assetId: string; variant: string; path: string }> = [];
  const inserts: Array<{ assetId: string; variant: string; path: string }> = [];
  for (const job of jobs) {
    const asset = assets.get(job.symbol);
    if (!asset) continue;
    const key = `${asset.id}\0${job.variant}`;
    const pointer = pointers.get(key);
    if (pointer) {
      if (job.multiplier && pointer.cdn) continue;
      if (pointer.hasFile && !job.multiplier) {
        reviews.push({
          kind: "logo_cdn_mismatch",
          subjectTable: "logo",
          payload: { symbol: job.symbol, variant: job.variant, cdnPath: job.path },
          detail: "CDN path and stored bytes were not compared",
        });
      }
      pointer.cdn = job.path;
      updates.push({ assetId: asset.id, variant: job.variant, path: job.path });
      continue;
    }
    pointers.set(key, { assetId: asset.id, variant: job.variant, hasFile: false, cdn: job.path });
    inserts.push({ assetId: asset.id, variant: job.variant, path: job.path });
  }
  if (updates.length) {
    await client.query(
      `UPDATE v3.logo l
       SET cdn_path = row.path, on_cdn = true
       FROM unnest($1::bigint[], $2::text[], $3::text[]) AS row(asset_id, variant, path)
       WHERE l.asset_id = row.asset_id AND l.variant::text = row.variant`,
      [updates.map((row) => row.assetId), updates.map((row) => row.variant), updates.map((row) => row.path)],
    );
  }
  if (inserts.length) {
    await client.query(
      `INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, cdn_path, on_cdn, checked_at)
       SELECT asset_id, variant::v3.logo_variant, 'found', NULL, path, true, now()
       FROM unnest($1::bigint[], $2::text[], $3::text[]) AS row(asset_id, variant, path)`,
      [inserts.map((row) => row.assetId), inserts.map((row) => row.variant), inserts.map((row) => row.path)],
    );
  }
  console.log(`[v3] cdn stems with no asset, skipped: ${cdnUntracked}`);
}

async function loadListings(client: PoolClient): Promise<void> {
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT kind, 'listing', jsonb_build_object(
      'exchange', i.exchange, 'market', i.market, 'symbol', i.symbol,
      'base', i.base, 'canonical', i.canonical, 'quote', i.quote
    ), NULL
    FROM (
      SELECT i.*,
        CASE
          WHEN e.id IS NULL THEN 'unknown_exchange'
          WHEN m.id IS NULL THEN 'unknown_market'
          WHEN btrim(i.quote) = '' THEN 'empty_quote'
          WHEN p.block_kind IS NOT NULL THEN p.block_kind
          ELSE NULL
        END AS kind
      FROM public.instruments i
      LEFT JOIN v3.exchange e ON e.name = i.exchange
      LEFT JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
      LEFT JOIN ticker_plan p ON p.exchange = i.exchange AND p.base = i.base
    ) i
    WHERE kind IS NOT NULL
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'ticker_case_variant', 'exchange_ticker', jsonb_build_object(
      'exchange', i.exchange, 'base', i.base, 'canonical', i.canonical, 'symbol', i.symbol
    ), 'case variants were not folded'
    FROM public.instruments i
    JOIN ticker_plan p ON p.exchange = i.exchange AND p.base = i.base
    JOIN v3.exchange e ON e.name = i.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
    WHERE p.case_variant AND p.block_kind IS NULL AND btrim(i.quote) <> ''
  `);
  await client.query(`
    INSERT INTO v3.listing (
      exchange_id, market_id, exchange_ticker_id, quote_ticker, symbol,
      listed_on, listed_on_origin, first_seen_on, last_seen_on,
      status, delisted_on, delisted_origin, max_leverage
    )
    WITH scoped AS (
      SELECT i.*, e.id AS exchange_id, m.id AS market_id, t.id AS exchange_ticker_id
      FROM public.instruments i
      JOIN v3.exchange e ON e.name = i.exchange
      JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
      JOIN ticker_plan p ON p.exchange = i.exchange AND p.base = i.base AND p.block_kind IS NULL
      JOIN v3.exchange_ticker t ON t.exchange_id = e.id AND t.ticker = i.base
      WHERE btrim(i.quote) <> ''
    ),
    blended AS (
      SELECT scoped.*,
        CASE WHEN presence.base IS NULL THEN scoped.first_seen ELSE LEAST(scoped.first_seen, presence.first_seen) END AS first_seen_on,
        CASE WHEN presence.base IS NULL THEN scoped.last_seen ELSE GREATEST(scoped.last_seen, presence.last_seen) END AS last_seen_on,
        CASE
          WHEN presence.base IS NULL THEN scoped.exchange_listing_date
          ELSE COALESCE(LEAST(scoped.exchange_listing_date, presence.exchange_listing_date), scoped.exchange_listing_date, presence.exchange_listing_date)
        END AS exchange_date
      FROM scoped
      LEFT JOIN public.presence presence
        ON presence.exchange = scoped.exchange
       AND presence.market = scoped.market
       AND presence.base = scoped.base
       AND presence.canonical = scoped.canonical
    ),
    ready AS (
      SELECT blended.*, MAX(last_seen_on) OVER (PARTITION BY market_id) AS market_max
      FROM blended
    ),
    final AS (
      SELECT ready.*,
        CASE
          WHEN ready.last_seen_on = ready.market_max THEN NULL
          ELSE COALESCE(
            (SELECT MIN(other.last_seen_on) FROM blended other
             WHERE other.market_id = ready.market_id AND other.last_seen_on > ready.last_seen_on),
            ready.last_seen_on + 1
          )
        END AS delisted_on
      FROM ready
    )
    SELECT exchange_id, market_id, exchange_ticker_id, quote, symbol,
      listed_on, origin, first_seen_on, last_seen_on,
      CASE WHEN delisted_on IS NULL THEN 'active' ELSE 'delisted' END::v3.listing_status,
      delisted_on,
      CASE WHEN delisted_on IS NULL THEN NULL ELSE 'disappeared' END::v3.delist_origin,
      CASE WHEN max_leverage > 0 THEN max_leverage::numeric ELSE NULL END
    FROM final
    CROSS JOIN LATERAL (
      SELECT
        CASE WHEN exchange_date IS NOT NULL THEN exchange_date ELSE first_seen_on END AS listed_on,
        CASE WHEN exchange_date IS NOT NULL THEN 'exchange' ELSE 'first_seen' END::v3.date_origin AS origin
    ) dates
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'nonpositive_leverage', 'listing', jsonb_build_object('exchange', i.exchange, 'market', i.market, 'symbol', i.symbol, 'max_leverage', i.max_leverage),
           'stored null'
    FROM public.instruments i
    JOIN v3.exchange e ON e.name = i.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = i.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = i.symbol
    WHERE i.max_leverage <= 0
  `);
  await client.query(`
    INSERT INTO v3.listing_daily (listing_id, day, volume_quote, volume_usd, run_id)
    SELECT l.id, s.snapshot_date,
      CASE WHEN s.volume_quote IS NULL OR s.volume_quote < 0 THEN NULL ELSE s.volume_quote::numeric END,
      CASE WHEN s.volume_usd IS NULL OR s.volume_usd < 0 THEN NULL ELSE s.volume_usd::numeric END,
      (
        SELECT r.id FROM v3.run r
        WHERE r.job = 'listings' AND r.started_at = s.fetched_at
          AND (SELECT COUNT(*) FROM v3.run same WHERE same.job = 'listings' AND same.started_at = s.fetched_at) = 1
      )
    FROM public.snapshots s
    JOIN v3.exchange e ON e.name = s.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = s.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = s.symbol
  `);
  await client.query(`
    INSERT INTO v3.listing_daily (listing_id, day, volume_quote, volume_usd, run_id)
    SELECT l.id, l.last_seen_on,
      CASE WHEN i.volume_quote IS NULL OR i.volume_quote < 0 THEN NULL ELSE i.volume_quote::numeric END,
      CASE WHEN i.volume_usd IS NULL OR i.volume_usd < 0 THEN NULL ELSE i.volume_usd::numeric END,
      NULL
    FROM v3.listing l
    JOIN v3.market m ON m.id = l.market_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN public.instruments i ON i.exchange = e.name AND i.market = m.type::text AND i.symbol = l.symbol
    WHERE NOT EXISTS (
      SELECT 1 FROM v3.listing_daily d WHERE d.listing_id = l.id AND d.day = l.last_seen_on
    )
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
    SELECT 'negative_volume', 'listing_daily', l.id,
      jsonb_build_object('exchange', s.exchange, 'market', s.market, 'symbol', s.symbol, 'day', s.snapshot_date, 'volume_quote', s.volume_quote, 'volume_usd', s.volume_usd),
      'negative volume stored null'
    FROM public.snapshots s
    JOIN v3.exchange e ON e.name = s.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = s.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = s.symbol
    WHERE s.volume_quote < 0 OR s.volume_usd < 0
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail, status, resolution, resolved_at)
    SELECT 'snapshot_disagrees', 'listing_daily', l.id,
      jsonb_build_object(
        'exchange', s.exchange, 'market', s.market, 'symbol', s.symbol, 'day', s.snapshot_date,
        'snapshot_canonical', s.canonical, 'asset_symbol', a.symbol,
        'snapshot_base', s.base, 'ticker', t.ticker,
        'snapshot_quote', s.quote, 'quote', l.quote_ticker
      ),
      CASE WHEN s.exchange = 'Bitunix' AND s.market = 'futures' AND s.snapshot_date = DATE '2026-10-09'
        THEN '2026-10-09 Bitunix futures parse truncated the base and recorded USDC as USDT; the instrument parse is kept'
        ELSE 'canonical, base, or quote disagrees; listing_date is not compared'
      END,
      CASE WHEN s.exchange = 'Bitunix' AND s.market = 'futures' AND s.snapshot_date = DATE '2026-10-09' THEN 'resolved' ELSE 'open' END::v3.review_status,
      CASE WHEN s.exchange = 'Bitunix' AND s.market = 'futures' AND s.snapshot_date = DATE '2026-10-09'
        THEN 'instrument parse kept over the truncated snapshot' ELSE NULL END,
      CASE WHEN s.exchange = 'Bitunix' AND s.market = 'futures' AND s.snapshot_date = DATE '2026-10-09' THEN now() ELSE NULL END
    FROM public.snapshots s
    JOIN v3.exchange e ON e.name = s.exchange
    JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = s.market
    JOIN v3.listing l ON l.market_id = m.id AND l.symbol = s.symbol
    JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
    JOIN v3.asset a ON a.id = t.asset_id
    LEFT JOIN symbol_asset sa ON sa.symbol = s.canonical
    WHERE sa.asset_id IS DISTINCT FROM a.id
       OR s.base IS DISTINCT FROM t.ticker
       OR s.quote IS DISTINCT FROM l.quote_ticker
  `);
  const repaired = await client.query<{ n: string }>(`
    WITH candidate AS (
      SELECT s.exchange, s.market, s.symbol AS snapshot_symbol, s.snapshot_date, s.volume_quote, s.volume_usd, s.fetched_at,
             s.canonical AS snapshot_canonical, s.base AS snapshot_base, s.quote AS snapshot_quote,
             i.symbol AS repaired_symbol, i.base AS repaired_base, i.quote AS repaired_quote, i.canonical AS repaired_canonical
      FROM public.snapshots s
      JOIN public.instruments i
        ON i.exchange = s.exchange AND i.market = s.market
       AND i.symbol LIKE s.symbol || '%'
       AND i.symbol <> s.symbol
       AND length(s.symbol) BETWEEN 4 AND 12
      WHERE s.exchange = 'Bitunix' AND s.market = 'futures' AND s.snapshot_date = DATE '2026-10-09'
        AND NOT EXISTS (
          SELECT 1 FROM v3.listing l
          JOIN v3.market m ON m.id = l.market_id
          JOIN v3.exchange e ON e.id = l.exchange_id
          WHERE e.name = s.exchange AND m.type::text = s.market AND l.symbol = s.symbol
        )
    ),
    unique_match AS (
      SELECT DISTINCT ON (c.exchange, c.market, c.snapshot_symbol, c.snapshot_date) c.*
      FROM candidate c
      WHERE (
        SELECT COUNT(DISTINCT other.repaired_symbol) FROM candidate other
        WHERE other.exchange = c.exchange AND other.market = c.market AND other.snapshot_symbol = c.snapshot_symbol
          AND other.snapshot_date = c.snapshot_date
      ) = 1
      ORDER BY c.exchange, c.market, c.snapshot_symbol, c.snapshot_date, c.repaired_symbol
    ),
    inserted AS (
      INSERT INTO v3.listing_daily (listing_id, day, volume_quote, volume_usd, run_id)
      SELECT l.id, u.snapshot_date,
        CASE WHEN u.volume_quote IS NULL OR u.volume_quote < 0 THEN NULL ELSE u.volume_quote::numeric END,
        CASE WHEN u.volume_usd IS NULL OR u.volume_usd < 0 THEN NULL ELSE u.volume_usd::numeric END,
        (
          SELECT r.id FROM v3.run r
          WHERE r.job = 'listings' AND r.started_at = u.fetched_at
            AND (SELECT COUNT(*) FROM v3.run same WHERE same.job = 'listings' AND same.started_at = u.fetched_at) = 1
        )
      FROM unique_match u
      JOIN v3.exchange e ON e.name = u.exchange
      JOIN v3.market m ON m.exchange_id = e.id AND m.type::text = u.market
      JOIN v3.listing l ON l.market_id = m.id AND l.symbol = u.repaired_symbol
      WHERE NOT EXISTS (
        SELECT 1 FROM v3.listing_daily d WHERE d.listing_id = l.id AND d.day = u.snapshot_date
      )
      RETURNING 1
    )
    INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
    SELECT 'snapshot_disagrees', 'listing_daily',
      jsonb_build_object(
        'exchange', u.exchange, 'market', u.market, 'symbol', u.snapshot_symbol, 'day', u.snapshot_date,
        'repaired_symbol', u.repaired_symbol, 'snapshot_base', u.snapshot_base, 'repaired_base', u.repaired_base,
        'snapshot_quote', u.snapshot_quote, 'repaired_quote', u.repaired_quote
      ),
      '2026-10-09 Bitunix futures parse truncated the symbol; volume kept on the instrument listing',
      'resolved', 'instrument parse kept over the truncated snapshot', now()
    FROM unique_match u
    RETURNING 1
  `);
  console.log(`[v3] Bitunix 2026-10-09 snapshot rows repaired: ${repaired.rowCount ?? repaired.rows.length}`);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
    SELECT 'orphan_presence', 'listing', to_jsonb(p),
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures'
        THEN '2026-10-09 Bitunix futures parse truncated the base; the instrument row is kept'
        ELSE 'no instrument for this exchange, market, and base'
      END,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN 'resolved' ELSE 'open' END::v3.review_status,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN 'instrument parse kept' ELSE NULL END,
      CASE WHEN p.exchange = 'Bitunix' AND p.market = 'futures' THEN now() ELSE NULL END
    FROM public.presence p
    WHERE NOT EXISTS (
      SELECT 1 FROM public.instruments i
      WHERE i.exchange = p.exchange AND i.market = p.market AND i.base = p.base
    )
  `);
  await applyNobitexListingDates(client);
}

export async function applyNobitexListingDates(client: PoolClient): Promise<void> {
  const reg = await client.query<{ name: string | null }>("SELECT to_regclass('public.nobitex_content')::text AS name");
  if (!reg.rows[0]?.name) return;
  const count = await client.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM public.nobitex_content");
  if (Number(count.rows[0]?.n ?? 0) === 0) return;
  const updated = await client.query(
    `WITH content AS (
       SELECT upper(symbol) AS ticker,
         (listing_at AT TIME ZONE 'Asia/Tehran')::date AS listed_on
       FROM public.nobitex_content
       WHERE listing_at IS NOT NULL AND lower(symbol) <> 'rls'
     )
     UPDATE v3.listing l
     SET listed_on = content.listed_on,
         listed_on_origin = 'exchange_api',
         updated_at = now()
     FROM content, v3.exchange e, v3.exchange_ticker t
     WHERE e.code = 'nobitex'
       AND l.exchange_id = e.id
       AND t.id = l.exchange_ticker_id
       AND t.exchange_id = e.id
       AND content.ticker = upper(t.ticker)
       AND (
         l.listed_on IS NULL
         OR content.listed_on < l.listed_on
         OR (l.listed_on_origin = 'first_seen' AND content.listed_on <= l.first_seen_on)
       )`,
  );
  const later = await client.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n
     FROM v3.listing l
     JOIN v3.exchange e ON e.id = l.exchange_id AND e.code = 'nobitex'
     JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
     JOIN public.nobitex_content c ON upper(c.symbol) = upper(t.ticker)
     WHERE c.listing_at IS NOT NULL
       AND (c.listing_at AT TIME ZONE 'Asia/Tehran')::date > l.first_seen_on
       AND l.listed_on_origin IS DISTINCT FROM 'exchange_api'`,
  );
  console.log(
    `[v3] nobitex listing dates from content: ${updated.rowCount ?? 0}; later than first-seen, left unchanged: ${later.rows[0]?.n ?? "0"}`,
  );
}

async function loadAnnouncements(client: PoolClient): Promise<void> {
  await client.query(`
    WITH prepared AS (
      SELECT a.*,
        e.id AS exchange_id,
        CASE a.category
          WHEN 'market_change' THEN 'market_condition'
          WHEN 'delisting' THEN 'delisting'
          WHEN 'rebrand' THEN 'rebrand'
          WHEN 'other' THEN 'other'
          WHEN 'listing' THEN 'listing'
          ELSE NULL
        END AS category_v3,
        CASE
          WHEN a.language IN ('en', 'fa') THEN a.language
          WHEN a.language IS NULL AND a.title ~ '[\\u0600-\\u06FF]' THEN 'fa'
          WHEN a.language IS NULL THEN 'en'
          ELSE NULL
        END AS language_v3
      FROM public.announcements a
      LEFT JOIN v3.exchange e ON e.name = a.exchange
    ),
    ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY source_url ORDER BY id) AS rn
      FROM prepared
      WHERE exchange_id IS NOT NULL AND category_v3 IS NOT NULL AND language_v3 IS NOT NULL
    )
    INSERT INTO v3.announcement (
      id, exchange_id, url, title, language, category, subcategory, excerpt, published_at, fetched_at
    )
    OVERRIDING SYSTEM VALUE
    SELECT id, exchange_id, source_url, title, language_v3, category_v3::v3.ann_category,
           subcategory, raw_excerpt, published_at, fetched_at
    FROM ranked
    WHERE rn = 1
  `);
  await client.query(`
    SELECT setval(
      pg_get_serial_sequence('v3.announcement', 'id'),
      COALESCE((SELECT MAX(id) FROM v3.announcement), 1),
      (SELECT MAX(id) FROM v3.announcement) IS NOT NULL
    )
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT
      CASE
        WHEN e.id IS NULL THEN 'unknown_exchange'
        WHEN a.category NOT IN ('delisting', 'rebrand', 'other', 'market_change', 'listing') THEN 'announcement_category'
        WHEN a.language IS NOT NULL AND a.language NOT IN ('en', 'fa') THEN 'announcement_language'
        ELSE 'duplicate_announcement_url'
      END,
      'announcement',
      jsonb_build_object('announcement', to_jsonb(a), 'tokens', (
        SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
        FROM public.announcement_tokens t WHERE t.announcement_id = a.id
      )),
      NULL
    FROM public.announcements a
    LEFT JOIN v3.exchange e ON e.name = a.exchange
    WHERE NOT EXISTS (SELECT 1 FROM v3.announcement n WHERE n.id = a.id)
  `);
  await client.query(`
    INSERT INTO v3.announcement_asset (announcement_id, asset_id, market_type, matched_text, confidence)
    SELECT DISTINCT ON (t.announcement_id, sa.asset_id)
      t.announcement_id, sa.asset_id,
      CASE WHEN t.market IN ('spot', 'futures', 'margin') THEN t.market::v3.market_type ELSE NULL END,
      t.symbol_as_written,
      t.match_confidence::v3.match_confidence
    FROM public.announcement_tokens t
    JOIN v3.announcement n ON n.id = t.announcement_id
    JOIN symbol_asset sa ON sa.symbol = t.canonical
    WHERE t.match_confidence IN ('high', 'medium')
    ORDER BY t.announcement_id, sa.asset_id,
      CASE t.match_confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
      t.symbol_as_written
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'announcement_market', 'announcement_asset', to_jsonb(t), 'market stored null'
    FROM public.announcement_tokens t
    JOIN v3.announcement n ON n.id = t.announcement_id
    WHERE t.market IS NOT NULL AND t.market NOT IN ('spot', 'futures', 'margin')
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'announcement_confidence', 'announcement_asset', to_jsonb(t), 'link skipped'
    FROM public.announcement_tokens t
    JOIN v3.announcement n ON n.id = t.announcement_id
    WHERE t.match_confidence NOT IN ('high', 'medium')
  `);
}

export async function preferDelistings(client: PoolClient, options?: { summary?: boolean }): Promise<void> {
  await client.query(`
    WITH asset_markets AS (
      SELECT t.asset_id, l.exchange_id, COUNT(DISTINCT m.type) AS market_types
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      GROUP BY t.asset_id, l.exchange_id
    ),
    scoped AS (
      SELECT l.id AS listing_id, l.status, l.last_seen_on, a.id AS announcement_id, a.published_at,
        ROW_NUMBER() OVER (PARTITION BY l.id ORDER BY a.published_at, a.id) AS rn
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      JOIN v3.announcement a ON a.exchange_id = l.exchange_id AND a.category = 'delisting'
      JOIN v3.announcement_asset aa ON aa.announcement_id = a.id AND aa.asset_id = t.asset_id
      JOIN asset_markets am ON am.asset_id = t.asset_id AND am.exchange_id = l.exchange_id
      WHERE a.published_at IS NOT NULL
        AND (
          COALESCE(
            aa.market_type,
            CASE a.subcategory
              WHEN 'futures_delisting' THEN 'futures'::v3.market_type
              WHEN 'spot_delisting' THEN 'spot'::v3.market_type
              ELSE NULL
            END
          ) = m.type
          OR (
            aa.market_type IS NULL
            AND a.subcategory IS DISTINCT FROM 'futures_delisting'
            AND a.subcategory IS DISTINCT FROM 'spot_delisting'
            AND am.market_types = 1
          )
        )
    )
    UPDATE v3.listing l
    SET delist_announcement_id = s.announcement_id,
        delisted_origin = CASE WHEN l.status = 'delisted' THEN 'announcement' ELSE l.delisted_origin END,
        updated_at = now()
    FROM scoped s
    WHERE l.id = s.listing_id AND s.rn = 1
      AND (
        l.delist_announcement_id IS DISTINCT FROM s.announcement_id
        OR (l.status = 'delisted' AND l.delisted_origin IS DISTINCT FROM 'announcement')
      )
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
    SELECT 'delist_still_trading', 'listing', l.id,
      jsonb_build_object(
        'listing_id', l.id,
        'announcement_id', a.id,
        'exchange', e.name,
        'market', m.type,
        'symbol', l.symbol,
        'published_at', a.published_at,
        'last_seen_on', l.last_seen_on
      ),
      'pair was still trading more than 14 days after the delisting announcement'
    FROM v3.listing l
    JOIN v3.announcement a ON a.id = l.delist_announcement_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN v3.market m ON m.id = l.market_id
    WHERE l.status = 'active'
      AND l.last_seen_on > (a.published_at AT TIME ZONE 'UTC')::date + 14
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'delist_still_trading' AND r.subject_id = l.id AND r.status = 'open'
      )
  `);
  if (options?.summary === false) return;
  const summary = await client.query<{
    still: string;
    skipped: string;
    max_seen: string | null;
    max_snap: string | null;
  }>(`
    WITH asset_markets AS (
      SELECT t.asset_id, l.exchange_id, COUNT(DISTINCT m.type) AS market_types
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      GROUP BY t.asset_id, l.exchange_id
    ),
    skipped AS (
      SELECT DISTINCT l.id
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      JOIN v3.announcement a ON a.exchange_id = l.exchange_id AND a.category = 'delisting'
      JOIN v3.announcement_asset aa ON aa.announcement_id = a.id AND aa.asset_id = t.asset_id
      JOIN asset_markets am ON am.asset_id = t.asset_id AND am.exchange_id = l.exchange_id
      WHERE a.published_at IS NOT NULL
        AND aa.market_type IS NULL
        AND a.subcategory IS DISTINCT FROM 'futures_delisting'
        AND a.subcategory IS DISTINCT FROM 'spot_delisting'
        AND am.market_types > 1
        AND l.delist_announcement_id IS DISTINCT FROM a.id
    )
    SELECT
      (SELECT COUNT(*) FROM v3.review_item WHERE kind = 'delist_still_trading')::text AS still,
      (SELECT COUNT(*) FROM skipped)::text AS skipped,
      (SELECT MAX(last_seen_on)::text FROM v3.listing WHERE status = 'active') AS max_seen,
      (SELECT MAX(snapshot_date)::text FROM public.snapshots) AS max_snap
  `);
  const row = summary.rows[0];
  console.log(
    `[v3] delist_still_trading: ${row?.still ?? "0"}; unscoped announcements not applied to multi-market assets: ${row?.skipped ?? "0"}`,
  );
  console.log(
    `[v3] still-trading uses listing.last_seen_on (later of instruments.last_seen and presence.last_seen). Active means that date is the market's latest. Latest active last_seen_on: ${row?.max_seen ?? "none"}. Latest snapshot date: ${row?.max_snap ?? "none"}.`,
  );
  const examples = await client.query<{
    exchange: string;
    market: string;
    symbol: string;
    title: string;
    published_at: Date;
    last_seen_on: Date;
  }>(`
    SELECT e.name AS exchange, m.type::text AS market, l.symbol, a.title, a.published_at, l.last_seen_on
    FROM v3.review_item r
    JOIN v3.listing l ON l.id = r.subject_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN v3.market m ON m.id = l.market_id
    JOIN v3.announcement a ON a.id = (r.payload->>'announcement_id')::bigint
    WHERE r.kind = 'delist_still_trading'
    ORDER BY a.published_at, l.id
    LIMIT 8
  `);
  for (const example of examples.rows) {
    const published = example.published_at instanceof Date ? example.published_at.toISOString().slice(0, 10) : String(example.published_at).slice(0, 10);
    const seen = example.last_seen_on instanceof Date ? example.last_seen_on.toISOString().slice(0, 10) : String(example.last_seen_on).slice(0, 10);
    console.log(`[v3] delist_still_trading example: ${example.exchange} ${example.market} ${example.symbol} announced ${published} last seen ${seen} — ${example.title}`);
  }
}

type NobitexNameBatch = {
  exchangeIds: number[];
  assetIds: string[];
  enNames: Array<string | null>;
  faNames: Array<string | null>;
  faSymbols: Array<string | null>;
  origins: string[];
  updated: Date[];
};

async function applyNobitexContent(
  client: PoolClient,
  assets: Map<string, AssetRef>,
  reviews: Review[],
  names: NobitexNameBatch,
  clashAssets: Set<string>,
  exchangeOnly: Set<string>,
  nobitexId: number,
): Promise<void> {
  const loaded = await client.query<{
    symbol: string;
    canonical: string;
    name: string;
    alt_symbol: string | null;
    fa_name: string;
    listing_at: Date | null;
    keywords: string | null;
    to_be_listed: boolean;
  }>(
    `SELECT symbol, canonical, name, alt_symbol, fa_name, listing_at, keywords, to_be_listed
     FROM public.nobitex_content`,
  );
  useNobitexNames(loaded.rows.map((row) => ({ symbol: row.symbol, enName: row.name, faName: row.fa_name })));
  console.log("[v3] nobitex fa_name stores the base project name; the 1k_/100k_/1m_/1b_ prefix stays on the ticker");

  type Ready = (typeof loaded.rows)[number] & { canonical: string };
  const ready: Ready[] = [];
  const quotes: string[] = [];
  const mismatches: string[] = [];
  const canonicalDrift: string[] = [];
  for (const row of loaded.rows) {
    const classified = classifyNobitexSymbol(row.symbol, row.alt_symbol);
    const canonical = nobitexCanonical(row.symbol, row.alt_symbol);
    if (canonical !== row.canonical) canonicalDrift.push(`${row.symbol}:${row.canonical}->${canonical}`);
    if (classified.kind === "quote") {
      quotes.push(`${row.symbol}->${classified.alt}`);
      continue;
    }
    if (classified.kind === "mismatch") mismatches.push(`${row.symbol} alt ${row.alt_symbol ?? ""}`);
    ready.push({ ...row, canonical });
  }

  const byCanonical = new Map<string, Ready[]>();
  for (const row of ready) {
    const list = byCanonical.get(row.canonical) ?? [];
    list.push(row);
    byCanonical.set(row.canonical, list);
  }

  const held = await client.query<{ id: string; ticker: string; asset_id: string; multiplier: string }>(
    `SELECT id::text, ticker, asset_id::text, multiplier::text
     FROM v3.exchange_ticker WHERE exchange_id = $1`,
    [nobitexId],
  );
  const tickers = new Map(held.rows.map((row) => [row.ticker.toUpperCase(), row]));
  let matched = 0;
  let created = 0;
  const createdSymbols: string[] = [];
  const multiplierUpdates: string[] = [];
  const nameByAsset = new Map<string, { signature: string; faName: string | null; enName: string | null }>();

  for (const canonical of [...byCanonical.keys()].sort()) {
    const list = byCanonical.get(canonical) ?? [];
    list.sort((left, right) => left.symbol.localeCompare(right.symbol));
    let asset = assets.get(canonical);
    if (asset) {
      matched += list.length;
    } else {
      const blocked = list.find((row) => {
        const heldTicker = tickers.get(row.symbol.toUpperCase());
        return heldTicker != null;
      });
      if (blocked) {
        for (const row of list) {
          reviews.push({
            kind: "symbol_only_match",
            subjectTable: "exchange_ticker",
            payload: row,
            detail: "Nobitex content ticker already belongs to another asset",
          });
        }
        continue;
      }
      const sample = list[0];
      if (!sample) continue;
      const english = list.map((row) => englishText(row.name)).find(Boolean) ?? "";
      const name = english || canonical;
      const inserted = await client.query<{ id: string }>(
        "INSERT INTO v3.asset (symbol, name) VALUES ($1, $2) RETURNING id::text",
        [canonical, name],
      );
      const id = inserted.rows[0]?.id;
      if (!id) continue;
      created += 1;
      for (const row of list) createdSymbols.push(row.symbol);
      asset = { id, name, symbol: canonical };
      assets.set(canonical, asset);
      exchangeOnly.add(id);
      await client.query(
        `INSERT INTO symbol_asset (symbol, asset_id, asset_symbol) VALUES ($1, $2, $3) ON CONFLICT (symbol) DO NOTHING`,
        [canonical, id, canonical],
      );
    }
    if (!asset) continue;

    const signatures = new Set(list.map((row) => JSON.stringify([normFa(nobitexDisplayFaName(row.fa_name)), row.name.trim()])));
    if (signatures.size > 1) {
      clashAssets.add(asset.id);
      nameByAsset.delete(asset.id);
      for (const row of list) {
        reviews.push({
          kind: "fa_name_clash",
          subjectTable: "exchange_asset_name",
          payload: row,
          detail: "Nobitex content names that fold onto one asset disagree",
        });
      }
    } else {
      const sample = list[0];
      const faName = sample ? textOrNull(nobitexDisplayFaName(sample.fa_name)) : null;
      const enName = sample ? textOrNull(sample.name) : null;
      const signature = [...signatures][0] ?? "";
      const previous = nameByAsset.get(asset.id);
      if (previous && previous.signature !== signature) {
        clashAssets.add(asset.id);
        nameByAsset.delete(asset.id);
        for (const row of list) {
          reviews.push({
            kind: "fa_name_clash",
            subjectTable: "exchange_asset_name",
            payload: row,
            detail: "Nobitex content names that fold onto one asset disagree",
          });
        }
      } else if (faName || enName) {
        nameByAsset.set(asset.id, { signature, faName, enName });
      }
    }

    for (const row of list) {
      const ticker = row.symbol.toUpperCase();
      const classified = classifyNobitexSymbol(row.symbol, row.alt_symbol);
      const factor = classified.kind === "multiplier"
        ? classified.factor
        : ticker === canonical.toUpperCase()
          ? 1
          : multiplierFor(ticker, canonical);
      const existing = tickers.get(ticker);
      if (existing && existing.asset_id !== asset.id) {
        reviews.push({
          kind: "symbol_only_match",
          subjectTable: "exchange_ticker",
          subjectId: existing.id,
          payload: row,
          detail: "Nobitex content ticker already belongs to another asset",
        });
        continue;
      }
      if (!existing) {
        if (factor == null) {
          reviews.push({
            kind: "symbol_only_match",
            subjectTable: "exchange_ticker",
            payload: row,
            detail: "no multiplier for a Nobitex content ticker",
          });
          continue;
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO v3.exchange_ticker (exchange_id, ticker, asset_id, multiplier)
           VALUES ($1, $2, $3, $4) RETURNING id::text`,
          [nobitexId, ticker, asset.id, factor],
        );
        const id = inserted.rows[0]?.id;
        if (id) tickers.set(ticker, { id, ticker, asset_id: asset.id, multiplier: String(factor) });
        continue;
      }
      if (classified.kind === "multiplier" && Number(existing.multiplier) !== classified.factor) {
        await client.query("UPDATE v3.exchange_ticker SET multiplier = $2 WHERE id = $1", [existing.id, classified.factor]);
        multiplierUpdates.push(`${existing.ticker} ${existing.multiplier} -> ${classified.factor}`);
        existing.multiplier = String(classified.factor);
      }
    }
  }

  const stamped = new Date();
  for (const [assetId, row] of nameByAsset) {
    if (clashAssets.has(assetId)) continue;
    names.exchangeIds.push(nobitexId);
    names.assetIds.push(assetId);
    names.enNames.push(row.enName);
    names.faNames.push(row.faName);
    names.faSymbols.push(null);
    names.origins.push("exchange");
    names.updated.push(stamped);
  }

  const gaps = await client.query<{
    symbol: string;
    canonical: string;
    name: string;
    fa_name: string;
    to_be_listed: boolean;
    listing_at: Date | null;
    ticker_id: string | null;
  }>(
    `SELECT c.symbol, c.canonical, c.name, c.fa_name, c.to_be_listed, c.listing_at, t.id::text AS ticker_id
     FROM public.nobitex_content c
     LEFT JOIN v3.exchange_ticker t ON t.exchange_id = $1 AND upper(t.ticker) = upper(c.symbol)
     WHERE lower(c.symbol) <> 'rls'
       AND NOT EXISTS (SELECT 1 FROM v3.listing l WHERE l.exchange_ticker_id = t.id)`,
    [nobitexId],
  );
  let toBeListed = 0;
  let convertOnly = 0;
  for (const row of gaps.rows) {
    if (row.to_be_listed) toBeListed += 1;
    else convertOnly += 1;
    reviews.push({
      kind: row.to_be_listed ? "to_be_listed" : "convert_only",
      subjectTable: "exchange_ticker",
      subjectId: row.ticker_id,
      payload: {
        symbol: row.symbol,
        canonical: row.canonical,
        name: row.name,
        fa_name: row.fa_name,
        to_be_listed: row.to_be_listed,
        listing_at: row.listing_at,
      },
      detail: row.to_be_listed
        ? "on the Nobitex content list, flagged toBeListed, with no Nobitex market"
        : "on the Nobitex content list with no Nobitex market",
    });
  }

  const keywordNotes: string[] = [];
  for (const row of ready) {
    if (!row.keywords) continue;
    const asset = assets.get(row.canonical);
    for (const part of row.keywords.split(",")) {
      const token = part.trim();
      if (!/^[A-Za-z0-9]{2,15}$/.test(token)) continue;
      const key = token.toUpperCase();
      if (key === row.canonical) continue;
      const other = assets.get(key);
      if (!other) continue;
      const same = asset != null && other.id === asset.id;
      keywordNotes.push(`${row.symbol}:${key}${same ? "=same asset" : ""}`);
    }
  }
  const faSeen = new Map<string, string[]>();
  for (const row of ready) {
    const fa = normFa(nobitexDisplayFaName(row.fa_name));
    if (!fa) continue;
    const list = faSeen.get(fa) ?? [];
    list.push(row.symbol);
    faSeen.set(fa, list);
  }
  const duplicateFa = [...faSeen.entries()].filter(([, symbols]) => symbols.length > 1).map(([fa, symbols]) => `${symbols.join("+")}=${fa}`);
  const absent = await client.query<{ base: string }>(
    `SELECT DISTINCT i.base
     FROM public.instruments i
     WHERE i.exchange = 'Nobitex'
       AND NOT EXISTS (SELECT 1 FROM public.nobitex_content c WHERE upper(c.symbol) = upper(i.base))
     ORDER BY 1`,
  );

  console.log(
    `[v3] nobitex content: ${loaded.rows.length} rows, ${matched} matched, ${created} new assets (${createdSymbols.join(", ") || "none"})`,
  );
  console.log(`[v3] nobitex no market: to_be_listed ${toBeListed}, convert_only ${convertOnly}`);
  console.log(`[v3] nobitex quote alias skipped: ${quotes.join(", ") || "none"}`);
  if (mismatches.length) console.log(`[v3] nobitex altSymbol mismatch: ${mismatches.join(", ")}`);
  if (canonicalDrift.length) console.log(`[v3] nobitex stored canonical differed: ${canonicalDrift.join(", ")}`);
  if (multiplierUpdates.length) console.log(`[v3] nobitex multiplier updated: ${multiplierUpdates.join(", ")}`);
  if (keywordNotes.length) console.log(`[v3] nobitex keyword aliases, not merged: ${keywordNotes.join(", ")}`);
  if (duplicateFa.length) console.log(`[v3] nobitex same fa_name on different symbols: ${duplicateFa.join("; ")}`);
  console.log(`[v3] nobitex markets missing from the content list: ${absent.rows.map((row) => row.base).join(", ") || "none"}`);
}

async function loadNames(
  client: PoolClient,
  assets: Map<string, AssetRef>,
  reviews: Review[],
  aliases: Map<string, string>,
): Promise<void> {
  const exchange = await client.query<{ id: number; code: string }>("SELECT id, code FROM v3.exchange");
  const byCode = new Map(exchange.rows.map((row) => [row.code, row.id]));
  const rows = await client.query<{
    exchange: string;
    symbol: string;
    fa_name: string;
    fa_symbol: string;
    en_name: string;
    checked_at: Date;
  }>("SELECT exchange, symbol, fa_name, fa_symbol, en_name, checked_at FROM public.fa_catalog");
  const contentReg = await client.query<{ name: string | null }>("SELECT to_regclass('public.nobitex_content')::text AS name");
  let contentActive = false;
  if (contentReg.rows[0]?.name) {
    const contentCount = await client.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM public.nobitex_content");
    contentActive = Number(contentCount.rows[0]?.n ?? 0) > 0;
  }

  type NameBits = {
    symbol: string;
    faName: string | null;
    faSymbol: string | null;
    enName: string | null;
    checkedAt: Date;
    raw: unknown;
  };
  type Group = { exchangeId: number; exchangeCode: string; assetId: string; rows: NameBits[] };
  type Unmatched = NameBits & { exchangeId: number; exchangeCode: string; rawSymbol: string; canonical: string };
  const groups = new Map<string, Group>();
  const unmatched: Unmatched[] = [];
  for (const row of rows.rows) {
    const faName = textOrNull(row.fa_name);
    const faSymbol = textOrNull(row.fa_symbol);
    const enName = textOrNull(row.en_name);
    if (!faName && !faSymbol && !enName) continue;
    const code = row.exchange.trim().toLowerCase();
    if (contentActive && code === "nobitex") continue;
    const exchangeId = byCode.get(code);
    if (!exchangeId) {
      reviews.push({ kind: "fa_catalog_unknown_exchange", subjectTable: "exchange_asset_name", payload: row, detail: "exchange code not seeded" });
      continue;
    }
    const symbol = canonicalBase(row.symbol);
    const asset = assets.get(symbol);
    if (!asset) {
      unmatched.push({
        exchangeId,
        exchangeCode: code,
        rawSymbol: row.symbol,
        canonical: symbol,
        symbol,
        faName,
        faSymbol,
        enName,
        checkedAt: row.checked_at,
        raw: row,
      });
      continue;
    }
    const key = `${exchangeId}\0${asset.id}`;
    const group = groups.get(key) ?? { exchangeId, exchangeCode: code, assetId: asset.id, rows: [] };
    group.rows.push({ symbol, faName, faSymbol, enName, checkedAt: row.checked_at, raw: row });
    groups.set(key, group);
  }

  const nobitexId = byCode.get("nobitex");
  const clashAssets = new Set<string>();
  const symbolById = new Map<string, string>();
  for (const asset of assets.values()) symbolById.set(asset.id, asset.symbol);
  const listedTickers = await client.query<{ exchange_id: number; asset_id: string; ticker: string }>(
    "SELECT exchange_id, asset_id::text, ticker FROM v3.exchange_ticker",
  );
  const tickersByAsset = new Map<string, Set<string>>();
  for (const row of listedTickers.rows) {
    const key = `${row.exchange_id}\0${row.asset_id}`;
    const set = tickersByAsset.get(key) ?? new Set<string>();
    set.add(row.ticker.toUpperCase());
    tickersByAsset.set(key, set);
  }
  const exchangeIds: number[] = [];
  const assetIds: string[] = [];
  const enNames: Array<string | null> = [];
  const faNames: Array<string | null> = [];
  const faSymbols: Array<string | null> = [];
  const origins: string[] = [];
  const updated: Date[] = [];
  for (const group of groups.values()) {
    const signature = (row: Group["rows"][number]) => JSON.stringify([row.faName, row.faSymbol, row.enName]);
    const distinct = new Set(group.rows.map(signature));
    if (distinct.size > 1) {
      const merged = chooseMergedCatalogName(
        group.rows,
        symbolById.get(group.assetId) ?? "",
        tickersByAsset.get(`${group.exchangeId}\0${group.assetId}`) ?? new Set<string>(),
        aliases,
      );
      if (merged) {
        for (const dropped of merged.dropped) {
          console.log(
            `[v3] fa name note: ${group.exchangeCode} kept ${merged.kept.symbol} "${merged.kept.faName ?? ""}" / "${merged.kept.enName ?? ""}"; dropped old ticker ${dropped.symbol} "${dropped.faName ?? ""}" / "${dropped.enName ?? ""}"`,
          );
        }
        exchangeIds.push(group.exchangeId);
        assetIds.push(group.assetId);
        enNames.push(merged.kept.enName);
        faNames.push(merged.kept.faName);
        faSymbols.push(merged.kept.faSymbol);
        origins.push("exchange");
        updated.push(merged.updatedAt);
        continue;
      }
      if (group.exchangeId === nobitexId) clashAssets.add(group.assetId);
      for (const row of group.rows) {
        reviews.push({
          kind: "fa_name_clash",
          subjectTable: "exchange_asset_name",
          payload: row.raw,
          detail: "names that fold onto one asset disagree",
        });
      }
      continue;
    }
    const sample = group.rows[0];
    if (!sample) continue;
    exchangeIds.push(group.exchangeId);
    assetIds.push(group.assetId);
    enNames.push(sample.enName);
    faNames.push(sample.faName);
    faSymbols.push(sample.faSymbol);
    origins.push("exchange");
    updated.push(group.rows.reduce((latest, row) => (row.checkedAt > latest ? row.checkedAt : latest), sample.checkedAt));
  }

  const exchangeOnly = new Set<string>();
  const byCanonical = new Map<string, Unmatched[]>();
  for (const row of unmatched) {
    const list = byCanonical.get(row.canonical) ?? [];
    list.push(row);
    byCanonical.set(row.canonical, list);
  }
  const taken = new Set(
    (await client.query<{ exchange_id: number; ticker: string }>("SELECT exchange_id, ticker FROM v3.exchange_ticker")).rows.map(
      (row) => `${row.exchange_id}\0${row.ticker}`,
    ),
  );
  let exchangeOnlyAssets = 0;
  for (const canonical of [...byCanonical.keys()].sort()) {
    const list = byCanonical.get(canonical) ?? [];
    list.sort((left, right) => left.exchangeCode.localeCompare(right.exchangeCode) || left.rawSymbol.localeCompare(right.rawSymbol));
    const first = list[0];
    if (!first) continue;
    const sameExchange = list.filter((row) => row.exchangeId === first.exchangeId);
    const otherExchanges = list.filter((row) => row.exchangeId !== first.exchangeId);
    const ticker = first.rawSymbol;
    if (taken.has(`${first.exchangeId}\0${ticker}`)) {
      for (const row of list) {
        reviews.push({
          kind: "symbol_only_match",
          subjectTable: "exchange_ticker",
          payload: row.raw,
          detail: "ticker already belongs to another asset",
        });
      }
      continue;
    }
    const factor = multiplierFor(ticker, canonical) ?? (ticker.toUpperCase() === canonical.toUpperCase() ? 1 : null);
    if (factor == null) {
      for (const row of list) {
        reviews.push({
          kind: "symbol_only_match",
          subjectTable: "exchange_ticker",
          payload: row.raw,
          detail: "no multiplier for an unmatched catalog ticker",
        });
      }
      continue;
    }
    const english = sameExchange.map((row) => englishText(row.enName)).find(Boolean) ?? "";
    const name = english || canonical;
    const inserted = await client.query<{ id: string }>(
      "INSERT INTO v3.asset (symbol, name) VALUES ($1, $2) RETURNING id::text",
      [canonical, name],
    );
    const id = inserted.rows[0]?.id;
    if (!id) continue;
    exchangeOnlyAssets += 1;
    const asset: AssetRef = { id, name, symbol: canonical };
    assets.set(canonical, asset);
    exchangeOnly.add(id);
    await client.query(
      `INSERT INTO v3.exchange_ticker (exchange_id, ticker, asset_id, multiplier) VALUES ($1, $2, $3, $4)`,
      [first.exchangeId, ticker, id, factor],
    );
    taken.add(`${first.exchangeId}\0${ticker}`);
    await client.query(
      `INSERT INTO symbol_asset (symbol, asset_id, asset_symbol) VALUES ($1, $2, $3) ON CONFLICT (symbol) DO NOTHING`,
      [canonical, id, canonical],
    );
    const signatures = new Set(sameExchange.map((row) => JSON.stringify([row.faName, row.faSymbol, row.enName])));
    if (signatures.size > 1) {
      for (const row of sameExchange) {
        reviews.push({
          kind: "fa_name_clash",
          subjectTable: "exchange_asset_name",
          payload: row.raw,
          detail: "names that fold onto one asset disagree",
        });
      }
    } else {
      const sample = sameExchange[0];
      if (sample) {
        exchangeIds.push(sample.exchangeId);
        assetIds.push(id);
        enNames.push(sample.enName);
        faNames.push(sample.faName);
        faSymbols.push(sample.faSymbol);
        origins.push("exchange");
        updated.push(sameExchange.reduce((latest, row) => (row.checkedAt > latest ? row.checkedAt : latest), sample.checkedAt));
      }
    }
    for (const row of otherExchanges) {
      reviews.push({
        kind: "symbol_only_match",
        subjectTable: "exchange_ticker",
        payload: row.raw,
        detail: "same symbol on another exchange without a shared contract",
      });
    }
  }
  console.log(`[v3] exchange-only assets: ${exchangeOnlyAssets}`);

  if (contentActive && nobitexId) {
    await applyNobitexContent(
      client,
      assets,
      reviews,
      { exchangeIds, assetIds, enNames, faNames, faSymbols, origins, updated },
      clashAssets,
      exchangeOnly,
      nobitexId,
    );
  }

  const covered = new Set(assetIds.map((id, index) => `${exchangeIds[index]}\0${id}`));
  const onchainEn = new Map<string, string>();
  const onchainRows = await client.query<{ symbol: string; onchain_name: string }>(
    `SELECT a.symbol, c.onchain_name
     FROM v3.asset_contract c
     JOIN v3.asset a ON a.id = c.asset_id
     WHERE btrim(COALESCE(c.onchain_name, '')) <> ''`,
  );
  for (const row of onchainRows.rows) {
    const english = englishText(row.onchain_name);
    if (!english) continue;
    const previous = onchainEn.get(row.symbol);
    if (previous == null) onchainEn.set(row.symbol, english);
    else if (previous !== english) onchainEn.set(row.symbol, "");
  }
  let nonLatinNamed = 0;
  let nonLatinBlank = 0;
  if (nobitexId) {
    for (const [symbol, asset] of assets) {
      if (symbol !== asset.symbol) continue;
      if (exchangeOnly.has(asset.id)) continue;
      if (clashAssets.has(asset.id)) continue;
      if (covered.has(`${nobitexId}\0${asset.id}`)) continue;
      const liveEn = englishText(asset.name) && asset.name !== symbol ? asset.name : "";
      const fa = resolveFa({
        canonical: symbol,
        onchainName: onchainEn.get(symbol) || "",
        liveName: "",
        liveSymbol: "",
        liveSource: "generated",
        liveEn,
      });
      const faName = textOrNull(fa.faName);
      const faSymbol = textOrNull(fa.faSymbol);
      if (isNonLatinTicker(symbol)) {
        if (faName || faSymbol) nonLatinNamed += 1;
        else nonLatinBlank += 1;
      }
      if (!faName && !faSymbol) {
        if (!isNonLatinTicker(symbol)) {
          reviews.push({ kind: "generated_empty", subjectTable: "exchange_asset_name", payload: { symbol }, detail: "generator returned no Persian name" });
        }
        continue;
      }
      exchangeIds.push(nobitexId);
      assetIds.push(asset.id);
      enNames.push(textOrNull(fa.enName));
      faNames.push(faName);
      faSymbols.push(faSymbol);
      origins.push("generated");
      updated.push(new Date());
    }
  }
  console.log(`[v3] non-Latin tickers: ${nonLatinNamed} named, ${nonLatinBlank} blank`);
  if (exchangeIds.length) {
    await client.query(
      `INSERT INTO v3.exchange_asset_name (exchange_id, asset_id, en_name, fa_name, fa_symbol, origin, updated_at)
       SELECT exchange_id, asset_id, en_name, fa_name, fa_symbol, origin::v3.value_origin, updated_at
       FROM unnest($1::int[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::timestamptz[])
         AS row(exchange_id, asset_id, en_name, fa_name, fa_symbol, origin, updated_at)`,
      [exchangeIds, assetIds, enNames, faNames, faSymbols, origins, updated],
    );
  }
}

async function loadBatches(client: PoolClient): Promise<void> {
  await client.query(`
    INSERT INTO v3.alpha_batch (id, name, status, created_at, updated_at)
    SELECT id, name, 'draft', created_at, updated_at FROM public.selections
  `);
  await client.query(`
    INSERT INTO v3.alpha_batch_item (alpha_batch_id, asset_id, asset_contract_id, decision, decision_note, added_at)
    SELECT selection_id, asset_id, NULL, 'pending', NULL, created_at
    FROM (
      SELECT t.selection_id, sa.asset_id, s.created_at,
        row_number() OVER (
          PARTITION BY t.selection_id, sa.asset_id
          ORDER BY (t.canonical = sa.asset_symbol) DESC, t.canonical
        ) AS n
      FROM public.selection_tokens t
      JOIN public.selections s ON s.id = t.selection_id
      JOIN symbol_asset sa ON sa.symbol = t.canonical
    ) ranked
    WHERE n = 1
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
    SELECT 'selection_alias', 'alpha_batch_item', to_jsonb(t), 'canonical folded onto an asset already in this batch',
           'resolved', 'same asset as another selection token', now()
    FROM (
      SELECT t.*, sa.asset_id, sa.asset_symbol,
        row_number() OVER (
          PARTITION BY t.selection_id, sa.asset_id
          ORDER BY (t.canonical = sa.asset_symbol) DESC, t.canonical
        ) AS n
      FROM public.selection_tokens t
      JOIN symbol_asset sa ON sa.symbol = t.canonical
    ) t
    WHERE n > 1
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, payload, detail)
    SELECT 'selection_asset_missing', 'alpha_batch_item', to_jsonb(t), 'canonical has no asset'
    FROM public.selection_tokens t
    WHERE NOT EXISTS (SELECT 1 FROM symbol_asset sa WHERE sa.symbol = t.canonical)
  `);
}

async function insertTickerCollisions(client: PoolClient, collisions: NameCollision[]): Promise<void> {
  for (const collision of collisions) {
    const tickers = await client.query<{ id: string }>("SELECT id::text FROM v3.exchange_ticker WHERE asset_id = $1", [collision.assetId]);
    const listings = await client.query<{ id: string }>(
      `SELECT l.id::text FROM v3.listing l JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id WHERE t.asset_id = $1`,
      [collision.assetId],
    );
    const items = await client.query<{ id: string }>("SELECT id::text FROM v3.alpha_batch_item WHERE asset_id = $1", [collision.assetId]);
    await client.query(
      `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
       VALUES ('ticker_collision', 'asset', $1::jsonb, 'English names are different tokens')`,
      [JSON.stringify({
        symbol: collision.symbol,
        names: collision.names,
        exchange_ticker_ids: tickers.rows.map((row) => row.id),
        listing_ids: listings.rows.map((row) => row.id),
        alpha_batch_item_ids: items.rows.map((row) => row.id),
      })],
    );
  }
}

export async function backfillV3(pool: Pool): Promise<number> {
  assertRules();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 0");
    const before = await publicCounts(client);
    const frozen = await snapshotFrozenExports(client);
    await client.query(`
      TRUNCATE TABLE
        v3.review_item, v3.app_setting, v3.listing_daily, v3.listing, v3.dex_check,
        v3.alpha_batch_item, v3.alpha_batch, v3.announcement_asset, v3.announcement,
        v3.exchange_asset_name, v3.exchange_ticker, v3.logo, v3.logo_file,
        v3.asset_contract_source, v3.asset_contract, v3.asset, v3.run_source, v3.run,
        v3.source_cursor, v3.chain_source_ref, v3.market, v3.data_source, v3.chain, v3.exchange
      RESTART IDENTITY CASCADE
    `);
    const reviews: Review[] = [];
    console.log("[v3] reference");
    const sourceByCode = await seedReference(client, reviews);
    console.log("[v3] runs");
    await loadRuns(client, reviews, sourceByCode);
    console.log("[v3] assets");
    const identity = await readIdentityPlan(client);
    const { assets, tickerNameFallbacks, collisions } = await loadAssets(client, reviews, identity);
    console.log("[v3] tickers");
    await loadTickers(client, assets);
    console.log("[v3] contracts");
    const contracts = await loadContracts(client, assets, sourceByCode, reviews, identity);
    console.log("[v3] dex");
    await loadDex(client, contracts, sourceByCode, reviews);
    console.log("[v3] logos");
    await loadLogos(client, assets, reviews);
    console.log("[v3] listings");
    await loadListings(client);
    console.log("[v3] announcements");
    await loadAnnouncements(client);
    await preferDelistings(client);
    console.log("[v3] names");
    await loadNames(client, assets, reviews, identity.aliases);
    console.log("[v3] batches");
    await loadBatches(client);
    await restoreFrozenExports(client, frozen);
    await insertTickerCollisions(client, collisions);
    await insertReviews(client, reviews);
    const after = await publicCounts(client);
    if (!sameCounts(before, after)) {
      throw new Error(`public table counts changed: ${JSON.stringify({ before, after })}`);
    }
    await client.query("COMMIT");
    console.log(`[v3] backfill committed (${reviews.length} in-memory review rows, plus SQL reviews)`);
    return tickerNameFallbacks;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
