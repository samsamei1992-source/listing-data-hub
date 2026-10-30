// Builds the listing-cli batch folder (tokens.csv, settings.yaml, logos/) for one desk
// selection. Validation follows listing-cli/src/batch-folder.ts: one CSV row per
// (symbol, network), PNG 256x256 and <150KB, optional SVG under the same safety rules.
import { strToU8 } from "fflate";
import { stringify } from "yaml";

import { compareDecimal, decimalProblem } from "../../listing-cli/src/manifest";
import { readPng } from "../../listing-cli/src/png";
import { checkSvg } from "../../listing-cli/src/svg";

const PNG_SIZE = 256;
const PNG_MAX_BYTES = 150 * 1024;
const SYMBOL_RE = /^[a-z0-9_]+$/;
const CHAIN_ORDER = [
  "Ethereum",
  "BSC",
  "Base",
  "Arbitrum",
  "Polygon",
  "Optimism",
  "Avalanche",
  "Solana",
  "Tron",
  "TON",
  "Sui",
  "Aptos",
  "linea",
  "Sonic",
  "hyperevm",
];

export type ChainMapEntry = { adminSymbol: string; alphaNetwork: string };
export type ChainMap = Record<string, ChainMapEntry>;

export type ListingTokenForm = {
  ucid: string;
  binanceSymbol: string;
  defaultChainId: string;
  alias: string;
  withdrawFee: string;
  withdrawMin: string;
  withdrawMax: string;
  svgText: string;
  /** The generated Persian name a person confirmed. A different current name needs a new confirmation. */
  faNameConfirmed: string;
};

export type ListingForm = {
  displayPrecision: string;
  scale: string;
  withdrawFee: string;
  withdrawMin: string;
  withdrawMax: string;
  depositEnabled: boolean;
  withdrawEnabled: boolean;
  highVolumeWithdrawEnabled: boolean;
  withdrawGatewayEnabled: boolean;
  quoteCurrency: string;
  status: string;
  side: string;
  isPrelaunch: boolean;
  defaultSlippagePct: string;
  quoteContractAddress: string;
  tokens: Record<string, ListingTokenForm>;
};

export type BundleContract = {
  chainId: string;
  chainName: string;
  kind: "native" | "token";
  contractAddress: string;
  ambiguous: boolean;
  decimals: number | null;
};

export type BundleTokenInput = {
  canonical: string;
  exchangeName: string;
  faName: string;
  faSymbol: string;
  /** `generated` when the desk made the Persian name up; otherwise the exchange that publishes it. */
  faSource: string;
  png: Buffer | null;
  svg: Buffer | null;
  contracts: BundleContract[];
};

export type BundleSource = {
  chainMap: ChainMap;
  form: ListingForm;
  tokens: BundleTokenInput[];
};

export function emptyTokenForm(defaultChainId = ""): ListingTokenForm {
  return {
    ucid: "",
    binanceSymbol: "",
    defaultChainId,
    alias: "",
    withdrawFee: "",
    withdrawMin: "",
    withdrawMax: "",
    svgText: "",
    faNameConfirmed: "",
  };
}

export function emptyListingForm(): ListingForm {
  return {
    displayPrecision: "",
    scale: "",
    withdrawFee: "",
    withdrawMin: "",
    withdrawMax: "",
    depositEnabled: false,
    withdrawEnabled: false,
    highVolumeWithdrawEnabled: false,
    withdrawGatewayEnabled: false,
    quoteCurrency: "",
    status: "available",
    side: "both",
    isPrelaunch: false,
    defaultSlippagePct: "",
    quoteContractAddress: "",
    tokens: {},
  };
}

export function preferredChainId(contracts: Array<{ chainId: string; chainName: string }>): string {
  const ranked = [...contracts].sort((a, b) => chainRank(a.chainName) - chainRank(b.chainName) || a.chainId.localeCompare(b.chainId));
  return ranked[0]?.chainId ?? "";
}

