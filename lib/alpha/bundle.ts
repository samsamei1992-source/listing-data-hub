// Builds the listing-cli batch folder (tokens.csv, settings.yaml, logos/) for desk-ready tokens.
import { strToU8 } from "fflate";
import { stringify } from "yaml";

import { readPng } from "../../listing-cli/png";
import { checkSvg } from "../../listing-cli/svg";
import { nativeQuoteForChain } from "./native-quote";
import { alphaNetworkSupported, rangoAssessmentReasons, type RangoAssessment } from "./policy";
import { taxAssessmentReasons } from "./trade-tax";

const PNG_SIZE = 256;
const PNG_MAX_BYTES = 150 * 1024;
const SYMBOL_RE = /^[a-z0-9_]+$/;

export type BundleContract = {
  chainId: string;
  chainName: string;
  kind: "native" | "token";
  contractAddress: string;
  ambiguous: boolean;
  decimals: number | null;
  /** Latest dexscreener liquidity_usd when known (batch readiness only). */
  liquidityUsd?: number | null;
  /** Provider that supplied the stored pool reading. Alpha readiness requires DexScreener. */
  liquiditySource?: string;
  volume24hUsd?: number | null;
  taxCheck?: import("./trade-tax").TaxAssessment | null;
  /** Confirmed Rango route for this exact contract/network. Empty or absent is unknown. */
  rangoRoute?: string;
  rangoError?: string;
  rangoQuote?: RangoAssessment | null;
  identityError?: string;
};

export type BundleTokenInput = {
  canonical: string;
  exchangeName: string;
  faName: string;
  faSymbol: string;
  ucid: number | null;
  png: Buffer | null;
  svg: Buffer | null;
  contracts: BundleContract[];
};

export type BundleSource = {
  tokens: BundleTokenInput[];
};

export const FIXED_SETTINGS = {
  displayPrecision: -2,
  scale: 0,
  status: "available",
  side: "both",
  isPrelaunch: true,
  defaultSlippagePct: 2.5,
} as const;

/** tokens.csv header. Required columns first, then per-row quote. */
export const TOKENS_CSV_COLUMNS = [
  "symbol",
  "name",
  "network",
  "contract_address",
  "decimals",
  "ucid",
  "fa_name",
  "fa_symbol",
  "quote",
] as const;

type CsvRow = Record<(typeof TOKENS_CSV_COLUMNS)[number], string>;

export type BatchFolder = { files: Record<string, Uint8Array> };

