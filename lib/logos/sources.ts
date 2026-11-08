import { CollectError, getJson, obj, text, arr } from "../collector/http";
import { toChecksumAddress } from "./checksum";
import { CG_PLATFORM, DEX_CHAIN, TW_CHAIN, chainSlug } from "./chains";
import { chooseContracts, type LogoContract } from "./contracts";
import { toPng256 } from "./image";
import { cdnSymbol, lookupCdn } from "./inventory";
import type { ManifestRow } from "./manifest";
import { LogoRetry, isPredictionMarket, isStockPerp, isTransientLogoError, planLogoLookup } from "./policy";
import { normalizeSvg } from "./svg";
import { identityLogoUrl, resolveAssetIdentity, verifiedIdentityLogo, type AssetIdentity } from "../alpha/asset-identity";
import { reviewedAsset, normalizedAssetChain, assetAddressKey } from "../alpha/reviewed-assets";

export type ResolvedLogo = ManifestRow & {
  canonical: string;
  png: Buffer | null;
  svg: string | null;
};

const NATIVE_CHAIN: Record<string, string> = {
  BTC: "Bitcoin",
  ETH: "Ethereum",
  BNB: "BSC",
  SOL: "Solana",
  TRX: "Tron",
  TON: "TON",
};

const TW_HOSTS = [
  "https://raw.githubusercontent.com/trustwallet/assets/master",
  "https://cdn.jsdelivr.net/gh/trustwallet/assets@master",
];

type BinanceLogo = { url: string; name: string };
let binancePromise: Promise<Map<string, BinanceLogo>> | null = null;

async function loadBinance(): Promise<Map<string, BinanceLogo>> {
  const payload = obj(await getJson("https://www.binance.com/bapi/asset/v2/public/asset/asset/get-all-asset"));
  const map = new Map<string, BinanceLogo>();
  const rows = Array.isArray(payload.data) ? payload.data : [];
  for (const item of rows) {
    const row = obj(item);
    const code = text(row.assetCode).toUpperCase();
    const url = text(row.logoUrl || row.fullLogoUrl);
    if (!code || !url.startsWith("http")) continue;
    map.set(code, { url, name: text(row.assetName || row.assetDisplayName) });
  }
  return map;
}

function binanceCatalog(): Promise<Map<string, BinanceLogo>> {
  if (!binancePromise) {
    binancePromise = loadBinance().catch((error: unknown) => {
      binancePromise = null;
      throw error;
    });
  }
  return binancePromise;
}

type Downloaded = { bytes: Buffer; type: string };

async function fetchUrl(url: string): Promise<Downloaded | null> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "image/svg+xml,image/png,image/*,*/*" },
      signal: AbortSignal.timeout(8_000),
      redirect: "follow",
    });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 20 || bytes.length > 2_000_000) return null;
    return { bytes, type: response.headers.get("content-type") ?? "" };
  } catch {
    return null;
  }
}

function looksSvg(file: Downloaded): boolean {
  if (file.type.includes("svg")) return true;
  const head = file.bytes.subarray(0, 240).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<svg") || head.startsWith("<?xml") || head.startsWith("<!doctype svg");
}

function looksRaster(file: Downloaded): boolean {
  const b = file.bytes;
  if (b[0] === 0x89 && b[1] === 0x50) return true;
  if (b[0] === 0xff && b[1] === 0xd8) return true;
  if (b[0] === 0x47 && b[1] === 0x49) return true;
  return b.subarray(0, 4).toString() === "RIFF";
}

function assetAddress(chain: string, address: string): string {
  if (address.startsWith("0x") || address.startsWith("0X")) return toChecksumAddress(address);
  return address;
}

