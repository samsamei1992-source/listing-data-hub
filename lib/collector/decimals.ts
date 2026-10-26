import { getPool } from "../db";

/** A token decimal is a small integer. Anything else is not a decimals() result. */
export function parseDecimalsWord(hex: string | null | undefined): number | null {
  if (!hex) return null;
  const body = hex.trim().toLowerCase();
  if (!body || body === "0x") return null;
  const digits = body.startsWith("0x") ? body.slice(2) : body;
  if (!/^[0-9a-f]+$/.test(digits) || digits.length === 0 || digits.length > 64) return null;
  const value = BigInt(`0x${digits}`);
  if (value > BigInt(36)) return null;
  return Number(value);
}

export function parseDecimalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 36) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (parsed >= 0 && parsed <= 36) return parsed;
  }
  return null;
}

const EVM_RPC: Record<string, string> = {
  Ethereum: "https://ethereum-rpc.publicnode.com",
  BSC: "https://bsc-rpc.publicnode.com",
  Base: "https://base-rpc.publicnode.com",
  Arbitrum: "https://arbitrum-one-rpc.publicnode.com",
  Polygon: "https://polygon-bor-rpc.publicnode.com",
  Optimism: "https://optimism-rpc.publicnode.com",
  Avalanche: "https://avalanche-c-chain-rpc.publicnode.com",
  Scroll: "https://scroll-rpc.publicnode.com",
  zkSync: "https://mainnet.era.zksync.io",
  Sonic: "https://sonic-rpc.publicnode.com",
  mantle: "https://mantle-rpc.publicnode.com",
  linea: "https://linea-rpc.publicnode.com",
  fantom: "https://rpc.fantom.network",
  blast: "https://blast-rpc.publicnode.com",
  gnosis: "https://gnosis-rpc.publicnode.com",
  xdai: "https://gnosis-rpc.publicnode.com",
  hyperevm: "https://rpc.hyperliquid.xyz/evm",
};

const SOLANA_RPCS = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"];
const TRON_RPC = "https://api.trongrid.io/wallet/triggerconstantcontract";
const SUI_GRAPHQL = "https://graphql.mainnet.sui.io/graphql";
const APTOS_NODE = "https://fullnode.mainnet.aptoslabs.com/v1";
const DECIMALS_SELECTOR = "0x313ce567";
const BATCH = 25;

export type DecimalHint = { decimals: number; origin: string };

export type DecimalReading = {
  chain: string;
  contractAddress: string;
  decimals: number | null;
  note: string;
  origin: string;
  final: boolean;
};

const READERS = new Set<string>([
  ...Object.keys(EVM_RPC),
  "Solana",
  "Tron",
  "Sui",
  "SUINEW",
  "Aptos",
  "TON",
]);

export function supportedDecimalChains(): string[] {
  return [...READERS];
}

type RpcResult = { result?: string; error?: { code?: number; message?: string } };

async function postJson(url: string, body: unknown, timeoutMs = 12_000): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "token-listing-tracker/1.0" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 429 || response.status >= 500) {
    throw new Error(`rpc ${response.status}`);
  }
  if (!response.ok) throw new Error(`rpc ${response.status}`);
  return response.json();
}

function isEvmAddress(address: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(address);
}

function finalBlank(chain: string, contractAddress: string, note: string, origin: string): DecimalReading {
  return { chain, contractAddress, decimals: null, note, origin, final: true };
}

function transient(chain: string, contractAddress: string, note: string): DecimalReading {
  return { chain, contractAddress, decimals: null, note, origin: "", final: false };
}