function singleLine(raw: string): boolean {
  return raw.length > 0 && raw.length <= 255 && !/[\r\n]/.test(raw) && raw === raw.trim();
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function pngErrors(symbol: string, png: Buffer): string[] {
  const stem = symbol.toLowerCase();
  const where = symbol || "(blank symbol)";
  const reasons: string[] = [];
  try {
    const info = readPng(png);
    if (info.width !== info.height || info.width !== PNG_SIZE) {
      reasons.push(`${where}: logos/${stem}.png is ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE}`);
    }
  } catch (error) {
    reasons.push(`${where}: logos/${stem}.png ${error instanceof Error ? error.message : "is not a PNG"}`);
  }
  if (png.length >= PNG_MAX_BYTES) reasons.push(`${where}: logos/${stem}.png is ${png.length} bytes, must be under ${PNG_MAX_BYTES}`);
  return reasons;
}

/** Build the ZIP contents for the given ready tokens. Returns build errors only when a ready token fails PNG checks. */
export function buildBatchFolder(source: BundleSource): { reasons: string[] } | { reasons: []; folder: BatchFolder } {
  const reasons: string[] = [];
  if (!source.tokens.length) return { reasons: ["no ready tokens to export"] };

  const rows: CsvRow[] = [];
  const files: Record<string, Uint8Array> = {};
  const symbols = new Set<string>();

  for (const token of [...source.tokens].sort((a, b) => a.canonical.localeCompare(b.canonical))) {
    const symbol = token.canonical.trim();
    const stem = symbol.toLowerCase();
    const where = symbol || "(blank symbol)";
    const tokenReasons: string[] = [];
    if (symbols.has(stem)) tokenReasons.push(`${where}: duplicate symbol in export`);
    symbols.add(stem);
    if (!SYMBOL_RE.test(stem)) tokenReasons.push(`${where}: symbol must match ^[a-z0-9_]+$ after lowercasing`);
    const name = token.exchangeName.trim() || symbol;
    if (!singleLine(name)) tokenReasons.push(`${where}: name must be one line of at most 255 characters`);
    const ucid = token.ucid;
    if (ucid === null || !Number.isInteger(ucid) || ucid <= 0) tokenReasons.push(`${where}: ucid is required`);
    const faName = token.faName.trim();
    const faSymbol = token.faSymbol.trim();
    if (!faName) tokenReasons.push(`${where}: fa_name is missing`);
    if (!faSymbol) tokenReasons.push(`${where}: fa_symbol is missing`);

    const png = token.png;
    if (!png) tokenReasons.push(`${where}: logos/${stem}.png is missing`);
    else tokenReasons.push(...pngErrors(symbol, png));

    const svg = token.svg;
    if (svg) {
      for (const error of checkSvg(svg.toString("utf8")).errors) tokenReasons.push(`${where}: logos/${stem}.svg ${error}`);
    }

    if (tokenReasons.length) {
      reasons.push(...tokenReasons);
      continue;
    }

    const exportRows = [...token.contracts].filter((row) => row.kind !== "native" && row.contractAddress.trim());
    for (const row of exportRows.sort((a, b) => a.chainId.localeCompare(b.chainId))) {
      const network = row.chainId;
      const eligibility = [
        ...(!alphaNetworkSupported(network) ? ["network is not supported by Nobitex Alpha"] : []),
        ...rangoAssessmentReasons(network, row.contractAddress, row.rangoQuote),
        ...(row.liquiditySource !== "dexscreener" || row.liquidityUsd == null || !Number.isFinite(row.liquidityUsd) || row.liquidityUsd <= 0
          ? ["no DexScreener liquidity pool data"] : []),
        ...taxAssessmentReasons(network, row.contractAddress, row.taxCheck),
      ];
      if (eligibility.length) {
        reasons.push(...eligibility.map(reason => `${where} on ${network}: ${reason}`));
        continue;
      }
      if (row.identityError) {
        reasons.push(`${where} on ${network}: ${row.identityError}`);
        continue;
      }
      if (row.rangoRoute !== "yes") {
        reasons.push(`${where} on ${network}: Rango route not confirmed on this network`);
        continue;
      }
      const quote = nativeQuoteForChain(network);
      if (!quote) {
        reasons.push(`${where} on ${network}: no native quote for the chain`);
        continue;
      }
      const contract = row.kind === "native" ? "" : row.contractAddress.trim();
      if (!contract) {
        reasons.push(`${where} on ${network}: missing contract address`);
        continue;
      }
      if (row.decimals === null || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 36) {
        reasons.push(`${where} on ${network}: decimals are not verified`);
        continue;
      }
      rows.push({
        symbol,
        name,
        network,
        contract_address: contract,
        decimals: String(row.decimals),
        ucid: String(ucid),
        fa_name: faName,
        fa_symbol: faSymbol,
        quote,
      });
    }

    if (png) {
      files[`logos/${stem}.png`] = new Uint8Array(png);
      if (svg) files[`logos/${stem}.svg`] = new Uint8Array(svg);
    }
  }

  if (reasons.length || !rows.length) return { reasons: reasons.length ? reasons : ["no rows to export"] };

  const settings = {
    // listing-cli market step reads status, side, and default_slippage_pct from this block (no separate config file).
    currency: { display_precision: FIXED_SETTINGS.displayPrecision, scale: FIXED_SETTINGS.scale },
    market: {
      status: FIXED_SETTINGS.status,
      side: FIXED_SETTINGS.side,
      is_prelaunch: FIXED_SETTINGS.isPrelaunch,
      default_slippage_pct: FIXED_SETTINGS.defaultSlippagePct,
    },
  };
  const yaml = stringify(settings, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" });
  const lines = [TOKENS_CSV_COLUMNS.join(",")];
  for (const row of rows) lines.push(TOKENS_CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  const translations = [...new Map(rows.map(row => [row.symbol.toLowerCase(), {
    key: row.symbol.toLowerCase(), fa: row.fa_name, en: row.name,
  }])).values()];
  return {
    reasons: [],
    folder: {
      files: {
        "tokens.csv": strToU8(`${lines.join("\n")}\n`),
        "settings.yaml": strToU8(yaml),
        "DynamicTranslation.additions.json": strToU8(`${JSON.stringify({ status: "ok", coinTranslations: translations }, null, 2)}\n`),
        "EXPORT-README.txt": strToU8(`Listing Desk export\n\nRun listing-cli/listing.ts and listing-cli/content.ts with this folder.\nOptional content-panel fields remain unset unless you provide content.json overrides.\n\nlogos/: 256x256 PNG and SVG pairs for the selected tokens. Copy these files into the CDN repository's crypto/ folder.\nArtwork uses circular opaque backgrounds and transparent corners. PNGs use compact palettes, with higher quality for gradients. Original vectors are retained when available; other SVGs embed PNG artwork and are not true vector originals.\n\nDynamicTranslation.additions.json: merge coinTranslations by lowercase key into appConfig/DynamicTranslation.json in the CDN repository. This is an additions file, NOT a replacement for the existing configuration. Preserve unrelated entries, serverErrorTranslations and contentTranslations; review existing-key differences before changing them.\n`),
        ...files,
      },
    },
  };
}