function trustWalletUrls(chain: string, address: string): string[] {
  const folder = chainSlug(TW_CHAIN, chain);
  if (!folder) return [];
  const stem = address
    ? `blockchains/${folder}/assets/${assetAddress(chain, address)}`
    : `blockchains/${folder}/info`;
  const urls: string[] = [];
  for (const file of ["logo.svg", "logo.png"]) {
    for (const host of TW_HOSTS) urls.push(`${host}/${stem}/${file}`);
  }
  return urls;
}

async function firstArt(urls: string[]): Promise<{ svg: string | null; raster: Buffer | null; sourceUrl: string }> {
  let svg: string | null = null;
  let svgUrl = "";
  let raster: Buffer | null = null;
  let rasterUrl = "";
  for (const url of urls) {
    if (svg && raster) break;
    const file = await fetchUrl(url);
    if (!file) continue;
    if (!svg && looksSvg(file)) {
      try {
        svg = normalizeSvg(file.bytes.toString("utf8"));
        svgUrl = url;
      } catch {
        svg = null;
      }
      continue;
    }
    if (!raster && looksRaster(file)) {
      raster = file.bytes;
      rasterUrl = url;
    }
  }
  return { svg, raster, sourceUrl: svgUrl || rasterUrl };
}

function blank(canonical: string, status: ManifestRow["status"], extra?: Partial<ManifestRow>): ResolvedLogo {
  const cdn = lookupCdn(canonical);
  return {
    canonical,
    symbol: status === "on_cdn" && cdn ? cdn.symbol : cdnSymbol(canonical),
    name: extra?.name ?? "",
    pngPath: extra?.pngPath ?? (status === "on_cdn" && cdn ? cdn.pngPath : ""),
    svgPath: extra?.svgPath ?? (status === "on_cdn" && cdn ? cdn.svgPath : ""),
    sourceUrl: extra?.sourceUrl ?? "",
    status,
    contractAddress: extra?.contractAddress ?? "",
    chain: extra?.chain ?? "",
    decimals: "",
    png: null,
    svg: null,
  };
}

export type AlphaIcon = { address: string; chain: string; symbol: string; url: string };
export type CgCoin = { id: string; symbol: string; platforms: Record<string, string> };
export type LogoCatalogs = { alpha: AlphaIcon[]; coingecko: CgCoin[] };

const LOGO_MAX_BYTES = 150 * 1024;
let alphaPromise: Promise<AlphaIcon[]> | null = null;
let cgPromise: Promise<CgCoin[]> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadAlpha(): Promise<AlphaIcon[]> {
  const payload = obj(
    await getJson("https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list"),
  );
  const icons: AlphaIcon[] = [];
  for (const item of arr(payload.data)) {
    const row = obj(item);
    if (row.fullyDelisted || row.offline || row.stockState === true || row.stockState === "True") continue;
    const url = text(row.iconUrl);
    const address = text(row.contractAddress);
    if (!url.startsWith("http") || !address) continue;
    icons.push({
      address,
      chain: text(row.chainName || row.chainId),
      symbol: text(row.symbol).toUpperCase(),
      url,
    });
  }
  return icons;
}

async function cgFetch(url: string): Promise<unknown> {
  const key = process.env.COINGECKO_API_KEY?.trim();
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "token-listing-tracker/1.0",
          ...(key ? { "x-cg-demo-api-key": key } : {}),
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 429 || response.status >= 500) {
        last = new CollectError(`HTTP ${response.status} from ${url}`);
        await sleep(400 * (attempt + 1));
        continue;
      }
      if (!response.ok) throw new CollectError(`HTTP ${response.status} from ${url}`);
      return response.json() as Promise<unknown>;
    } catch (error) {
      if (error instanceof CollectError && /HTTP 4\d\d/.test(error.message) && !/HTTP 429/.test(error.message)) throw error;
      last = error;
      if (!isTransientLogoError(error) && !(error instanceof CollectError)) throw error;
      await sleep(400 * (attempt + 1));
    }
  }
  const message = last instanceof Error ? last.message : "CoinGecko unavailable";
  throw new LogoRetry(message);
}