async function readEvm(chain: string, rpc: string, addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  const callable = addresses.filter(isEvmAddress);
  for (const address of addresses) {
    if (!isEvmAddress(address)) readings.push(finalBlank(chain, address, "not an EVM address", "eth_call"));
  }
  for (let index = 0; index < callable.length; index += BATCH) {
    const slice = callable.slice(index, index + BATCH);
    let payload: unknown;
    try {
      payload = await postJson(
        rpc,
        slice.map((address, id) => ({
          jsonrpc: "2.0",
          id,
          method: "eth_call",
          params: [{ to: address, data: DECIMALS_SELECTOR }, "latest"],
        })),
      );
    } catch (error) {
      const note = error instanceof Error ? error.message : "rpc unavailable";
      for (const address of slice) readings.push(transient(chain, address, note));
      continue;
    }
    let rows = Array.isArray(payload) ? (payload as RpcResult[]) : [];
    const failed = new Set<number>();
    if (!rows.length && slice.length) {
      rows = [];
      for (let id = 0; id < slice.length; id += 1) {
        try {
          const one = (await postJson(rpc, {
            jsonrpc: "2.0",
            id,
            method: "eth_call",
            params: [{ to: slice[id], data: DECIMALS_SELECTOR }, "latest"],
          })) as RpcResult;
          rows.push({ ...one, id } as RpcResult & { id: number });
        } catch (error) {
          failed.add(id);
          const note = error instanceof Error ? error.message : "rpc unavailable";
          readings.push(transient(chain, slice[id], note));
        }
      }
    }
    const byId = new Map<number, RpcResult>();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const id = Number((row as { id?: unknown }).id);
      byId.set(id, row as RpcResult);
    }
    slice.forEach((address, id) => {
      const row = byId.get(id);
      if (!row) {
        if (!failed.has(id)) readings.push(transient(chain, address, "rpc response missing this call"));
        return;
      }
      if (row.error) {
        const code = row.error.code ?? 0;
        if (code === -32005 || code === 429 || (row.error.message ?? "").toLowerCase().includes("rate")) {
          readings.push(transient(chain, address, "rpc rate limited"));
          return;
        }
        readings.push(finalBlank(chain, address, "decimals() reverted", "eth_call"));
        return;
      }
      const decimals = parseDecimalsWord(row.result);
      if (decimals == null) {
        readings.push(finalBlank(chain, address, "decimals() returned no usable integer", "eth_call"));
        return;
      }
      readings.push({ chain, contractAddress: address, decimals, note: "", origin: "eth_call", final: true });
    });
  }
  return readings;
}

async function readSolana(addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  for (let index = 0; index < addresses.length; index += 40) {
    const slice = addresses.slice(index, index + 40);
    let payload: unknown = null;
    let failure = "rpc unavailable";
    for (const rpc of SOLANA_RPCS) {
      try {
        payload = await postJson(rpc, {
          jsonrpc: "2.0",
          id: 1,
          method: "getMultipleAccounts",
          params: [slice, { encoding: "jsonParsed" }],
        });
        failure = "";
        break;
      } catch (error) {
        failure = error instanceof Error ? error.message : "rpc unavailable";
      }
    }
    const value = (payload as { result?: { value?: unknown[] } } | null)?.result?.value;
    if (!payload || !Array.isArray(value)) {
      for (const address of slice) readings.push(transient("Solana", address, failure || "rpc response missing accounts"));
      continue;
    }
    slice.forEach((address, id) => {
      const account = value[id] as { data?: { parsed?: { type?: string; info?: { decimals?: unknown } } } } | null;
      if (!account) {
        readings.push(finalBlank("Solana", address, "mint account not found", "solana-mint"));
        return;
      }
      const parsed = account.data?.parsed;
      if (parsed?.type !== "mint") {
        readings.push(finalBlank("Solana", address, "account is not an SPL mint", "solana-mint"));
        return;
      }
      const decimals = parseDecimalNumber(parsed.info?.decimals);
      if (decimals == null) {
        readings.push(finalBlank("Solana", address, "mint account has no decimals field", "solana-mint"));
        return;
      }
      readings.push({ chain: "Solana", contractAddress: address, decimals, note: "", origin: "solana-mint", final: true });
    });
  }
  return readings;
}

async function readTronOne(address: string): Promise<DecimalReading> {
  try {
    const payload = (await postJson(TRON_RPC, {
      owner_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
      contract_address: address,
      function_selector: "decimals()",
      visible: true,
    })) as { constant_result?: string[]; result?: { result?: boolean } };
    const word = payload.constant_result?.[0];
    if (!payload.result?.result && !word) {
      return finalBlank("Tron", address, "decimals() reverted", "tron-trc20");
    }
    const decimals = parseDecimalsWord(word ? `0x${word}` : null);
    if (decimals == null) return finalBlank("Tron", address, "decimals() returned no usable integer", "tron-trc20");
    return { chain: "Tron", contractAddress: address, decimals, note: "", origin: "tron-trc20", final: true };
  } catch (error) {
    const note = error instanceof Error ? error.message : "rpc unavailable";
    return transient("Tron", address, note);
  }
}

