import { canonicalBase } from "./aliases";
import { isNativeAsset, normalizeChain, normalizeContract } from "./chains";
import { backfillDecimals, parseDecimalNumber, type DecimalHint } from "./decimals";
import { CollectError, arr, getJson, messageOf, obj, text } from "./http";
import { getPool } from "../db";
import type { SourceResult } from "./types";

const BUDGET_MS = 50_000;
const COINGECKO_FLOOR_MS = 12_000;

export type Observation = {
  symbol: string;
  chain: string;
  contractAddress: string;
  source: string;
  coinId?: string;
  exchangeDecimals?: number;
  exchangeDecimalOrigin?: string;
};

export type ContractRow = {
  canonical: string;
  chain: string;
  contractAddress: string;
  source: string;
  ambiguous: boolean;
};

export type NetworkSummary = {
  kind: "networks";
  stored: number;
  okSources: number;
  failedSources: number;
  results: SourceResult[];
};

type Draft = ContractRow;

/**
 * Turn raw chain observations into rows for canonicals we already track.
 * Exchange contracts win. A ticker that maps to two contracts on one chain
 * is stored and flagged. CoinGecko rows for a collided ticker are flagged
 * unless the address matches an exchange contract.
 */
export function buildContractRows(observations: Observation[], known: Set<string>): ContractRow[] {
  const cgIds = new Map<string, Set<string>>();
  for (const obs of observations) {
    if (obs.source !== "coingecko" || !obs.coinId) continue;
    const symbol = obs.symbol.toUpperCase();
    const ids = cgIds.get(symbol) ?? new Set<string>();
    ids.add(obs.coinId);
    cgIds.set(symbol, ids);
  }

  const drafts: Draft[] = [];
  const exchangeKeys = new Set<string>();

  for (const obs of observations) {
    if (obs.source === "coingecko") continue;
    const row = toDraft(obs, known);
    if (!row) continue;
    drafts.push(row);
    if (row.contractAddress) {
      exchangeKeys.add(`${row.canonical}|${row.chain}|${row.contractAddress}`);
    }
  }

  for (const obs of observations) {
    if (obs.source !== "coingecko") continue;
    const row = toDraft(obs, known);
    if (!row || !row.contractAddress) continue;
    const collided = (cgIds.get(obs.symbol.toUpperCase())?.size ?? 0) > 1;
    const matched = exchangeKeys.has(`${row.canonical}|${row.chain}|${row.contractAddress}`);
    if (collided && !matched) row.ambiguous = true;
    drafts.push(row);
  }

  const grouped = new Map<string, Draft[]>();
  for (const row of drafts) {
    const key = `${row.canonical}|${row.chain}`;
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  for (const list of grouped.values()) {
    const exchangeAddresses = new Set(
      list.filter((row) => row.source !== "coingecko" && row.contractAddress).map((row) => row.contractAddress),
    );
    if (exchangeAddresses.size > 1) {
      for (const row of list) {
        if (row.contractAddress) row.ambiguous = true;
      }
    }
  }

  const unique = new Map<string, Draft>();
  for (const row of drafts) {
    const key = `${row.canonical}|${row.chain}|${row.contractAddress}|${row.source}`;
    const prev = unique.get(key);
    if (!prev) unique.set(key, row);
    else prev.ambiguous = prev.ambiguous || row.ambiguous;
  }
  return [...unique.values()];
}

function toDraft(obs: Observation, known: Set<string>): Draft | null {
  const canonical = canonicalBase(obs.symbol);
  if (!canonical || !known.has(canonical)) return null;
  const chain = normalizeChain(obs.chain);
  if (!chain) return null;
  const contractAddress = normalizeContract(obs.contractAddress);
  if (!contractAddress && !isNativeAsset(canonical, chain)) return null;
  return {
    canonical,
    chain,
    contractAddress,
    source: obs.source,
    ambiguous: false,
  };
}

function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CollectError(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchBinanceAlpha(): Promise<Observation[]> {
  const payload = obj(
    await getJson(
      "https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list",
    ),
  );
  const code = text(payload.code);
  if (code !== "000000" && code !== "0") throw new CollectError(`Binance Alpha code ${code}`);
  const rows: Observation[] = [];
  for (const item of arr(payload.data)) {
    const row = obj(item);
    if (row.fullyDelisted || row.offline) continue;
    const chain = text(row.chainName || row.chainId);
    if (!chain) continue;
    rows.push({
      symbol: text(row.symbol),
      chain,
      contractAddress: text(row.contractAddress),
      source: "binance-alpha",
      exchangeDecimals: parseDecimalNumber(row.decimals) ?? undefined,
      exchangeDecimalOrigin: "exchange:binance-alpha",
    });
  }
  return rows;
}

async function fetchGate(): Promise<Observation[]> {
  const payload = await getJson("https://api.gateio.ws/api/v4/spot/currencies");
  const rows: Observation[] = [];
  for (const item of arr(payload)) {
    const row = obj(item);
    const currency = text(row.currency);
    for (const chainItem of arr(row.chains)) {
      const chain = obj(chainItem);
      rows.push({
        symbol: currency,
        chain: text(chain.name),
        contractAddress: text(chain.addr),
        source: "gate",
      });
    }
  }
  return rows;
}

async function fetchBitget(): Promise<Observation[]> {
  const payload = obj(await getJson("https://api.bitget.com/api/v2/spot/public/coins"));
  if (text(payload.code) !== "00000") throw new CollectError(`Bitget coins code ${text(payload.code)}`);
  const rows: Observation[] = [];
  for (const item of arr(payload.data)) {
    const row = obj(item);
    const coin = text(row.coin);
    for (const chainItem of arr(row.chains)) {
      const chain = obj(chainItem);
      rows.push({
        symbol: coin,
        chain: text(chain.chain),
        contractAddress: text(chain.contractAddress),
        source: "bitget",
        exchangeDecimals: parseDecimalNumber(chain.withdrawMinScale) ?? undefined,
        exchangeDecimalOrigin: "exchange:bitget",
      });
    }
  }
  return rows;
}

async function fetchCoinGecko(): Promise<Observation[]> {
  const payload = await getJson(
    "https://api.coingecko.com/api/v3/coins/list",
    { include_platform: "true" },
    25_000,
  );
  const rows: Observation[] = [];
  for (const item of arr(payload)) {
    const row = obj(item);
    const symbol = text(row.symbol);
    const coinId = text(row.id);
    const platforms = obj(row.platforms);
    for (const [platform, address] of Object.entries(platforms)) {
      rows.push({
        symbol,
        chain: platform,
        contractAddress: text(address),
        source: "coingecko",
        coinId,
      });
    }
  }
  return rows;
}

async function knownCanonicals(): Promise<Set<string>> {
  const result = await getPool().query<{ canonical: string }>(
    "SELECT DISTINCT canonical FROM instruments",
  );
  return new Set(result.rows.map((row) => row.canonical));
}

async function replaceSource(source: string, rows: ContractRow[]): Promise<number> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM token_contracts WHERE source = $1", [source]);
    if (rows.length) {
      await client.query(
        `INSERT INTO token_contracts (canonical, chain, contract_address, source, ambiguous, updated_at)
         SELECT canonical, chain, contract_address, source, ambiguous, NOW()
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[])
           AS t(canonical, chain, contract_address, source, ambiguous)`,
        [
          rows.map((row) => row.canonical),
          rows.map((row) => row.chain),
          rows.map((row) => row.contractAddress),
          rows.map((row) => row.source),
          rows.map((row) => row.ambiguous),
        ],
      );
    }
    await client.query(
      `UPDATE token_contracts AS t
       SET decimals = d.decimals, decimals_note = d.note
       FROM contract_decimals AS d
       WHERE t.source = $1
         AND t.chain = d.chain
         AND t.contract_address = d.contract_address
         AND d.checked_at IS NOT NULL`,
      [source],
    );
    await client.query("COMMIT");
    return rows.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function recordRun(results: SourceResult[]): Promise<void> {
  const ok = results.filter((item) => item.status === "ok").length;
  const failed = results.filter((item) => item.status === "fail").length;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO runs (started_at, finished_at, kind, ok_sources, failed_sources)
       VALUES ($1, $2, 'networks', $3, $4)
       RETURNING id`,
      [new Date(), new Date(), ok, failed],
    );
    const runId = inserted.rows[0]?.id;
    if (runId && results.length) {
      await client.query(
        `INSERT INTO source_results (run_id, source, status, row_count, detail)
         SELECT $1, source, status, row_count, detail
         FROM UNNEST($2::text[], $3::text[], $4::int[], $5::text[])
           AS t(source, status, row_count, detail)`,
        [
          runId,
          results.map((item) => item.source),
          results.map((item) => item.status),
          results.map((item) => item.rowCount),
          results.map((item) => item.detail),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const JOBS: Array<{ name: string; source: string; run: () => Promise<Observation[]> }> = [
  { name: "Binance Alpha contracts", source: "binance-alpha", run: fetchBinanceAlpha },
  { name: "Gate currencies", source: "gate", run: fetchGate },
  { name: "Bitget coins", source: "bitget", run: fetchBitget },
];

export async function runNetworks(now = Date.now()): Promise<NetworkSummary> {
  const known = await knownCanonicals();
  if (known.size === 0) {
    const results: SourceResult[] = [
      {
        source: "networks",
        status: "ok",
        rowCount: 0,
        detail: "no canonicals in instruments; network mapping skipped",
      },
    ];
    await recordRun(results);
    return { kind: "networks", stored: 0, okSources: 1, failedSources: 0, results };
  }

  const settled = await Promise.all(
    JOBS.map(async (job) => {
      try {
        const observations = await withDeadline(job.run(), 20_000, job.name);
        console.log(`[ok]   ${job.name.padEnd(28)} ${String(observations.length).padStart(6)} rows`);
        return { job, observations, error: null as string | null };
      } catch (error) {
        const detail = messageOf(error).slice(0, 500);
        console.log(`[fail] ${job.name.padEnd(28)} ${detail}`);
        return { job, observations: [] as Observation[], error: detail };
      }
    }),
  );

  const elapsed = Date.now() - now;
  const remaining = BUDGET_MS - elapsed;
  let gecko: { observations: Observation[]; error: string | null } = { observations: [], error: null };
  if (remaining >= COINGECKO_FLOOR_MS) {
    try {
      const observations = await withDeadline(fetchCoinGecko(), Math.min(25_000, remaining), "CoinGecko");
      console.log(`[ok]   ${"CoinGecko platforms".padEnd(28)} ${String(observations.length).padStart(6)} rows`);
      gecko = { observations, error: null };
    } catch (error) {
      const detail = messageOf(error).slice(0, 500);
      console.log(`[fail] ${"CoinGecko platforms".padEnd(28)} ${detail}`);
      gecko = { observations: [], error: detail };
    }
  } else {
    gecko = { observations: [], error: `skipped; ${remaining}ms left in the networks budget` };
    console.log(`[skip] ${"CoinGecko platforms".padEnd(28)} ${gecko.error}`);
  }

  const okObservations = [
    ...settled.filter((item) => !item.error).flatMap((item) => item.observations),
    ...(gecko.error ? [] : gecko.observations),
  ];
  const built = buildContractRows(okObservations, known);

  const results: SourceResult[] = [];
  let stored = 0;
  for (const item of settled) {
    if (item.error) {
      results.push({ source: item.job.name, status: "fail", rowCount: null, detail: item.error });
      continue;
    }
    if (item.observations.length === 0) {
      results.push({
        source: item.job.name,
        status: "ok",
        rowCount: 0,
        detail: "empty payload, previous rows kept",
      });
      continue;
    }
    const rows = built.filter((row) => row.source === item.job.source);
    try {
      const count = await replaceSource(item.job.source, rows);
      stored += count;
      results.push({ source: item.job.name, status: "ok", rowCount: count, detail: null });
    } catch (error) {
      results.push({
        source: item.job.name,
        status: "fail",
        rowCount: null,
        detail: messageOf(error).slice(0, 500),
      });
    }
  }

  if (gecko.error && gecko.error.startsWith("skipped")) {
    results.push({ source: "CoinGecko platforms", status: "ok", rowCount: 0, detail: gecko.error });
  } else if (gecko.error) {
    results.push({ source: "CoinGecko platforms", status: "fail", rowCount: null, detail: gecko.error });
  } else {
    const rows = built.filter((row) => row.source === "coingecko");
    try {
      const count = await replaceSource("coingecko", rows);
      stored += count;
      results.push({ source: "CoinGecko platforms", status: "ok", rowCount: count, detail: null });
    } catch (error) {
      results.push({
        source: "CoinGecko platforms",
        status: "fail",
        rowCount: null,
        detail: messageOf(error).slice(0, 500),
      });
    }
  }

  const hints = new Map<string, DecimalHint>();
  for (const obs of okObservations) {
    if (obs.exchangeDecimals == null) continue;
    const chain = normalizeChain(obs.chain);
    const contractAddress = normalizeContract(obs.contractAddress);
    if (!chain || !contractAddress) continue;
    const key = `${chain}|${contractAddress}`;
    if (!hints.has(key)) {
      hints.set(key, { decimals: obs.exchangeDecimals, origin: obs.exchangeDecimalOrigin ?? "exchange" });
    }
  }
  try {
    const decimals = await backfillDecimals(now + BUDGET_MS, hints);
    console.log(
      `[ok]   ${"Contract decimals".padEnd(28)} filled ${decimals.filled}, blank ${decimals.blank}, pending ${decimals.pending}`,
    );
    results.push({
      source: "Contract decimals",
      status: "ok",
      rowCount: decimals.filled,
      detail: `filled ${decimals.filled}, blank ${decimals.blank}, pending ${decimals.pending}`,
    });
  } catch (error) {
    const detail = messageOf(error).slice(0, 500);
    console.log(`[fail] ${"Contract decimals".padEnd(28)} ${detail}`);
    results.push({ source: "Contract decimals", status: "fail", rowCount: null, detail });
  }

  await recordRun(results);
  const summary: NetworkSummary = {
    kind: "networks",
    stored,
    okSources: results.filter((item) => item.status === "ok").length,
    failedSources: results.filter((item) => item.status === "fail").length,
    results,
  };
  console.log(`[done] networks stored ${stored}, ok=${summary.okSources} fail=${summary.failedSources}`);
  return summary;
}
