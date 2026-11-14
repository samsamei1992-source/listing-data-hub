import type { PoolClient } from "pg";

import { isNativeAsset } from "../collector/chains";
import type { ContractRow } from "../collector/networks";
import type { SourceResult } from "../collector/types";
import { getPool } from "../db";
import { englishText } from "../alpha/fa-generate";
import {
  chainByDisplay,
  KNOWN_CONTRACT_SOURCES,
  NEWER_TICKER,
  placeholderAddress,
  placeholderPattern,
} from "../../scripts/migrate-v3/rules";
import { fillMissingUcids } from "./cmc-ucid";
import { finishRun, openRun } from "./runs";

type Candidate = ContractRow & { chainId: string; chainName: string; address: string | null };

/** Asset symbols plus folded aliases, so a rebrand ticker still matches a contract observation. */
export async function knownTickers(): Promise<Set<string>> {
  const pool = getPool();
  const [assets, aliases] = await Promise.all([
    pool.query<{ symbol: string }>("SELECT symbol FROM v3.asset"),
    pool.query<{ alias: string }>(`
      SELECT alias.symbol AS alias
      FROM v3.review_item r
      CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.payload->'aliases', '[]'::jsonb)) AS alias(symbol)
      WHERE r.kind = 'asset_alias' AND r.status = 'resolved'
    `),
  ]);
  const known = new Set(assets.rows.map((row) => row.symbol));
  for (const row of aliases.rows) known.add(row.alias);
  for (const alias of Object.keys(NEWER_TICKER)) known.add(alias);
  return known;
}

