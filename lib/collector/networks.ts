import { applyContracts, knownTickers } from "../v3/contracts";
import { fillMissingUcids } from "../v3/cmc-ucid";
import { closeStaleRuns, finishRun, openRun } from "../v3/runs";
import { canonicalBase } from "./aliases";
import { isNativeAsset, normalizeChain, normalizeContract } from "./chains";
import { backfillDecimals, parseDecimalNumber, type DecimalHint } from "./decimals";
import { CollectError, arr, getJson, messageOf, obj, text } from "./http";
import type { SourceResult } from "./types";

/** Leave the rest of the 60s Hobby limit for committing the run outcome. */
const BUDGET_MS = 45_000;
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
  return knownTickers();
}

const JOBS: Array<{ name: string; source: string; run: () => Promise<Observation[]> }> = [
  { name: "Binance Alpha contracts", source: "binance-alpha", run: fetchBinanceAlpha },
  { name: "Gate currencies", source: "gate", run: fetchGate },
  { name: "Bitget coins", source: "bitget", run: fetchBitget },
];

export async function runNetworks(now = Date.now()): Promise<NetworkSummary> {
  await closeStaleRuns("networks");
  const runId = await openRun("networks");
  const results: SourceResult[] = [];
  try {
    const summary = await collectNetworks(now, results);
    await finishRun(runId, results);
    return summary;
  } catch (error) {
    const detail = messageOf(error).slice(0, 500);
    results.push({ source: "Network job", status: "fail", rowCount: null, detail });
    await finishRun(runId, results, detail);
    throw error;
  }
}

async function collectNetworks(now: number, results: SourceResult[]): Promise<NetworkSummary> {
  const deadline = now + BUDGET_MS;
  const known = await knownCanonicals();
  if (known.size === 0) {
    results.push({
      source: "Network job",
      status: "ok",
      rowCount: 0,
      detail: "no assets in v3; network mapping skipped",
    });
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
    stored += rows.length;
    results.push({ source: item.job.name, status: "ok", rowCount: rows.length, detail: null });
  }

  if (gecko.error && gecko.error.startsWith("skipped")) {
    results.push({ source: "CoinGecko platforms", status: "ok", rowCount: 0, detail: gecko.error });
  } else if (gecko.error) {
    results.push({ source: "CoinGecko platforms", status: "fail", rowCount: null, detail: gecko.error });
  } else {
    const rows = built.filter((row) => row.source === "coingecko");
    stored += rows.length;
    results.push({ source: "CoinGecko platforms", status: "ok", rowCount: rows.length, detail: null });
  }

  if (built.length) {
    const left = deadline - Date.now();
    if (left < 3_000) {
      results.push({
        source: "Network job",
        status: "fail",
        rowCount: null,
        detail: "contracts deferred; not enough time left to record the run",
      });
    } else {
      try {
        const inserted = await applyContracts(built, left);
        console.log(`[v3] contracts inserted ${inserted}`);
      } catch (error) {
        const detail = messageOf(error).slice(0, 500);
        results.push({ source: "Network job", status: "fail", rowCount: null, detail });
      }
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
  if (Date.now() > deadline - 2_000) {
    results.push({
      source: "Contract decimals",
      status: "fail",
      rowCount: null,
      detail: "paused; resumes next run from contracts not tried in the last 6 hours",
    });
  } else {
    try {
      const decimals = await backfillDecimals(deadline, hints);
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
  }

  if (Date.now() < deadline - 2_000) {
    try {
      const filled = await fillMissingUcids();
      if (filled) console.log(`[cmc] ucid filled ${filled}`);
    } catch (error) {
      const detail = messageOf(error).slice(0, 500);
      console.log(`[fail] ${"CoinMarketCap ucid".padEnd(28)} ${detail}`);
      results.push({ source: "CoinMarketCap ucid", status: "fail", rowCount: null, detail });
    }
  }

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
