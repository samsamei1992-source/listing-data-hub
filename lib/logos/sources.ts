import { getJson, obj, text } from "../collector/http";
import { toChecksumAddress } from "./checksum";
import { chooseContracts, type LogoContract } from "./contracts";
import { toPng256 } from "./image";
import { cdnSymbol, lookupCdn } from "./inventory";
import type { ManifestRow } from "./manifest";
import { normalizeSvg } from "./svg";

export type ResolvedLogo = ManifestRow & {
  canonical: string;
  png: Buffer | null;
  svg: string | null;
};

const TW_CHAIN: Record<string, string> = {
  Ethereum: "ethereum",
  BSC: "smartchain",
  Base: "base",
  Arbitrum: "arbitrum",
  Optimism: "optimism",
  Polygon: "polygon",
  Avalanche: "avalanchec",
  Solana: "solana",
  Tron: "tron",
  TON: "ton",
  Sui: "sui",
  Bitcoin: "bitcoin",
  Scroll: "scroll",
  zkSync: "zksync",
  Starknet: "starknet",
  Aptos: "aptos",
};

const CG_PLATFORM: Record<string, string> = {
  Ethereum: "ethereum",
  BSC: "binance-smart-chain",
  Base: "base",
  Arbitrum: "arbitrum-one",
  Optimism: "optimistic-ethereum",
  Polygon: "polygon-pos",
  Avalanche: "avalanche",
  Solana: "solana",
  Tron: "tron",
  TON: "the-open-network",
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
  const folder = TW_CHAIN[chain];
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

export async function resolveLogo(
  canonical: string,
  rows: LogoContract[],
  deadline: number,
): Promise<ResolvedLogo | null> {
  if (Date.now() > deadline) return null;
  const choice = chooseContracts(rows);
  const cdn = lookupCdn(canonical);
  if (choice.ambiguous) {
    return blank(canonical, "ambiguous", {
      pngPath: cdn?.pngPath ?? "",
      svgPath: cdn?.svgPath ?? "",
      symbol: cdn?.symbol ?? cdnSymbol(canonical),
    });
  }
  if (cdn) {
    const used = choice.contracts[0];
    return blank(canonical, "on_cdn", {
      contractAddress: used?.address ?? "",
      chain: used?.chain ?? "",
    });
  }

  const symbol = cdnSymbol(canonical);
  let svg: string | null = null;
  let raster: Buffer | null = null;
  let sourceUrl = "";
  let name = "";
  let used = choice.contracts[0];

  const attempts: { chain: string; address: string }[] = [...choice.contracts];
  const native = NATIVE_CHAIN[canonical.toUpperCase()];
  if (native && !attempts.some((item) => item.chain === native && !item.address)) {
    attempts.push({ chain: native, address: "" });
  }

  for (const contract of attempts) {
    if (Date.now() > deadline) return null;
    const art = await firstArt(trustWalletUrls(contract.chain, contract.address));
    if (!art.sourceUrl) continue;
    // One chain's files only. A later chain can be a different token that shares the ticker.
    svg = art.svg;
    raster = art.raster;
    sourceUrl = art.sourceUrl;
    if (contract.address) used = contract;
    break;
  }

  if (!raster) {
    try {
      const catalog = await binanceCatalog();
      const hit = catalog.get(canonical.toUpperCase());
      if (hit) {
        const file = await fetchUrl(hit.url);
        if (file && looksRaster(file)) {
          raster = file.bytes;
          if (!sourceUrl) sourceUrl = hit.url;
          if (!name) name = hit.name;
        }
      }
    } catch {
      // Binance is one source. The others still run.
    }
  }

  if (!raster && Date.now() < deadline) {
    const okxUrl = `https://www.okx.com/cdn/oksupport/asset/currency/icon/${symbol}.png`;
    const file = await fetchUrl(okxUrl);
    if (file && looksRaster(file)) {
      raster = file.bytes;
      if (!sourceUrl) sourceUrl = okxUrl;
    }
  }

  if (!raster && Date.now() < deadline) {
    const contract = choice.contracts.find((item) => CG_PLATFORM[item.chain]);
    if (contract) {
      try {
        const payload = obj(
          await getJson(
            `https://api.coingecko.com/api/v3/coins/${CG_PLATFORM[contract.chain]}/contract/${contract.address}`,
          ),
        );
        if (!name) name = text(payload.name);
        const image = text(obj(payload.image).large || obj(payload.image).small);
        if (!raster && image.startsWith("http")) {
          const file = await fetchUrl(image);
          if (file && looksRaster(file)) {
            raster = file.bytes;
            if (!sourceUrl) sourceUrl = image;
            used = contract;
          }
        }
      } catch {
        // CoinGecko is the last resort.
      }
    }
  }

  if (!name) {
    try {
      name = (await binanceCatalog()).get(canonical.toUpperCase())?.name ?? "";
    } catch {
      name = "";
    }
  }

  if (!svg && !raster) return blank(canonical, "missing");

  let png: Buffer | null = null;
  try {
    if (svg) png = await toPng256(Buffer.from(svg));
    else if (raster) png = await toPng256(raster);
  } catch {
    if (raster) {
      try {
        png = await toPng256(raster);
      } catch {
        png = null;
      }
    }
  }
  if (!png && !svg) return blank(canonical, "missing");

  return {
    canonical,
    symbol,
    name,
    pngPath: png ? `crypto/${symbol}.png` : "",
    svgPath: svg ? `crypto/${symbol}.svg` : "",
    sourceUrl,
    status: "found",
    contractAddress: used?.address ?? "",
    chain: used?.chain ?? "",
    decimals: "",
    png,
    svg,
  };
}