function chainRank(name: string): number {
  const index = CHAIN_ORDER.indexOf(name);
  return index === -1 ? 100 : index;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function parseListingForm(value: unknown): ListingForm | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<ListingForm>;
  const base = emptyListingForm();
  const tokens: Record<string, ListingTokenForm> = {};
  if (raw.tokens && typeof raw.tokens === "object" && !Array.isArray(raw.tokens)) {
    for (const [symbol, row] of Object.entries(raw.tokens)) {
      if (!row || typeof row !== "object") return null;
      const token = row as Partial<ListingTokenForm>;
      const svgText = text(token.svgText);
      if (svgText.length > 500_000) return null;
      tokens[symbol] = {
        ucid: text(token.ucid).trim(),
        binanceSymbol: text(token.binanceSymbol),
        defaultChainId: text(token.defaultChainId).trim(),
        alias: text(token.alias),
        withdrawFee: text(token.withdrawFee).trim(),
        withdrawMin: text(token.withdrawMin).trim(),
        withdrawMax: text(token.withdrawMax).trim(),
        svgText,
        faNameConfirmed: text(token.faNameConfirmed).trim(),
      };
    }
  }
  return {
    ...base,
    displayPrecision: text(raw.displayPrecision).trim(),
    scale: text(raw.scale).trim(),
    withdrawFee: text(raw.withdrawFee).trim(),
    withdrawMin: text(raw.withdrawMin).trim(),
    withdrawMax: text(raw.withdrawMax).trim(),
    depositEnabled: bool(raw.depositEnabled, false),
    withdrawEnabled: bool(raw.withdrawEnabled, false),
    highVolumeWithdrawEnabled: bool(raw.highVolumeWithdrawEnabled, false),
    withdrawGatewayEnabled: bool(raw.withdrawGatewayEnabled, false),
    quoteCurrency: text(raw.quoteCurrency).trim(),
    status: text(raw.status).trim() || "available",
    side: text(raw.side).trim() || "both",
    isPrelaunch: bool(raw.isPrelaunch, false),
    defaultSlippagePct: text(raw.defaultSlippagePct).trim(),
    quoteContractAddress: text(raw.quoteContractAddress).trim(),
    tokens,
  };
}

export function parseChainMap(value: unknown): ChainMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const map: ChainMap = {};
  for (const [id, row] of Object.entries(value)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const entry = row as Partial<ChainMapEntry>;
    map[id] = { adminSymbol: text(entry.adminSymbol).trim(), alphaNetwork: text(entry.alphaNetwork).trim() };
  }
  return map;
}

function smallint(raw: string): number | undefined {
  if (!/^-?\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -32768 || n > 32767) return undefined;
  return n;
}

function positiveInt32(raw: string): number | undefined {
  if (!/^[1-9]\d*$/.test(raw)) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n > 2147483647) return undefined;
  return n;
}

function slippageNumber(raw: string): number | undefined {
  if (!/^\d+(\.\d{1,4})?$/.test(raw)) return undefined;
  const n = Number(raw);
  if (!(n >= 0.1 && n <= 30)) return undefined;
  return n;
}

function decimalError(label: string, raw: string): string | undefined {
  if (!raw) return `${label} is required`;
  const problem = decimalProblem(raw);
  return problem ? `${label} ${problem}` : undefined;
}

function singleLine(raw: string): boolean {
  return raw.length > 0 && raw.length <= 255 && !/[\r\n]/.test(raw) && raw === raw.trim();
}

/** RFC 4180 cell: quoted only when it holds a comma, quote, or line break. */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** tokens.csv header. The first eight are required by listing-cli; the rest are its per-row overrides. */
export const TOKENS_CSV_COLUMNS = [
  "symbol",
  "name",
  "network",
  "contract_address",
  "decimals",
  "ucid",
  "fa_name",
  "fa_symbol",
  "binance_symbol",
  "default_network",
  "alias",
  "withdraw_fee",
  "withdraw_min",
  "withdraw_max",
] as const;

type CsvRow = Record<(typeof TOKENS_CSV_COLUMNS)[number], string>;

export type BatchFolder = { files: Record<string, Uint8Array> };