async function loadCoinGeckoList(): Promise<CgCoin[]> {
  const payload = await cgFetch("https://api.coingecko.com/api/v3/coins/list?include_platform=true");
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((item) => {
    const row = obj(item);
    const id = text(row.id);
    const symbol = text(row.symbol).toUpperCase();
    if (!id || !symbol) return [];
    const platforms: Record<string, string> = {};
    for (const [platform, address] of Object.entries(obj(row.platforms))) {
      const value = text(address);
      if (value) platforms[platform] = value;
    }
    return [{ id, symbol, platforms }];
  });
}

/** One catalog load per process. Callers share it across every token in the run. */
export function loadLogoCatalogs(): Promise<LogoCatalogs> {
  if (!alphaPromise) {
    alphaPromise = loadAlpha().catch((error: unknown) => {
      alphaPromise = null;
      if (isTransientLogoError(error)) throw new LogoRetry(error instanceof Error ? error.message : "Binance Alpha unavailable");
      return [];
    });
  }
  if (!cgPromise) {
    cgPromise = loadCoinGeckoList().catch((error: unknown) => {
      cgPromise = null;
      throw error;
    });
  }
  return Promise.all([alphaPromise, cgPromise]).then(([alpha, coingecko]) => ({ alpha, coingecko }));
}

export function coingeckoMatches(list: CgCoin[], symbol: string, contracts: LogoContract[]): string[] {
  const ids = new Set<string>();
  for (const coin of list) {
    if (coin.symbol.toUpperCase() !== symbol.toUpperCase()) continue;
    for (const row of contracts)
      if (assetAddressKey(coin.platforms[chainSlug(CG_PLATFORM, row.chain) ?? ""] ?? "") === assetAddressKey(row.contractAddress)) ids.add(coin.id);
  }
  return [...ids];
}

export function alphaMatches(icons: AlphaIcon[], symbol: string, contracts: LogoContract[]): AlphaIcon[] {
  return icons.filter(icon => icon.symbol === symbol.toUpperCase() && contracts.some(row =>
    normalizedAssetChain(row.chain) === normalizedAssetChain(icon.chain) &&
    assetAddressKey(row.contractAddress) === assetAddressKey(icon.address)));
}

async function rasterFrom(url: string): Promise<Buffer | null> {
  if (!url.startsWith("http") || url.includes("missing_large")) return null;
  const file = await fetchUrl(url);
  if (!file || !looksRaster(file)) return null;
  return file.bytes;
}

async function dexImage(chain: string, address: string): Promise<string> {
  const slug = chainSlug(DEX_CHAIN, chain);
  if (!slug || !address) return "";
  try {
    const payload = await getJson(`https://api.dexscreener.com/tokens/v1/${slug}/${address}`);
    for (const item of arr(payload)) {
      const image = text(obj(obj(item).info).imageUrl);
      if (image.startsWith("http")) return image;
    }
  } catch (error) {
    if (isTransientLogoError(error)) throw new LogoRetry(error instanceof Error ? error.message : "DexScreener unavailable");
  }
  return "";
}

async function geckoImage(chain: string, address: string): Promise<string> {
  const slug = chainSlug(DEX_CHAIN, chain);
  if (!slug || !address) return "";
  const network = slug === "ethereum" ? "eth" : slug;
  try {
    const payload = obj(await getJson(`https://api.geckoterminal.com/api/v2/networks/${network}/tokens/${address}`));
    const image = text(obj(obj(payload.data).attributes).image_url);
    return image.startsWith("http") ? image : "";
  } catch (error) {
    if (isTransientLogoError(error)) throw new LogoRetry(error instanceof Error ? error.message : "GeckoTerminal unavailable");
  }
  return "";
}

