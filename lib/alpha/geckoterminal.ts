import { getJson } from "../collector/http";
import { assetAddressKey } from "./reviewed-assets";
import { chainProfile } from "./chains";
import type { DexReading } from "./markets";

const NETWORKS: Record<string, string> = { ethereum: "eth", bsc: "bsc", base: "base" };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Relationship IDs must verify the exact chain and contract, never a ticker match. */
export function geckoPoolReading(payload: unknown, network: string, address: string): DexReading | null {
  const data = record(payload).data;
  if (!Array.isArray(data)) throw new Error("GeckoTerminal returned invalid pool data");
  const tokenId = `${network}_${assetAddressKey(address)}`;
  const pools = data.flatMap(value => {
    const pool = record(value), attributes = record(pool.attributes), relationships = record(pool.relationships);
    const ids = ["base_token", "quote_token"].map(key => String(record(record(relationships[key]).data).id ?? ""));
    const matches = ids.some(id => id.startsWith(`${network}_`) && `${network}_${assetAddressKey(id.slice(network.length + 1))}` === tokenId);
    const poolAddress = String(attributes.address ?? "");
    const liquidity = attributes.reserve_in_usd == null || attributes.reserve_in_usd === "" ? NaN : Number(attributes.reserve_in_usd);
    if (!matches || pool.id !== `${network}_${poolAddress}` || !poolAddress || !Number.isFinite(liquidity) || liquidity < 0) return [];
    return [{ attributes, relationships, poolAddress, liquidity }];
  }).sort((a, b) => b.liquidity - a.liquidity);
  const top = pools[0];
  if (!top) return null;
  const volume = record(top.attributes.volume_usd).h24;
  return {
    source: "geckoterminal", pairs: String(pools.length), liquidity: String(top.liquidity),
    topUrl: `https://www.geckoterminal.com/${network}/pools/${encodeURIComponent(top.poolAddress)}`,
    pageUrl: `https://www.geckoterminal.com/${network}/tokens/${encodeURIComponent(address)}`,
    topDex: String(record(record(top.relationships.dex).data).id ?? ""),
    volume: volume != null && Number.isFinite(Number(volume)) ? String(volume) : "",
    created: String(top.attributes.pool_created_at ?? "").slice(0, 10), capped: data.length >= 20, error: "",
  };
}

export async function readGeckoLiquidity(chain: string, address: string): Promise<DexReading | null> {
  const network = NETWORKS[chainProfile(chain)?.dex ?? ""];
  if (!network || !/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  const payload = await getJson(`https://api.geckoterminal.com/api/v2/networks/${network}/tokens/${encodeURIComponent(address)}/pools`, undefined, 6_000);
  return geckoPoolReading(payload, network, address);
}

export function supportsGeckoLiquidity(chain: string, address: string): boolean {
  return !!NETWORKS[chainProfile(chain)?.dex ?? ""] && /^0x[0-9a-fA-F]{40}$/.test(address);
}