async function readTron(addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  for (let index = 0; index < addresses.length; index += 4) {
    const slice = addresses.slice(index, index + 4);
    readings.push(...(await Promise.all(slice.map((address) => readTronOne(address)))));
  }
  return readings;
}

async function readSui(chain: string, addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  for (const address of addresses) {
    try {
      const payload = (await postJson(SUI_GRAPHQL, {
        query: "query ($coinType: String!) { coinMetadata(coinType: $coinType) { decimals } }",
        variables: { coinType: address },
      })) as { data?: { coinMetadata?: { decimals?: unknown } | null } };
      const decimals = parseDecimalNumber(payload.data?.coinMetadata?.decimals);
      if (decimals == null) {
        readings.push(finalBlank(chain, address, "sui coin metadata not found", "sui-graphql"));
        continue;
      }
      readings.push({ chain, contractAddress: address, decimals, note: "", origin: "sui-graphql", final: true });
    } catch (error) {
      const note = error instanceof Error ? error.message : "rpc unavailable";
      readings.push(transient(chain, address, note));
    }
  }
  return readings;
}

async function readAptosOne(address: string): Promise<DecimalReading> {
  const resource = address.includes("::")
    ? `0x1::coin::CoinInfo<${address}>`.replaceAll("<", "%3C").replaceAll(">", "%3E")
    : "0x1::fungible_asset::Metadata";
  const account = address.includes("::") ? address.split("::")[0] : address;
  try {
    const response = await fetch(`${APTOS_NODE}/accounts/${account}/resource/${resource}`, {
      headers: { "User-Agent": "token-listing-tracker/1.0" },
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) {
      return finalBlank("Aptos", address, "aptos coin metadata not found", "aptos");
    }
    if (response.status === 429 || response.status >= 500) return transient("Aptos", address, `rpc ${response.status}`);
    if (!response.ok) return finalBlank("Aptos", address, `aptos metadata ${response.status}`, "aptos");
    const payload = (await response.json()) as { data?: { decimals?: unknown } };
    const decimals = parseDecimalNumber(payload.data?.decimals);
    if (decimals == null) return finalBlank("Aptos", address, "aptos metadata has no decimals", "aptos");
    return { chain: "Aptos", contractAddress: address, decimals, note: "", origin: "aptos", final: true };
  } catch (error) {
    const note = error instanceof Error ? error.message : "rpc unavailable";
    return transient("Aptos", address, note);
  }
}

async function readAptos(addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  for (let index = 0; index < addresses.length; index += 4) {
    const slice = addresses.slice(index, index + 4);
    readings.push(...(await Promise.all(slice.map((address) => readAptosOne(address)))));
  }
  return readings;
}

async function readTonOne(address: string): Promise<DecimalReading> {
  try {
    const response = await fetch(`https://tonapi.io/v2/jettons/${encodeURIComponent(address)}`, {
      headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) return finalBlank("TON", address, "tonapi has no jetton for this address", "tonapi");
    if (response.status === 429 || response.status >= 500) return transient("TON", address, `rpc ${response.status}`);
    if (!response.ok) return finalBlank("TON", address, `tonapi ${response.status}`, "tonapi");
    const payload = (await response.json()) as { metadata?: { decimals?: unknown } };
    const decimals = parseDecimalNumber(payload.metadata?.decimals);
    if (decimals == null) return finalBlank("TON", address, "tonapi jetton has no decimals", "tonapi");
    return { chain: "TON", contractAddress: address, decimals, note: "", origin: "tonapi", final: true };
  } catch (error) {
    const note = error instanceof Error ? error.message : "rpc unavailable";
    return transient("TON", address, note);
  }
}

async function readTon(addresses: string[]): Promise<DecimalReading[]> {
  const readings: DecimalReading[] = [];
  for (let index = 0; index < addresses.length; index += 4) {
    const slice = addresses.slice(index, index + 4);
    readings.push(...(await Promise.all(slice.map((address) => readTonOne(address)))));
  }
  return readings;
}

export async function readChainDecimals(chain: string, addresses: string[]): Promise<DecimalReading[]> {
  const unique = [...new Set(addresses.filter(Boolean))];
  if (!unique.length) return [];
  const rpc = EVM_RPC[chain];
  if (rpc) return readEvm(chain, rpc, unique);
  if (chain === "Solana") return readSolana(unique);
  if (chain === "Tron") return readTron(unique);
  if (chain === "Sui" || chain === "SUINEW") return readSui(chain, unique);
  if (chain === "Aptos") return readAptos(unique);
  if (chain === "TON") return readTon(unique);
  return unique.map((address) => finalBlank(chain, address, "no public decimals reader for this chain", "none"));
}

function applyHint(reading: DecimalReading, hint: DecimalHint | undefined): DecimalReading {
  if (!hint || !reading.final || reading.decimals != null) return reading;
  return {
    ...reading,
    decimals: hint.decimals,
    note: `${hint.origin}; ${reading.note}`,
    origin: hint.origin,
  };
}

export async function saveDecimalReadings(readings: DecimalReading[]): Promise<void> {
  if (!readings.length) return;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO contract_decimals (chain, contract_address, decimals, note, origin, checked_at, tried_at)
       SELECT chain, contract_address, decimals, note, origin,
              CASE WHEN final THEN NOW() ELSE NULL END,
              NOW()
       FROM UNNEST($1::text[], $2::text[], $3::int[], $4::text[], $5::text[], $6::boolean[])
         AS t(chain, contract_address, decimals, note, origin, final)
       ON CONFLICT (chain, contract_address) DO UPDATE SET
         decimals = EXCLUDED.decimals,
         note = EXCLUDED.note,
         origin = EXCLUDED.origin,
         checked_at = EXCLUDED.checked_at,
         tried_at = EXCLUDED.tried_at
       WHERE contract_decimals.checked_at IS NULL
          OR (
            contract_decimals.origin LIKE 'exchange:%'
            AND EXCLUDED.origin NOT LIKE 'exchange:%'
            AND EXCLUDED.checked_at IS NOT NULL
          )`,
      [
        readings.map((row) => row.chain),
        readings.map((row) => row.contractAddress),
        readings.map((row) => row.decimals),
        readings.map((row) => row.note),
        readings.map((row) => row.origin),
        readings.map((row) => row.final),
      ],
    );
    await client.query(
      `UPDATE token_contracts AS t
       SET decimals = d.decimals, decimals_note = d.note
       FROM contract_decimals AS d
       JOIN (
         SELECT chain, contract_address
         FROM UNNEST($1::text[], $2::text[]) AS u(chain, contract_address)
       ) AS u
         ON u.chain = d.chain AND u.contract_address = d.contract_address
       WHERE t.chain = d.chain
         AND t.contract_address = d.contract_address
         AND d.checked_at IS NOT NULL`,
      [readings.map((row) => row.chain), readings.map((row) => row.contractAddress)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function pendingPairs(limit: number): Promise<{ chain: string; contractAddress: string }[]> {
  const result = await getPool().query<{ chain: string; contract_address: string }>(
    `SELECT t.chain, t.contract_address
     FROM token_contracts t
     LEFT JOIN contract_decimals d
       ON d.chain = t.chain AND d.contract_address = t.contract_address
     WHERE t.contract_address <> ''
       AND t.chain = ANY($1::text[])
       AND (d.checked_at IS NULL)
       AND (d.tried_at IS NULL OR d.tried_at < NOW() - INTERVAL '6 hours')
     GROUP BY t.chain, t.contract_address
     ORDER BY t.chain, t.contract_address
     LIMIT $2`,
    [supportedDecimalChains(), limit],
  );
  return result.rows.map((row) => ({ chain: row.chain, contractAddress: row.contract_address }));
}

async function markUnreadable(hints: Map<string, DecimalHint>): Promise<void> {
  const result = await getPool().query<{ chain: string; contract_address: string }>(
    `SELECT DISTINCT t.chain, t.contract_address
     FROM token_contracts t
     WHERE NOT EXISTS (
       SELECT 1 FROM contract_decimals d
       WHERE d.chain = t.chain
         AND d.contract_address = t.contract_address
         AND d.checked_at IS NOT NULL
     )
       AND (
         t.contract_address = ''
         OR t.chain <> ALL($1::text[])
       )`,
    [supportedDecimalChains()],
  );
  const readings: DecimalReading[] = result.rows.map((row) => {
    const hint = hints.get(`${row.chain}|${row.contract_address}`);
    if (!row.contract_address) {
      return finalBlank(row.chain, row.contract_address, "native asset, no contract to read", "none");
    }
    const base = finalBlank(row.chain, row.contract_address, "no public decimals reader for this chain", "none");
    return applyHint(base, hint);
  });
  for (let index = 0; index < readings.length; index += 500) {
    await saveDecimalReadings(readings.slice(index, index + 500));
  }
}

export async function ensureDecimals(
  pairs: { chain: string; contractAddress: string }[],
  deadline: number,
  hints: Map<string, DecimalHint> = new Map(),
): Promise<void> {
  const natives = pairs.filter((pair) => pair.chain && !pair.contractAddress);
  if (natives.length) {
    await saveDecimalReadings(
      natives.map((pair) => finalBlank(pair.chain, "", "native asset, no contract to read", "none")),
    );
  }
  const wanted = new Map<string, { chain: string; contractAddress: string }>();
  for (const pair of pairs) {
    if (!pair.chain || !pair.contractAddress) continue;
    wanted.set(`${pair.chain}|${pair.contractAddress}`, pair);
  }
  if (!wanted.size || Date.now() >= deadline) return;
  const keys = [...wanted.values()];
  const existing = await getPool().query<{ chain: string; contract_address: string }>(
    `SELECT chain, contract_address FROM contract_decimals
     WHERE checked_at IS NOT NULL
       AND (chain, contract_address) IN (
         SELECT chain, contract_address FROM UNNEST($1::text[], $2::text[]) AS u(chain, contract_address)
       )`,
    [keys.map((row) => row.chain), keys.map((row) => row.contractAddress)],
  );
  const done = new Set(existing.rows.map((row) => `${row.chain}|${row.contract_address}`));
  const groups = new Map<string, string[]>();
  for (const pair of wanted.values()) {
    if (done.has(`${pair.chain}|${pair.contractAddress}`)) continue;
    const list = groups.get(pair.chain) ?? [];
    list.push(pair.contractAddress);
    groups.set(pair.chain, list);
  }
  for (const [chain, addresses] of groups) {
    if (Date.now() >= deadline) return;
    const readings = (await readChainDecimals(chain, addresses)).map((reading) =>
      applyHint(reading, hints.get(`${reading.chain}|${reading.contractAddress}`)),
    );
    await saveDecimalReadings(readings);
  }
}

export type DecimalBackfill = { filled: number; blank: number; pending: number };

export async function backfillDecimals(
  deadline: number,
  hints: Map<string, DecimalHint> = new Map(),
): Promise<DecimalBackfill> {
  await markUnreadable(hints);
  while (Date.now() < deadline - 1_500) {
    const pairs = await pendingPairs(120);
    if (!pairs.length) break;
    const groups = new Map<string, string[]>();
    for (const pair of pairs) {
      const list = groups.get(pair.chain) ?? [];
      list.push(pair.contractAddress);
      groups.set(pair.chain, list);
    }
    const chains = [...groups.keys()].slice(0, 3);
    await Promise.all(
      chains.map(async (chain) => {
        if (Date.now() >= deadline - 1_000) return;
        const readings = (await readChainDecimals(chain, groups.get(chain) ?? [])).map((reading) =>
          applyHint(reading, hints.get(`${reading.chain}|${reading.contractAddress}`)),
        );
        await saveDecimalReadings(readings);
      }),
    );
  }
  const counts = await getPool().query<{ filled: string; blank: string; pending: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE d.decimals IS NOT NULL)::text AS filled,
       COUNT(*) FILTER (WHERE d.checked_at IS NOT NULL AND d.decimals IS NULL)::text AS blank,
       COUNT(*) FILTER (WHERE d.checked_at IS NULL OR d.chain IS NULL)::text AS pending
     FROM (
       SELECT DISTINCT chain, contract_address FROM token_contracts
     ) AS t
     LEFT JOIN contract_decimals d
       ON d.chain = t.chain AND d.contract_address = t.contract_address`,
  );
  const row = counts.rows[0];
  return {
    filled: Number(row?.filled ?? 0),
    blank: Number(row?.blank ?? 0),
    pending: Number(row?.pending ?? 0),
  };
}
