import { postJson } from "../collector/http";
import { isEvmAddress } from "./chains";
import { decodeAbiString } from "./text";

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

export type TokenName = { name: string; symbol: string; note: string };

const NAME_SELECTOR = "0x06fdde03";
const SYMBOL_SELECTOR = "0x95d89b41";
const EMPTY: TokenName = { name: "", symbol: "", note: "" };

function keyOf(chain: string, address: string): string {
  return `${chain}|${address}`;
}

async function ethCalls(rpc: string, calls: { to: string; data: string }[]): Promise<(string | null)[]> {
  const body = calls.map((call, id) => ({
    jsonrpc: "2.0",
    id,
    method: "eth_call",
    params: [{ to: call.to, data: call.data }, "latest"],
  }));
  const payload = await postJson(rpc, JSON.stringify(body), { "Content-Type": "application/json" }, 12_000);
  const rows = Array.isArray(payload) ? payload : [];
  const byId = new Map<number, string | null>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as { id?: unknown; result?: unknown; error?: unknown };
    const id = Number(record.id);
    if (record.error || typeof record.result !== "string") byId.set(id, null);
    else byId.set(id, record.result);
  }
  if (!rows.length && calls.length === 1) {
    const one = payload as { result?: unknown; error?: unknown };
    if (!one.error && typeof one.result === "string") return [one.result];
    return [null];
  }
  return calls.map((_, id) => (byId.has(id) ? byId.get(id) ?? null : null));
}

async function readEvm(chain: string, rpc: string, addresses: string[]): Promise<Map<string, TokenName>> {
  const out = new Map<string, TokenName>();
  const callable = addresses.filter(isEvmAddress);
  for (const address of addresses) {
    if (!isEvmAddress(address)) {
      out.set(keyOf(chain, address), { name: "", symbol: "", note: "not an EVM address" });
    }
  }
  for (let index = 0; index < callable.length; index += 12) {
    const slice = callable.slice(index, index + 12);
    const calls = slice.flatMap((address) => [
      { to: address, data: NAME_SELECTOR },
      { to: address, data: SYMBOL_SELECTOR },
    ]);
    let results: (string | null)[];
    try {
      results = await ethCalls(rpc, calls);
    } catch (error) {
      const note = error instanceof Error ? error.message : "rpc unavailable";
      for (const address of slice) out.set(keyOf(chain, address), { name: "", symbol: "", note });
      continue;
    }
    slice.forEach((address, id) => {
      const name = decodeAbiString(results[id * 2]);
      const symbol = decodeAbiString(results[id * 2 + 1]);
      const note = name || symbol ? "" : "name() and symbol() returned no text";
      out.set(keyOf(chain, address), { name: name ?? "", symbol: symbol ?? "", note });
    });
  }
  return out;
}

async function tronString(address: string, selector: string): Promise<string | null> {
  const payload = (await postJson(
    "https://api.trongrid.io/wallet/triggerconstantcontract",
    JSON.stringify({
      owner_address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
      contract_address: address,
      function_selector: selector,
      parameter: "",
      visible: true,
    }),
    { "Content-Type": "application/json" },
    12_000,
  )) as { constant_result?: string[] };
  const word = payload.constant_result?.[0];
  return decodeAbiString(word ? `0x${word}` : null);
}

async function readOne(chain: string, address: string): Promise<TokenName> {
  if (!address) return { name: "", symbol: "", note: "native asset, no contract to read" };
  if (chain === "Solana") return { name: "", symbol: "", note: "solana mint has no name() or symbol()" };
  try {
    if (chain === "Tron") {
      const [name, symbol] = await Promise.all([tronString(address, "name()"), tronString(address, "symbol()")]);
      return {
        name: name ?? "",
        symbol: symbol ?? "",
        note: name || symbol ? "" : "name() and symbol() returned no text",
      };
    }
    if (chain === "Sui" || chain === "SUINEW") {
      const payload = (await postJson(
        "https://graphql.mainnet.sui.io/graphql",
        JSON.stringify({
          query: "query ($coinType: String!) { coinMetadata(coinType: $coinType) { name symbol } }",
          variables: { coinType: address },
        }),
        { "Content-Type": "application/json" },
        12_000,
      )) as { data?: { coinMetadata?: { name?: string; symbol?: string } | null } };
      const meta = payload.data?.coinMetadata;
      if (!meta?.name && !meta?.symbol) return { name: "", symbol: "", note: "sui coin metadata not found" };
      return { name: meta?.name ?? "", symbol: meta?.symbol ?? "", note: "" };
    }
    if (chain === "Aptos") {
      const resource = address.includes("::")
        ? `0x1::coin::CoinInfo<${address}>`.replaceAll("<", "%3C").replaceAll(">", "%3E")
        : "0x1::fungible_asset::Metadata";
      const account = address.includes("::") ? address.split("::")[0] : address;
      const response = await fetch(`https://fullnode.mainnet.aptoslabs.com/v1/accounts/${account}/resource/${resource}`, {
        headers: { "User-Agent": "token-listing-tracker/1.0" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return { name: "", symbol: "", note: `aptos metadata ${response.status}` };
      const payload = (await response.json()) as { data?: { name?: string; symbol?: string } };
      return { name: payload.data?.name ?? "", symbol: payload.data?.symbol ?? "", note: payload.data?.name || payload.data?.symbol ? "" : "aptos metadata has no name" };
    }
    if (chain === "TON") {
      const response = await fetch(`https://tonapi.io/v2/jettons/${encodeURIComponent(address)}`, {
        headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return { name: "", symbol: "", note: `tonapi ${response.status}` };
      const payload = (await response.json()) as { metadata?: { name?: string; symbol?: string } };
      return {
        name: payload.metadata?.name ?? "",
        symbol: payload.metadata?.symbol ?? "",
        note: payload.metadata?.name || payload.metadata?.symbol ? "" : "tonapi jetton has no name",
      };
    }
  } catch (error) {
    return { name: "", symbol: "", note: error instanceof Error ? error.message : "rpc unavailable" };
  }
  return { name: "", symbol: "", note: "no on-chain name()/symbol() reader for this chain" };
}

export async function readNames(pairs: { chain: string; address: string }[]): Promise<Map<string, TokenName>> {
  const out = new Map<string, TokenName>();
  const evmGroups = new Map<string, string[]>();
  const rest: { chain: string; address: string }[] = [];
  for (const pair of pairs) {
    if (!pair.address) {
      out.set(keyOf(pair.chain, pair.address), { name: "", symbol: "", note: "native asset, no contract to read" });
      continue;
    }
    if (EVM_RPC[pair.chain]) {
      const list = evmGroups.get(pair.chain) ?? [];
      list.push(pair.address);
      evmGroups.set(pair.chain, list);
    } else rest.push(pair);
  }
  await Promise.all(
    [...evmGroups.entries()].map(async ([chain, addresses]) => {
      const read = await readEvm(chain, EVM_RPC[chain], [...new Set(addresses)]);
      for (const [key, value] of read) out.set(key, value);
    }),
  );
  for (let index = 0; index < rest.length; index += 4) {
    const slice = rest.slice(index, index + 4);
    const names = await Promise.all(slice.map((pair) => readOne(pair.chain, pair.address)));
    slice.forEach((pair, id) => out.set(keyOf(pair.chain, pair.address), names[id] ?? EMPTY));
  }
  return out;
}

export function nameKey(chain: string, address: string): string {
  return keyOf(chain, address);
}