export async function applyContracts(rows: ContractRow[], timeoutMs = 20_000): Promise<number> {
  const client = await getPool().connect();
  const seconds = Math.max(1, Math.min(20, Math.ceil(timeoutMs / 1000)));
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = '${seconds}s'`);
    const inserted = await applyContractsOn(client, rows);
    await client.query("COMMIT");
    return inserted;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Record a job that has already finished. The row is committed before the source lines. */
export async function recordJob(job: "networks" | "announcements" | "logos" | "dex_checks", results: SourceResult[]): Promise<string> {
  const runId = await openRun(job);
  await finishRun(runId, results);
  return runId;
}

export async function applyContractsOn(client: PoolClient, rows: ContractRow[]): Promise<number> {
  const placeholders = new Map<string, number>();
  const fresh: Candidate[] = [];
  for (const row of rows) {
    if (placeholderAddress(row.contractAddress)) {
      const pattern = placeholderPattern(row.contractAddress);
      placeholders.set(pattern, (placeholders.get(pattern) ?? 0) + 1);
      continue;
    }
    const chain = chainByDisplay(row.chain);
    if (!chain) {
      await insertReview(client, {
        kind: "unknown_chain",
        payload: { canonical: row.canonical, chain: row.chain, address: row.contractAddress, source: row.source },
        detail: "no chain slug invented",
      });
      continue;
    }
    fresh.push({ ...row, chainId: chain.id, chainName: chain.name, address: row.contractAddress || null });
  }
  for (const [pattern, count] of placeholders) {
    await client.query(
      `INSERT INTO v3.review_item (kind, subject_table, payload, detail)
       SELECT 'placeholder_contract', 'asset_contract',
         jsonb_build_object('pattern', $1::text, 'count', $2::int),
         'placeholder addresses are not contracts'
       WHERE NOT EXISTS (
         SELECT 1 FROM v3.review_item r
         WHERE r.kind = 'placeholder_contract' AND r.payload->>'pattern' = $1
       )`,
      [pattern, count],
    );
  }
  const open = new Set(
    (
      await client.query<{ chain_id: string; address: string | null }>(`
        SELECT payload->>'chainId' AS chain_id, payload->>'address' AS address
        FROM v3.review_item
        WHERE kind = 'shared_contract' AND status = 'open'
      `)
    ).rows.map((row) => `${row.chain_id}\0${row.address ?? ""}`),
  );
  const existing = new Set(
    (
      await client.query<{ chain_id: string; address: string | null }>(
        "SELECT chain_id, address FROM v3.asset_contract",
      )
    ).rows.map((row) => `${row.chain_id}\0${row.address ?? ""}`),
  );
  const candidates = fresh.filter((row) => {
    const key = `${row.chainId}\0${row.address ?? ""}`;
    return !existing.has(key) && !open.has(key);
  });
  if (!candidates.length) return 0;
  return insertNewContracts(client, candidates);
}

async function insertReview(
  client: PoolClient,
  row: { kind: string; payload: unknown; detail: string; status?: string; resolution?: string },
): Promise<void> {
  await insertReviewRows(client, [row]);
}

async function assetSymbols(client: PoolClient): Promise<Set<string>> {
  const rows = await client.query<{ symbol: string }>("SELECT symbol FROM v3.asset");
  return new Set(rows.rows.map((row) => row.symbol));
}

async function aliasWinners(client: PoolClient): Promise<Map<string, string>> {
  const rows = await client.query<{ alias: string; winner: string }>(`
    SELECT alias.symbol AS alias, r.payload->>'winner' AS winner
    FROM v3.review_item r
    CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(r.payload->'aliases', '[]'::jsonb)) AS alias(symbol)
    WHERE r.kind = 'asset_alias' AND r.status = 'resolved' AND COALESCE(r.payload->>'winner', '') <> ''
  `);
  const map = new Map<string, string>();
  for (const [alias, winner] of Object.entries(NEWER_TICKER)) map.set(alias, winner);
  for (const row of rows.rows) if (row.winner) map.set(row.alias, row.winner);
  return map;
}

function tickerAsset(canonical: string, assets: Set<string>, aliases: Map<string, string>): { symbol: string; create: boolean } | null {
  if (assets.has(canonical)) return { symbol: canonical, create: false };
  const newer = NEWER_TICKER[canonical];
  if (newer && assets.has(newer)) return { symbol: newer, create: false };
  const alias = aliases.get(canonical);
  if (alias && assets.has(alias)) return { symbol: alias, create: false };
  if (alias || newer) return null;
  return { symbol: canonical, create: true };
}

async function insertNewContracts(client: PoolClient, rows: Candidate[]): Promise<number> {
  const assets = await assetSymbols(client);
  const aliases = await aliasWinners(client);
  const names = await client.query<{ symbol: string; name: string }>("SELECT upper(symbol) AS symbol, name FROM v3.nobitex_content");
  const nobitex = new Map(names.rows.map((row) => [row.symbol, row.name]));
  const siblings = new Set(
    (
      await client.query<{ symbol: string; chain_id: string }>(`
        SELECT a.symbol, c.chain_id
        FROM v3.asset_contract c
        JOIN v3.asset a ON a.id = c.asset_id
        WHERE c.address IS NOT NULL
        GROUP BY a.symbol, c.chain_id
      `)
    ).rows.map((row) => `${row.symbol}\0${row.chain_id}`),
  );
  const natives = new Set(
    (await client.query<{ chain_id: string }>("SELECT chain_id FROM v3.asset_contract WHERE kind = 'native'")).rows.map((row) => row.chain_id),
  );
  type Group = { chainId: string; chainName: string; address: string | null; rows: Candidate[] };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = `${row.chainId}\0${row.address ?? ""}`;
    const group = groups.get(key) ?? { chainId: row.chainId, chainName: row.chainName, address: row.address, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const assetIds: string[] = [];
  const chainIds: string[] = [];
  const kinds: string[] = [];
  const addresses: Array<string | null> = [];
  const statuses: string[] = [];
  const notes: Array<string | null> = [];
  const create = new Map<string, string>();
  const reviews: Array<{ kind: string; payload: unknown; detail: string; status?: string; resolution?: string }> = [];
  const linkSymbols: string[] = [];
  const linkChains: string[] = [];
  const linkAddresses: Array<string | null> = [];
  const linkSources: string[] = [];
  const remember = (symbol: string, group: Group, kept: Candidate[]) => {
    for (const row of kept) {
      if (!KNOWN_CONTRACT_SOURCES.has(row.source)) continue;
      linkSymbols.push(symbol);
      linkChains.push(group.chainId);
      linkAddresses.push(group.address);
      linkSources.push(row.source);
    }
  };

  for (const group of groups.values()) {
    if (!group.address) {
      if (natives.has(group.chainId)) continue;
      const canonicals = [...new Set(group.rows.map((row) => row.canonical))];
      const matches = canonicals.filter((canonical) => isNativeAsset(canonical, group.chainName));
      const chosen = canonicals.length === 1 ? canonicals[0] : matches.length === 1 ? matches[0] : null;
      if (!chosen) {
        reviews.push({
          kind: "shared_native",
          payload: { chain: group.chainName, chainId: group.chainId, canonicals },
          detail: matches.length > 1 ? "several natives match" : "no native match",
        });
        continue;
      }
      const target = tickerAsset(chosen, assets, aliases) ?? { symbol: chosen, create: !assets.has(chosen) };
      if (target.create) create.set(target.symbol, englishText(nobitex.get(target.symbol) ?? "") || target.symbol);
      assetIds.push(target.symbol);
      chainIds.push(group.chainId);
      kinds.push("native");
      addresses.push(null);
      statuses.push("unverified");
      notes.push(null);
      natives.add(group.chainId);
      remember(target.symbol, group, group.rows.filter((row) => row.canonical === chosen));
      continue;
    }

    const claimants = new Set(group.rows.map((row) => row.canonical));
    const kept = group.rows.filter((row) => {
      if (row.source !== "coingecko" || !row.ambiguous) return true;
      const newer = NEWER_TICKER[row.canonical];
      return Boolean(newer && claimants.has(newer));
    });
    if (!kept.length) {
      reviews.push({
        kind: "ambiguous_contract_claim",
        payload: { chainId: group.chainId, address: group.address, canonicals: [...new Set(group.rows.map((row) => row.canonical))] },
        detail: "ambiguous CoinGecko claim dropped from identity",
        status: "resolved",
        resolution: "dropped; no non-ambiguous claimant",
      });
      continue;
    }
    const symbols = new Set<string>();
    let blocked = false;
    for (const canonical of new Set(kept.map((row) => row.canonical))) {
      const target = tickerAsset(canonical, assets, aliases);
      if (!target) {
        blocked = true;
        break;
      }
      if (target.create) create.set(target.symbol, englishText(nobitex.get(target.symbol) ?? "") || target.symbol);
      symbols.add(target.symbol);
    }
    if (blocked || symbols.size !== 1) {
      reviews.push({
        kind: "shared_contract",
        payload: {
          chain: group.chainName,
          chainId: group.chainId,
          address: group.address,
          canonicals: [...new Set(kept.map((row) => row.canonical))].sort(),
        },
        detail: "claimants each have other contracts",
      });
      continue;
    }
    const symbol = [...symbols][0] ?? "";
    const sibling = siblings.has(`${symbol}\0${group.chainId}`);
    const sourceAmbiguous = kept.some((row) => row.ambiguous);
    assetIds.push(symbol);
    chainIds.push(group.chainId);
    kinds.push("token");
    addresses.push(group.address);
    statuses.push(sourceAmbiguous || sibling ? "ambiguous" : "unverified");
    notes.push(sourceAmbiguous ? "source marked ambiguous" : sibling ? "sibling address on this chain" : null);
    siblings.add(`${symbol}\0${group.chainId}`);
    remember(symbol, group, kept);
  }

  const createdSymbols: string[] = [];
  if (create.size) {
    await client.query(
      `INSERT INTO v3.asset (symbol, name)
       SELECT symbol, name FROM unnest($1::text[], $2::text[]) AS row(symbol, name)
       WHERE NOT EXISTS (SELECT 1 FROM v3.asset a WHERE a.symbol = row.symbol)`,
      [[...create.keys()], [...create.values()]],
    );
    createdSymbols.push(...create.keys());
  }
  let inserted = 0;
  if (assetIds.length) {
    const result = await client.query(
      `INSERT INTO v3.asset_contract (asset_id, chain_id, kind, address, status, status_note)
       SELECT a.id, row.chain_id, row.kind::v3.contract_kind, row.address, row.status::v3.contract_status, row.status_note
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
         AS row(symbol, chain_id, kind, address, status, status_note)
       JOIN v3.asset a ON a.symbol = row.symbol
       WHERE (SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol) = 1
         AND NOT EXISTS (
           SELECT 1 FROM v3.asset_contract c
           WHERE c.chain_id = row.chain_id AND c.address IS NOT DISTINCT FROM row.address
         )
       RETURNING 1`,
      [assetIds, chainIds, kinds, addresses, statuses, notes],
    );
    inserted = result.rowCount ?? 0;
  }
  await insertReviewRows(client, reviews);
  if (createdSymbols.length) {
    try {
      await fillMissingUcids({ symbols: createdSymbols });
    } catch {
      // networks cron also backfills; do not fail contract insert
    }
  }
  if (linkSymbols.length) {
    await client.query(
      `INSERT INTO v3.asset_contract_source (asset_contract_id, data_source_id, first_seen_at, last_seen_at)
       SELECT c.id, ds.id, now(), now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS row(symbol, chain_id, address, source)
       JOIN v3.asset a ON a.symbol = row.symbol
       JOIN v3.asset_contract c
         ON c.asset_id = a.id AND c.chain_id = row.chain_id AND c.address IS NOT DISTINCT FROM row.address
       JOIN v3.data_source ds ON ds.code = row.source
       WHERE (SELECT COUNT(*) FROM v3.asset same WHERE same.symbol = row.symbol) = 1
         AND c.created_at > now() - interval '5 minutes'
       ON CONFLICT (asset_contract_id, data_source_id) DO NOTHING`,
      [linkSymbols, linkChains, linkAddresses, linkSources],
    );
  }
  return inserted;
}

async function insertReviewRows(
  client: PoolClient,
  rows: Array<{ kind: string; payload: unknown; detail: string; status?: string; resolution?: string }>,
): Promise<void> {
  if (!rows.length) return;
  await client.query(
    `INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
     SELECT kind, 'asset_contract', payload::jsonb, detail, status::v3.review_status, resolution,
            CASE WHEN status = 'open' THEN NULL ELSE now() END
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
       AS row(kind, payload, detail, status, resolution)
     WHERE NOT EXISTS (
       SELECT 1 FROM v3.review_item r
       WHERE r.kind = row.kind
         AND (
           r.payload = row.payload::jsonb
           OR (
             row.kind IN ('shared_contract', 'ambiguous_contract_claim')
             AND r.payload->>'chainId' IS NOT DISTINCT FROM row.payload::jsonb->>'chainId'
             AND r.payload->>'address' IS NOT DISTINCT FROM row.payload::jsonb->>'address'
           )
           OR (
             row.kind = 'unknown_chain'
             AND r.payload->>'chain' IS NOT DISTINCT FROM row.payload::jsonb->>'chain'
             AND r.payload->>'address' IS NOT DISTINCT FROM row.payload::jsonb->>'address'
             AND r.payload->>'canonical' IS NOT DISTINCT FROM row.payload::jsonb->>'canonical'
             AND r.payload->>'source' IS NOT DISTINCT FROM row.payload::jsonb->>'source'
           )
           OR (
             row.kind = 'shared_native'
             AND r.payload->>'chainId' IS NOT DISTINCT FROM row.payload::jsonb->>'chainId'
           )
         )
     )`,
    [
      rows.map((row) => row.kind),
      rows.map((row) => JSON.stringify(row.payload)),
      rows.map((row) => row.detail),
      rows.map((row) => row.status ?? "open"),
      rows.map((row) => row.resolution ?? null),
    ],
  );
}