export async function resolveLogo(
  canonical: string,
  rows: LogoContract[],
  deadline: number,
  catalogs?: LogoCatalogs,
  ucid: number | null = null,
): Promise<ResolvedLogo | null> {
  if (Date.now() > deadline) return null;
  if (isPredictionMarket(canonical)) return blank(canonical, "skipped");
  const choice = chooseContracts(rows);
  // Reviewed contract identities take precedence over stale CDN/database art.
  const reviewed = choice.contracts.map(row => reviewedAsset(canonical, row.chain, row.address)).find(Boolean);
  let verified: AssetIdentity | null = reviewed ? { ...reviewed, sourceUrl: identityLogoUrl(reviewed) } : null;
  if (!verified && !choice.ambiguous && ucid) {
    for (const row of choice.contracts) {
      verified = await resolveAssetIdentity({ symbol: canonical, chain: row.chain, address: row.address, ucid }, fetch, deadline);
      if (verified) break;
    }
  }
  if (verified && !choice.ambiguous) {
    const matchedContract = choice.contracts.find(row => normalizedAssetChain(row.chain) === normalizedAssetChain(verified.chain) && assetAddressKey(row.address) === assetAddressKey(verified.address));
    let png: Buffer;
    try { png = await verifiedIdentityLogo(verified, fetch, deadline); }
    catch { throw new LogoRetry("Verified logo source unavailable; not falling back to ticker artwork"); }
    return { canonical, symbol: canonical.toLowerCase(), name: verified.name,
      pngPath: `crypto/${canonical.toLowerCase()}.png`, svgPath: "", sourceUrl: identityLogoUrl(verified),
      status: "found", contractAddress: verified.address, chain: matchedContract?.chain ?? verified.chain, decimals: "", png, svg: null };
  }
  const cdn = lookupCdn(canonical);
  const loaded = catalogs ?? (await loadLogoCatalogs());
  const pool = choice.ambiguous ? rows.filter((row) => row.contractAddress) : choice.contracts.map((item) => ({ chain: item.chain, contractAddress: item.address, ambiguous: false }));
  const addresses = pool.map((row) => row.contractAddress);
  const alphaHits = alphaMatches(loaded.alpha, canonical, pool);
  const cgIds = coingeckoMatches(loaded.coingecko, canonical, pool);
  const want = new Set(addresses.map((item) => item.toLowerCase()));
  const cgCoin = cgIds.length === 1 ? loaded.coingecko.find((coin) => coin.id === cgIds[0]) : undefined;
  const resolvedHits = [
    ...alphaHits.map((hit) => ({ address: hit.address, source: "binance-alpha" })),
    ...Object.values(cgCoin?.platforms ?? {})
      .filter((address) => want.has(address.toLowerCase()))
      .map((address) => ({ address, source: "coingecko" })),
  ];
  if (isStockPerp(canonical)) {
    return blank(canonical, "ambiguous", {
      name: "Stock or ETF perp. Contract art is not the company logo.",
      pngPath: cdn?.pngPath ?? "",
      svgPath: cdn?.svgPath ?? "",
      symbol: cdn?.symbol ?? cdnSymbol(canonical),
    });
  }
  const plan = planLogoLookup({
    symbol: canonical,
    ambiguous: choice.ambiguous,
    contracts: pool.map((row) => ({ chain: row.chain, address: row.contractAddress })),
    resolved: choice.ambiguous ? resolvedHits : [],
  });
  if (plan.action === "skip") return blank(canonical, "skipped");
  if (plan.action === "review") {
    return blank(canonical, "ambiguous", {
      name: plan.reason,
      pngPath: cdn?.pngPath ?? "",
      svgPath: cdn?.svgPath ?? "",
      symbol: cdn?.symbol ?? cdnSymbol(canonical),
    });
  }
  if (cdn && !plan.resolvedBy) {
    return blank(canonical, "on_cdn", { contractAddress: plan.address, chain: plan.chain });
  }

  const symbol = cdnSymbol(canonical);
  let svg: string | null = null;
  let raster: Buffer | null = null;
  let sourceUrl = "";
  let name = "";
  let used = { chain: plan.chain, address: plan.address };
  if (plan.resolvedBy) sourceUrl = `resolved-by:${plan.resolvedBy}`;

  const alpha = alphaHits.find((hit) => hit.address.toLowerCase() === plan.address.toLowerCase());
  if (alpha && !raster) {
    raster = await rasterFrom(alpha.url);
    if (raster) sourceUrl = alpha.url;
  }

  if (!raster && !svg) {
    const art = await firstArt(trustWalletUrls(plan.chain, plan.address));
    if (art.sourceUrl) {
      svg = art.svg;
      raster = art.raster;
      sourceUrl = art.sourceUrl;
    }
  }

  if (!raster && plan.address && cgIds.length === 1 && Date.now() < deadline) {
    const platform = chainSlug(CG_PLATFORM, plan.chain);
    if (platform) {
      try {
        const payload = obj(await cgFetch(`https://api.coingecko.com/api/v3/coins/${platform}/contract/${plan.address}`));
        if (!name) name = text(payload.name);
        const image = text(obj(payload.image).large || obj(payload.image).small);
        const file = await rasterFrom(image);
        if (file) {
          raster = file;
          sourceUrl = image;
        }
      } catch (error) {
        if (error instanceof LogoRetry || isTransientLogoError(error)) {
          throw error instanceof LogoRetry ? error : new LogoRetry(error instanceof Error ? error.message : "CoinGecko unavailable");
        }
      }
    }
  } else if (!raster && plan.address && cgIds.length > 1) {
    return blank(canonical, "ambiguous", { name: "Several CoinGecko ids match this contract." });
  }

  if (!raster && !plan.address) {
    try {
      const catalog = await binanceCatalog();
      const hit = catalog.get(canonical.toUpperCase());
      if (hit) {
        const file = await rasterFrom(hit.url);
        if (file) {
          raster = file;
          if (!sourceUrl || sourceUrl.startsWith("resolved-by:")) sourceUrl = hit.url;
          if (!name) name = hit.name;
        }
      }
    } catch (error) {
      if (isTransientLogoError(error)) throw new LogoRetry(error instanceof Error ? error.message : "Binance unavailable");
    }
  }

  if (!raster && plan.address && Date.now() < deadline) {
    const image = (await dexImage(plan.chain, plan.address)) || (await geckoImage(plan.chain, plan.address));
    const file = await rasterFrom(image);
    if (file) {
      raster = file;
      sourceUrl = image;
    }
  }

  if (!raster && !plan.address && Date.now() < deadline) {
    const okxUrl = `https://www.okx.com/cdn/oksupport/asset/currency/icon/${symbol}.png`;
    const file = await rasterFrom(okxUrl);
    if (file) {
      raster = file;
      sourceUrl = okxUrl;
    }
  }

  const native = NATIVE_CHAIN[canonical.toUpperCase()];
  if (!raster && !svg && native && Date.now() < deadline) {
    const art = await firstArt(trustWalletUrls(native, ""));
    if (art.sourceUrl) {
      svg = art.svg;
      raster = art.raster;
      sourceUrl = art.sourceUrl;
      used = { chain: native, address: "" };
    }
  }

  if (!svg && !raster) return blank(canonical, "missing");
  let png: Buffer | null = null;
  try {
    png = await toPng256(svg ? Buffer.from(svg) : raster!);
  } catch {
    png = raster ? await toPng256(raster).catch(() => null) : null;
  }
  if (png && png.length > LOGO_MAX_BYTES) png = null;
  if (!png && !svg) return blank(canonical, "missing");

  return {
    canonical,
    symbol,
    name,
    pngPath: png ? `crypto/${symbol}.png` : "",
    svgPath: svg ? `crypto/${symbol}.svg` : "",
    sourceUrl,
    status: "found",
    contractAddress: used.address,
    chain: used.chain,
    decimals: "",
    png,
    svg,
  };
}
