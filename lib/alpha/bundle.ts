// Builds the listing-cli manifest for one desk selection. Validation matches the CLI:
// PNG 256x256 and <150KB, optional SVG under the same safety rules, currency symbols
// left for the CLI to resolve. Unknown review fields stay in desk-review.json.
import { strToU8 } from "fflate";
import { stringify } from "yaml";

import { parseManifest } from "../../listing-cli/src/manifest";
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
  flags: string;
  checkedAt: string;
  onchainName: string;
  onchainSymbol: string;
  rangoSupported: string;
  rangoRoute: string;
  kyberRoute: string;
  kyberImpact1k: string;
  kyberDexes: string;
  dexscreenerPairs: string;
  dexscreenerTopPairUrl: string;
  dexscreenerLiquidityUsd: string;
  dexscreenerVolume24hUsd: string;
  dexscreenerPairCreated: string;
  logoSourceUrl: string;
};

export type BundleTokenInput = {
  canonical: string;
  exchangeName: string;
  faName: string;
  faSymbol: string;
  png: Buffer | null;
  svg: Buffer | null;
  contracts: BundleContract[];
};

export type BundleSource = {
  selectionId: string;
  batchName: string;
  chainMap: ChainMap;
  form: ListingForm;
  tokens: BundleTokenInput[];
};

