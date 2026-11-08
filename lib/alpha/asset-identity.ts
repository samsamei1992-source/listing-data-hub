import { toPng256 } from "../logos/image";
import { assetAddressKey, normalizedAssetChain, reviewedAsset, type ReviewedAsset } from "./reviewed-assets";

export type AssetIdentity = {
  symbol: string; chain: string; address: string; ucid: number; name: string;
  faName?: string; faSymbol?: string; sourceUrl: string;
};
export type IdentityInput = { symbol: string; chain: string; address: string; ucid: number | null };
export type IdentityFetch = typeof fetch;
const CHAIN_ID: Record<string, number> = {
  ethereum: 1, bsc: 56, base: 8453, arbitrum: 42161, optimism: 10,
  polygon: 137, avalanche: 43114, linea: 59144, scroll: 534352,
};
const PLATFORM: Record<string, string> = {
  ethereum: "ethereum", bsc: "binance-smart-chain", base: "base", arbitrum: "arbitrum",
  optimism: "optimism", polygon: "polygon-pos", avalanche: "avalanche", solana: "solana", tron: "tron",
};
const CACHE_OPTIONS = { cache: "force-cache", next: { revalidate: 86400 } } as const;
const logoCache = new Map<number, { at: number; pending: Promise<Buffer> }>();

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Never verify an identifier from a matching ticker alone. */
export function cmcMatchesContract(value: unknown, chain: string, address: string): boolean {
  const data = record(value);
  const network = normalizedAssetChain(chain);
  const want = assetAddressKey(address.trim());
  if (!want) return false;
  const platforms = Array.isArray(data.platforms) ? data.platforms : [];
  if (platforms.some(value => {
    const p = record(value);
    const networkMatches = CHAIN_ID[network] !== undefined
      ? Number(p.contractChainId) === CHAIN_ID[network]
      : String(p.contractPlatform ?? "").toLowerCase() === network;
    return networkMatches && assetAddressKey(String(p.contractAddress ?? "")) === want;
  })) return true;
  // Pro API metadata exposes contract_address entries instead of platforms.
  const contracts = Array.isArray(data.contract_address) ? data.contract_address : [];
  return contracts.some(value => {
    const entry = record(value);
    const platform = record(entry.platform);
    const coin = record(platform.coin);
    return !!PLATFORM[network] && coin.slug === PLATFORM[network] &&
      assetAddressKey(String(entry.contract_address ?? "")) === want;
  });
}

function fromReviewed(value: ReviewedAsset): AssetIdentity {
  return { ...value, sourceUrl: `https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=${value.ucid}` };
}

export async function resolveAssetIdentity(input: IdentityInput, fetchImpl: IdentityFetch = fetch, deadline = Date.now() + 20_000): Promise<AssetIdentity | null> {
  const reviewed = reviewedAsset(input.symbol, input.chain, input.address);
  if (reviewed) return fromReviewed(reviewed);
  const candidates: unknown[] = [];
  if (input.ucid && Number.isSafeInteger(input.ucid) && input.ucid > 0) {
    try {
      const response = await fetchImpl(`https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=${input.ucid}`, {
        ...CACHE_OPTIONS, headers: { Accept: "application/json" }, signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - Date.now()))),
      });
      if (response.ok) candidates.push(record(await response.json()).data);
    } catch { /* An unverified existing id cannot become export metadata. */ }
  }
  const matches = () => candidates.filter(value => cmcMatchesContract(value, input.chain, input.address));
  if (!matches().length && process.env.CMC_API_KEY?.trim() && PLATFORM[normalizedAssetChain(input.chain)]) {
    try {
      const url = new URL("https://pro-api.coinmarketcap.com/v2/cryptocurrency/info");
      url.searchParams.set("address", input.address);
      url.searchParams.set("platform", PLATFORM[normalizedAssetChain(input.chain)]!);
      const response = await fetchImpl(url, {
        headers: { Accept: "application/json", "X-CMC_PRO_API_KEY": process.env.CMC_API_KEY.trim() },
        signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - Date.now()))),
      });
      if (response.ok) candidates.push(...Object.values(record(record(await response.json()).data)));
    } catch { /* Stay unverified; do not fall back to a symbol match. */ }
  }
  const unique = new Map(matches().map(value => [Number(record(value).id), record(value)]));
  if (unique.size !== 1) return null;
  const data = [...unique.values()][0]!;
  const ucid = Number(data.id), name = String(data.name ?? "").trim();
  if (!Number.isSafeInteger(ucid) || ucid <= 0 || !name) return null;
  return { ...input, ucid, name, sourceUrl: `https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=${ucid}` };
}

export function identityLogoUrl(identity: Pick<AssetIdentity, "ucid">): string {
  return `https://s2.coinmarketcap.com/static/img/coins/200x200/${identity.ucid}.png`;
}

/** Fetch only art owned by a contract-verified CMC identity, never by ticker. */
export async function verifiedIdentityLogo(identity: AssetIdentity, fetchImpl: IdentityFetch = fetch, deadline = Date.now() + 20_000): Promise<Buffer> {
  const load = async () => {
    const response = await fetchImpl(identityLogoUrl(identity), {
      ...CACHE_OPTIONS, headers: { Accept: "image/png" }, signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - Date.now()))),
    });
    if (!response.ok) throw new Error(`Verified logo HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2_000_000 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
      throw new Error("Verified logo is not a supported PNG");
    return toPng256(bytes);
  };
  // Injected transports bypass the process cache, for isolated tests/tools.
  if (fetchImpl !== fetch) return load();
  let cached = logoCache.get(identity.ucid);
  if (cached && Date.now() - cached.at > 86400_000) { logoCache.delete(identity.ucid); cached = undefined; }
  if (!cached) {
    if (logoCache.size >= 256) logoCache.delete(logoCache.keys().next().value!);
    const pending = load().catch(error => { logoCache.delete(identity.ucid); throw error; });
    cached = { at: Date.now(), pending };
    logoCache.set(identity.ucid, cached);
  }
  return cached.pending;
}