/** Every problem that blocks the ZIP, one line per row or setting. Empty means listing-cli can load the folder. */
export function buildBatchFolder(source: BundleSource): { reasons: string[] } | { reasons: []; folder: BatchFolder } {
  const reasons: string[] = [];
  const form = source.form;
  const displayPrecision = smallint(form.displayPrecision);
  const scale = smallint(form.scale);
  const slippage = slippageNumber(form.defaultSlippagePct);
  if (displayPrecision === undefined) reasons.push("settings: currency display_precision must be an integer from -32768 to 32767");
  if (scale === undefined) reasons.push("settings: currency scale must be an integer from -32768 to 32767");
  const linkErrors = [
    decimalError("withdraw_fee", form.withdrawFee),
    decimalError("withdraw_min", form.withdrawMin),
    decimalError("withdraw_max", form.withdrawMax),
  ].filter((error): error is string => Boolean(error));
  for (const error of linkErrors) reasons.push(`settings: network_link ${error}`);
  if (!linkErrors.length && compareDecimal(form.withdrawMin, form.withdrawMax) > 0) {
    reasons.push(`settings: network_link withdraw_min ${form.withdrawMin} is greater than withdraw_max ${form.withdrawMax}`);
  }
  if (!singleLine(form.quoteCurrency) || /^\d+$/.test(form.quoteCurrency)) reasons.push("settings: quote must be a currency symbol");
  if (!["available", "unavailable", "delisted"].includes(form.status)) reasons.push("settings: market status must be available, unavailable, or delisted");
  if (!["both", "buy_only", "sell_only", "closed"].includes(form.side)) reasons.push("settings: market side must be both, buy_only, sell_only, or closed");
  if (slippage === undefined) reasons.push("settings: market default_slippage_pct must be from 0.1 to 30 with at most 4 decimals");
  if (!source.tokens.length) reasons.push("this selection has no tokens");

  const rows: CsvRow[] = [];
  const files: Record<string, Uint8Array> = {};

  for (const token of [...source.tokens].sort((a, b) => a.canonical.localeCompare(b.canonical))) {
    const symbol = token.canonical.trim();
    const stem = symbol.toLowerCase();
    const where = symbol || "(blank symbol)";
    const before = reasons.length;
    if (!SYMBOL_RE.test(stem)) reasons.push(`${where}: symbol must match ^[a-z0-9_]+$ after lowercasing`);
    const tokenForm = form.tokens[token.canonical] ?? emptyTokenForm(preferredChainId(token.contracts));
    const ucid = positiveInt32(tokenForm.ucid);
    if (ucid === undefined) reasons.push(`${where}: ucid (CoinMarketCap ID) is required and must be a positive integer`);
    const name = token.exchangeName.trim() || symbol;
    if (!singleLine(name)) reasons.push(`${where}: name must be one line of at most 255 characters`);
    const faName = token.faName.trim();
    const faSymbol = token.faSymbol.trim();
    if (!faName) reasons.push(`${where}: fa_name is missing`);
    else if (token.faSource === "generated" && tokenForm.faNameConfirmed !== faName) {
      reasons.push(`${where}: fa_name "${faName}" is generated; confirm it in the listing form`);
    }
    if (!faSymbol) reasons.push(`${where}: fa_symbol is missing`);
    const binanceSymbol = tokenForm.binanceSymbol.trim();
    if (binanceSymbol && !singleLine(binanceSymbol)) reasons.push(`${where}: binance_symbol must be one line of at most 255 characters`);
    const alias = tokenForm.alias.trim();
    if (alias && !singleLine(alias)) reasons.push(`${where}: alias must be one line of at most 255 characters`);
    const overrides = [
      tokenForm.withdrawFee ? decimalError("withdraw_fee override", tokenForm.withdrawFee) : undefined,
      tokenForm.withdrawMin ? decimalError("withdraw_min override", tokenForm.withdrawMin) : undefined,
      tokenForm.withdrawMax ? decimalError("withdraw_max override", tokenForm.withdrawMax) : undefined,
    ].filter((error): error is string => Boolean(error));
    for (const error of overrides) reasons.push(`${where}: ${error}`);
    if (!overrides.length && !linkErrors.length && (tokenForm.withdrawMin || tokenForm.withdrawMax)) {
      const min = tokenForm.withdrawMin || form.withdrawMin;
      const max = tokenForm.withdrawMax || form.withdrawMax;
      if (compareDecimal(min, max) > 0) reasons.push(`${where}: withdraw_min ${min} is greater than withdraw_max ${max}`);
    }

    if (!token.contracts.length) reasons.push(`${where}: no contract`);
    const defaultId = tokenForm.defaultChainId || preferredChainId(token.contracts);
    const chosen = token.contracts.find((row) => row.chainId === defaultId);
    if (token.contracts.length && !chosen) reasons.push(`${where}: default network is not one of this token's chains`);
    const ordered = [...token.contracts].sort((a, b) => Number(b === chosen) - Number(a === chosen));
    const seen = new Set<string>();
    const tokenRows: CsvRow[] = [];
    for (const row of ordered) {
      const place = `${where} on ${row.chainName || row.chainId}`;
      const network = source.chainMap[row.chainId]?.adminSymbol ?? "";
      if (!network) reasons.push(`${place}: chain ${row.chainId} has no admin network symbol`);
      else if (/^\d+$/.test(network) || !singleLine(network)) reasons.push(`${place}: admin network symbol "${network}" must be a Network symbol, not an id`);
      else if (seen.has(network)) reasons.push(`${place}: admin network ${network} is used by two of this token's chains`);
      seen.add(network);
      if (row.ambiguous) reasons.push(`${place}: ambiguous contract`);
      const contract = row.kind === "native" ? "" : row.contractAddress.trim();
      if (!contract) reasons.push(`${place}: contract_address is blank (native coins are out of scope for listing-cli)`);
      else if (!singleLine(contract)) reasons.push(`${place}: contract_address must be one line of at most 255 characters`);
      if (row.decimals === null || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 36) {
        reasons.push(`${place}: decimals are not verified`);
      }
      tokenRows.push({
        symbol,
        name,
        network,
        contract_address: contract,
        decimals: String(row.decimals ?? ""),
        ucid: String(ucid ?? ""),
        fa_name: faName,
        fa_symbol: faSymbol,
        binance_symbol: binanceSymbol,
        default_network: chosen ? (source.chainMap[chosen.chainId]?.adminSymbol ?? "") : "",
        alias,
        withdraw_fee: tokenForm.withdrawFee,
        withdraw_min: tokenForm.withdrawMin,
        withdraw_max: tokenForm.withdrawMax,
      });
    }

    const png = token.png;
    if (!png) reasons.push(`${where}: logos/${stem}.png is missing`);
    else {
      try {
        const info = readPng(png);
        if (info.width !== info.height || info.width !== PNG_SIZE) {
          reasons.push(`${where}: logos/${stem}.png is ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE}`);
        }
      } catch (error) {
        reasons.push(`${where}: logos/${stem}.png ${error instanceof Error ? error.message : "is not a PNG"}`);
      }
      if (png.length >= PNG_MAX_BYTES) reasons.push(`${where}: logos/${stem}.png is ${png.length} bytes, must be under ${PNG_MAX_BYTES}`);
    }

    const uploaded = tokenForm.svgText.trim();
    const svg = uploaded ? Buffer.from(uploaded, "utf8") : token.svg;
    if (svg) {
      for (const error of checkSvg(svg.toString("utf8")).errors) reasons.push(`${where}: logos/${stem}.svg ${error}`);
    }

    if (reasons.length > before || !png) continue;
    rows.push(...tokenRows);
    files[`logos/${stem}.png`] = new Uint8Array(png);
    if (svg) files[`logos/${stem}.svg`] = new Uint8Array(svg);
  }

  if (reasons.length || displayPrecision === undefined || scale === undefined || slippage === undefined) {
    return { reasons };
  }

  const market: Record<string, unknown> = {
    status: form.status,
    side: form.side,
    is_prelaunch: form.isPrelaunch,
    default_slippage_pct: slippage,
  };
  if (form.quoteContractAddress) market.quote_contract_address = form.quoteContractAddress;
  const settings = {
    quote: form.quoteCurrency,
    currency: { display_precision: displayPrecision, scale },
    network_link: {
      withdraw_fee: form.withdrawFee,
      withdraw_min: form.withdrawMin,
      withdraw_max: form.withdrawMax,
      deposit_enabled: form.depositEnabled,
      withdraw_enabled: form.withdrawEnabled,
      high_volume_withdraw_enabled: form.highVolumeWithdrawEnabled,
      withdraw_gateway_enabled: form.withdrawGatewayEnabled,
    },
    market,
  };
  // Decimal amounts stay quoted strings so YAML does not turn "0.10" into a float.
  const yaml = stringify(settings, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" });
  const lines = [TOKENS_CSV_COLUMNS.join(",")];
  for (const row of rows) lines.push(TOKENS_CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  return {
    reasons: [],
    folder: {
      files: {
        "tokens.csv": strToU8(`${lines.join("\n")}\n`),
        "settings.yaml": strToU8(yaml),
        ...files,
      },
    },
  };
}