export type BuiltBundle = {
  yaml: string;
  files: Record<string, Uint8Array>;
  review: { selectionId: string; rows: Record<string, unknown>[] };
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

/** Every problem that blocks the ZIP. Empty means the manifest matches listing-cli. */
export function buildListingBundle(source: BundleSource): { reasons: string[] } | { reasons: []; bundle: BuiltBundle } {
  const reasons: string[] = [];
  const form = source.form;
  const displayPrecision = smallint(form.displayPrecision);
  const scale = smallint(form.scale);
  const slippage = slippageNumber(form.defaultSlippagePct);
  if (displayPrecision === undefined) reasons.push("currency display_precision must be an integer from -32768 to 32767");
  if (scale === undefined) reasons.push("currency scale must be an integer from -32768 to 32767");
  if (!form.withdrawFee) reasons.push("network link withdraw_fee is required");
  if (!form.withdrawMin) reasons.push("network link withdraw_min is required");
  if (!form.withdrawMax) reasons.push("network link withdraw_max is required");
  if (!form.quoteCurrency) reasons.push("market quote_currency (symbol) is required");
  if (!["available", "unavailable", "delisted"].includes(form.status)) reasons.push("market status must be available, unavailable, or delisted");
  if (!["both", "buy_only", "sell_only", "closed"].includes(form.side)) reasons.push("market side must be both, buy_only, sell_only, or closed");
  if (slippage === undefined) reasons.push("market default_slippage_pct must be from 0.1 to 30 with at most 4 decimals");
  if (!source.tokens.length) reasons.push("this selection has no tokens");

  const currencies: Record<string, unknown>[] = [];
  const tokens: Record<string, unknown>[] = [];
  const markets: Record<string, unknown>[] = [];
  const fa: Record<string, { fa_name: string; fa_symbol: string }> = {};
  const files: Record<string, Uint8Array> = {};
  const reviewRows: Record<string, unknown>[] = [];

  for (const token of [...source.tokens].sort((a, b) => a.canonical.localeCompare(b.canonical))) {
    const stem = token.canonical.trim().toLowerCase();
    const where = token.canonical || "(blank symbol)";
    if (!SYMBOL_RE.test(stem)) reasons.push(`${where}: symbol must match ^[a-z0-9_]+$ after lowercasing`);
    const tokenForm = form.tokens[token.canonical] ?? emptyTokenForm(preferredChainId(token.contracts));
    const ucid = positiveInt32(tokenForm.ucid.trim());
    if (ucid === undefined) reasons.push(`${where}: ucid (CoinMarketCap ID) is required and must be a positive integer`);

    if (!token.contracts.length) reasons.push(`${where}: no contract`);
    const chosenId = tokenForm.defaultChainId || preferredChainId(token.contracts);
    const chosen = token.contracts.find((row) => row.chainId === chosenId);
    if (token.contracts.length && !chosen) reasons.push(`${where}: default network is not one of this token's chains`);

    for (const row of token.contracts) {
      const place = `${where} on ${row.chainName || row.chainId}`;
      const mapped = source.chainMap[row.chainId];
      if (!mapped?.adminSymbol) reasons.push(`${place}: chain ${row.chainId} has no admin network symbol`);
      else if (/^\d+$/.test(mapped.adminSymbol)) reasons.push(`${place}: admin network symbol must not be a quoted id; write the symbol, or use a number in the CLI later`);
      if (row.ambiguous) reasons.push(`${place}: ambiguous contract`);
      if (row.kind !== "native" && !row.contractAddress) reasons.push(`${place}: missing contract`);
      if (row.decimals === null || !Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 36) {
        reasons.push(`${place}: decimals are not verified`);
      }
      reviewRows.push({
        symbol: token.canonical,
        chainId: row.chainId,
        chain: row.chainName,
        contractAddress: row.kind === "native" ? "" : row.contractAddress,
        kind: row.kind,
        flags: row.flags,
        checkedAt: row.checkedAt,
        onchainName: row.onchainName,
        onchainSymbol: row.onchainSymbol,
        rangoSupported: row.rangoSupported,
        rangoRoute: row.rangoRoute,
        kyberRoute: row.kyberRoute,
        kyberImpact1k: row.kyberImpact1k,
        kyberDexes: row.kyberDexes,
        dexscreenerPairs: row.dexscreenerPairs,
        dexscreenerTopPairUrl: row.dexscreenerTopPairUrl,
        dexscreenerLiquidityUsd: row.dexscreenerLiquidityUsd,
        dexscreenerVolume24hUsd: row.dexscreenerVolume24hUsd,
        dexscreenerPairCreated: row.dexscreenerPairCreated,
        logoSourceUrl: row.logoSourceUrl,
      });
    }

    const png = token.png;
    if (!png) reasons.push(`${where}: PNG is missing`);
    else {
      try {
        const info = readPng(png);
        if (info.width !== info.height || info.width !== PNG_SIZE) {
          reasons.push(`${where}: PNG is ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE}`);
        }
      } catch (error) {
        reasons.push(`${where}: PNG ${error instanceof Error ? error.message : "is not a PNG"}`);
      }
      if (png.length >= PNG_MAX_BYTES) reasons.push(`${where}: PNG is ${png.length} bytes, must be under ${PNG_MAX_BYTES}`);
    }

    const uploaded = tokenForm.svgText.trim();
    const svg = uploaded ? Buffer.from(uploaded, "utf8") : token.svg;
    if (svg) {
      const checked = checkSvg(svg.toString("utf8"));
      for (const error of checked.errors) reasons.push(`${where}: SVG ${error}`);
    }
    if (chosen && (chosen.kind === "native" || !chosen.contractAddress)) {
      reasons.push(`${where}: default network has no contract address, so the market base_token cannot be filled`);
    }

    if (reasons.length || !chosen || !png) continue;

    const links = token.contracts.map((row) => {
      const link: Record<string, unknown> = {
        network: source.chainMap[row.chainId]!.adminSymbol,
        contract_address: row.kind === "native" ? "" : row.contractAddress,
        decimals: row.decimals,
      };
      if (tokenForm.alias.trim()) link.alias = tokenForm.alias.trim();
      if (tokenForm.withdrawFee) link.withdraw_fee = tokenForm.withdrawFee;
      if (tokenForm.withdrawMin) link.withdraw_min = tokenForm.withdrawMin;
      if (tokenForm.withdrawMax) link.withdraw_max = tokenForm.withdrawMax;
      return link;
    });
    const currency: Record<string, unknown> = {
      symbol: token.canonical,
      name: token.exchangeName.trim() || token.canonical,
      ucid,
      network_links: links,
    };
    if (tokenForm.binanceSymbol.trim()) currency.binance_symbol = tokenForm.binanceSymbol.trim();
    const defaultSymbol = chosen ? source.chainMap[chosen.chainId]?.adminSymbol : "";
    if (defaultSymbol) currency.default_network = defaultSymbol;
    currencies.push(currency);

    const logo: Record<string, string> = { png: `crypto/${stem}.png` };
    if (svg) logo.svg = `crypto/${stem}.svg`;
    tokens.push({
      symbol: stem,
      name: token.exchangeName.trim() || token.canonical,
      chain: chosen?.chainId,
      contractAddress: chosen && chosen.kind !== "native" ? chosen.contractAddress : "",
      decimals: chosen?.decimals ?? undefined,
      logo,
    });
    if (png) files[`crypto/${stem}.png`] = new Uint8Array(png);
    if (svg) files[`crypto/${stem}.svg`] = new Uint8Array(svg);

    const baseToken: Record<string, string> = { contract_address: chosen.contractAddress };
    const alpha = source.chainMap[chosen.chainId]?.alphaNetwork ?? "";
    if (alpha) baseToken.network = alpha;
    markets.push({ base_currency: token.canonical, base_token: baseToken });

    if (token.faName.trim() && token.faSymbol.trim()) {
      fa[token.canonical] = { fa_name: token.faName.trim(), fa_symbol: token.faSymbol.trim() };
    }
  }

  if (reasons.length || displayPrecision === undefined || scale === undefined || slippage === undefined) {
    return { reasons };
  }

  const manifest: Record<string, unknown> = {
    batch: `${source.batchName || "selection"}-${source.selectionId}`.slice(0, 200),
    currency_defaults: { display_precision: displayPrecision, scale },
    network_link_defaults: {
      withdraw_fee: form.withdrawFee,
      withdraw_min: form.withdrawMin,
      withdraw_max: form.withdrawMax,
      deposit_enabled: form.depositEnabled,
      withdraw_enabled: form.withdrawEnabled,
      high_volume_withdraw_enabled: form.highVolumeWithdrawEnabled,
      withdraw_gateway_enabled: form.withdrawGatewayEnabled,
    },
    market_defaults: {
      quote_currency: form.quoteCurrency,
      status: form.status,
      side: form.side,
      is_prelaunch: form.isPrelaunch,
      default_slippage_pct: slippage,
      ...(form.quoteContractAddress ? { quote_contract_address: form.quoteContractAddress } : {}),
    },
    currencies,
    tokens,
    markets,
  };
  if (Object.keys(fa).length) manifest.translations = { fa };

  const parsed = parseManifest(manifest);
  if (!parsed.manifest) return { reasons: parsed.errors };
  const yaml = stringify(manifest);
  const review = { selectionId: source.selectionId, rows: reviewRows };
  return {
    reasons: [],
    bundle: {
      yaml,
      files: {
        "manifest.yaml": strToU8(yaml),
        "desk-review.json": strToU8(`${JSON.stringify(review, null, 2)}\n`),
        ...files,
      },
      review,
    },
  };
}
