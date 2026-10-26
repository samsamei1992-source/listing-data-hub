import type { ChecklistRow, Tri } from "./types";

const PERSIAN = /[\u0600-\u06FF]/;

export function hasPersian(value: string): boolean {
  return PERSIAN.test(value);
}

export function clip(value: string, max = 160): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** ABI dynamic string, or a right-padded bytes32 ticker. Empty and non-text stay null. */
export function decodeAbiString(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const body = hex.trim().toLowerCase().replace(/^0x/, "");
  if (!body || !/^[0-9a-f]*$/.test(body) || body.length % 2 !== 0) return null;
  const bytes = new Uint8Array(body.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  if (bytes.length >= 64) {
    const offset = readWord(bytes, 0);
    if (offset != null && offset >= 0 && offset + 32 <= bytes.length) {
      const length = readWord(bytes, offset);
      if (length != null && length >= 0 && length <= 256 && offset + 32 + length <= bytes.length) {
        return cleanText(bytes.slice(offset + 32, offset + 32 + length));
      }
    }
  }
  if (bytes.length === 32) return cleanText(bytes);
  return null;
}

function readWord(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 32 > bytes.length) return null;
  let value = 0;
  for (let i = 0; i < 32; i += 1) {
    value = value * 256 + bytes[offset + i];
    if (value > 10_000) return null;
  }
  return value;
}

function cleanText(bytes: Uint8Array): string | null {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end -= 1;
  if (end === 0) return null;
  for (let i = 0; i < end; i += 1) {
    const byte = bytes[i];
    if (byte < 32 || byte > 126) return null;
  }
  const text = new TextDecoder().decode(bytes.slice(0, end)).trim();
  return text || null;
}

export function symbolsMatch(onchain: string, listed: string): boolean {
  const left = onchain.trim().toUpperCase();
  const right = listed.trim().toUpperCase();
  return left !== "" && right !== "" && left === right;
}

export function priceImpactPct(amountInUsd: unknown, amountOutUsd: unknown): string | null {
  const inbound = typeof amountInUsd === "number" ? amountInUsd : Number(amountInUsd);
  const outbound = typeof amountOutUsd === "number" ? amountOutUsd : Number(amountOutUsd);
  if (!Number.isFinite(inbound) || !Number.isFinite(outbound) || inbound <= 0) return null;
  const pct = ((inbound - outbound) / inbound) * 100;
  return Number.isFinite(pct) ? pct.toFixed(2) : null;
}

/** Whole-token raw amount scaled so the notional is about `targetUsd`. */
export function scaleAmount(oneToken: bigint, amountInUsd: number, targetUsd = 1000): bigint | null {
  if (oneToken <= BigInt(0) || !Number.isFinite(amountInUsd) || amountInUsd <= 0) return null;
  const micro = BigInt(Math.round(amountInUsd * 1_000_000));
  if (micro <= BigInt(0)) return null;
  const scaled = (oneToken * BigInt(targetUsd) * BigInt(1_000_000)) / micro;
  return scaled > BigInt(0) ? scaled : null;
}

export function numText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return "";
}

export function dayFromMs(value: unknown): string {
  const stamp = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return "";
  const date = new Date(stamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

export type FaHit = {
  exchange: string;
  symbol: string;
  faName: string;
  faSymbol: string;
  enName: string;
};

const FA_ORDER = ["nobitex", "wallex", "bitpin", "tabdeal"];

export function chooseFa(canonical: string, hits: FaHit[]): { faName: string; faSymbol: string; faSource: string; enName: string } {
  const wanted = canonical.trim().toUpperCase();
  const mine = hits.filter((hit) => hit.symbol.trim().toUpperCase() === wanted);
  for (const exchange of FA_ORDER) {
    const hit = mine.find((row) => row.exchange === exchange && hasPersian(row.faName));
    if (!hit) continue;
    return {
      faName: hit.faName.trim(),
      faSymbol: hasPersian(hit.faSymbol) ? hit.faSymbol.trim() : "",
      faSource: exchange,
      enName: hit.enName.trim(),
    };
  }
  const english = mine.find((hit) => hit.enName.trim());
  return { faName: "", faSymbol: "", faSource: "none", enName: english?.enName.trim() ?? "" };
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function parseWallexCurrencies(payload: unknown): FaHit[] {
  const result = obj(obj(payload).result);
  const hits: FaHit[] = [];
  for (const value of Object.values(result)) {
    const row = obj(value);
    const symbol = String(row.key ?? "").trim();
    if (!symbol) continue;
    hits.push({
      exchange: "wallex",
      symbol,
      faName: String(row.name ?? ""),
      faSymbol: "",
      enName: String(row.name_en ?? ""),
    });
  }
  return hits;
}

export function parseBitpinCurrencies(payload: unknown): FaHit[] {
  const list = Array.isArray(payload) ? payload : Array.isArray(obj(payload).results) ? (obj(payload).results as unknown[]) : [];
  const hits: FaHit[] = [];
  for (const value of list) {
    const row = obj(value);
    const symbol = String(row.code ?? "").trim();
    if (!symbol) continue;
    hits.push({
      exchange: "bitpin",
      symbol,
      faName: String(row.title_fa ?? ""),
      faSymbol: "",
      enName: String(row.title ?? ""),
    });
  }
  return hits;
}

/** Nobitex content catalog. `faName` is the Persian display name. `altSymbol` is a Latin alias, not a Persian ticker. */
export function parseNobitexCurrencies(payload: unknown): FaHit[] {
  const data = Array.isArray(obj(payload).data) ? (obj(payload).data as unknown[]) : [];
  const hits: FaHit[] = [];
  for (const value of data) {
    const row = obj(value);
    const symbol = String(row.symbol ?? "").trim();
    if (!symbol) continue;
    const alt = String(row.altSymbol ?? "");
    hits.push({
      exchange: "nobitex",
      symbol,
      faName: String(row.faName ?? ""),
      faSymbol: hasPersian(alt) ? alt : "",
      enName: String(row.name ?? ""),
    });
  }
  return hits;
}

/** Tabdeal treasury static map. `representation_name` is the Persian display name. `symbol` stays Latin. */
export function parseTabdealCurrencies(payload: unknown): FaHit[] {
  const root = obj(payload);
  const hits: FaHit[] = [];
  for (const [key, value] of Object.entries(root)) {
    const row = obj(value);
    const faName = String(row.representation_name ?? row.name_fa ?? "");
    if (!faName && !row.name) continue;
    const symbol = String(row.symbol ?? key).trim();
    if (!symbol || symbol === "message") continue;
    hits.push({
      exchange: "tabdeal",
      symbol,
      faName,
      faSymbol: "",
      enName: String(row.name ?? ""),
    });
  }
  return hits;
}

export function parseNobitexOptions(payload: unknown): FaHit[] {
  const coins = Array.isArray(obj(payload).coins) ? (obj(payload).coins as unknown[]) : [];
  const hits: FaHit[] = [];
  for (const value of coins) {
    const row = obj(value);
    const symbol = String(row.coin ?? "").trim();
    if (!symbol) continue;
    const faName = String(row.faName ?? row.fa_name ?? "");
    const name = String(row.name ?? "");
    const stdName = String(row.stdName ?? "");
    hits.push({
      exchange: "nobitex",
      symbol,
      faName: hasPersian(faName) ? faName : hasPersian(name) ? name : "",
      faSymbol: hasPersian(stdName) ? stdName : "",
      enName: hasPersian(name) ? stdName : name,
    });
  }
  return hits;
}

export type DexPair = {
  chainId?: string;
  dexId?: string;
  url?: string;
  baseToken?: { address?: string };
  quoteToken?: { address?: string };
  liquidity?: { usd?: unknown };
  volume?: { h24?: unknown };
  pairCreatedAt?: unknown;
};

function sameAddress(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (left.startsWith("0x") || left.startsWith("0X") || right.startsWith("0x") || right.startsWith("0X")) {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

export function pickDexPairs(pairs: DexPair[], chainId: string, address: string): {
  count: number;
  topUrl: string;
  topDex: string;
  liquidity: string;
  volume: string;
  created: string;
} {
  const matched = pairs.filter((pair) => {
    if ((pair.chainId ?? "") !== chainId) return false;
    return sameAddress(pair.baseToken?.address ?? "", address) || sameAddress(pair.quoteToken?.address ?? "", address);
  });
  const ranked = [...matched].sort((a, b) => Number(b.liquidity?.usd ?? 0) - Number(a.liquidity?.usd ?? 0));
  const top = ranked[0];
  return {
    count: matched.length,
    topUrl: top?.url ?? "",
    topDex: top?.dexId ?? "",
    liquidity: top ? numText(top.liquidity?.usd) : "",
    volume: top ? numText(top.volume?.h24) : "",
    created: top ? dayFromMs(top.pairCreatedAt) : "",
  };
}

export function kyberDexes(route: unknown): string {
  const found: string[] = [];
  const seen = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (typeof row.exchange === "string" && row.exchange && !seen.has(row.exchange)) {
      seen.add(row.exchange);
      found.push(row.exchange);
    }
    for (const item of Object.values(row)) walk(item);
  };
  walk(route);
  return found.join("|");
}

export type FlagInput = {
  checked: boolean;
  ambiguous: boolean;
  contractAddress: string;
  decimals: string;
  decimalsNote: string;
  name: string;
  nameNote: string;
  onchainSymbol: string;
  canonical: string;
  faSource: string;
  catalogLoaded: boolean;
  logoStatus: string;
  rangoError: string;
  kyberError: string;
  dexError: string;
  dexCapped: boolean;
};

export function buildFlags(input: FlagInput): string {
  if (!input.checked) return "";
  const flags: string[] = [];
  if (!input.contractAddress) flags.push("no_contract");
  if (input.ambiguous) flags.push("ambiguous_contract");
  if (input.onchainSymbol && !symbolsMatch(input.onchainSymbol, input.canonical)) {
    flags.push(`symbol_mismatch:${input.onchainSymbol}`);
  }
  if (!input.name) flags.push(input.nameNote ? `name_unread:${clip(input.nameNote, 120)}` : "name_unread");
  if (!input.decimals) flags.push(input.decimalsNote ? `decimals_unread:${clip(input.decimalsNote, 120)}` : "decimals_unread");
  if (input.catalogLoaded && input.faSource === "none") flags.push("fa_missing");
  if (input.logoStatus === "missing") flags.push("logo_missing");
  if (input.logoStatus === "ambiguous") flags.push("logo_ambiguous");
  if (input.logoStatus === "unchecked" || input.logoStatus === "") flags.push("logo_unchecked");
  if (input.rangoError) flags.push(`rango:${clip(input.rangoError, 120)}`);
  if (input.kyberError) flags.push(`kyber:${clip(input.kyberError, 120)}`);
  if (input.dexError) flags.push(`dexscreener:${clip(input.dexError, 120)}`);
  if (input.dexCapped) flags.push("dexscreener_capped");
  return flags.join(";");
}

function flagHas(flags: string, name: string): boolean {
  return flags.split(";").some((part) => part === name || part.startsWith(`${name}:`));
}

export function verdicts(row: Pick<
  ChecklistRow,
  | "checkedAt"
  | "flags"
  | "rangoRoute"
  | "kyberRoute"
  | "dexscreenerPairs"
>): { info: Tri; dex: Tri; screen: Tri } {
  if (!row.checkedAt) return { info: "unchecked", dex: "unchecked", screen: "unchecked" };
  let info: Tri = "pass";
  if (flagHas(row.flags, "symbol_mismatch") || flagHas(row.flags, "logo_missing")) info = "fail";
  else if (
    flagHas(row.flags, "ambiguous_contract") ||
    flagHas(row.flags, "fa_missing") ||
    flagHas(row.flags, "decimals_unread") ||
    flagHas(row.flags, "name_unread") ||
    flagHas(row.flags, "no_contract") ||
    flagHas(row.flags, "logo_unchecked") ||
    flagHas(row.flags, "logo_ambiguous")
  ) {
    info = "warn";
  }
  const routes = [row.rangoRoute, row.kyberRoute];
  let dex: Tri = "warn";
  if (routes.includes("yes")) dex = "pass";
  else if (routes.every((value) => value === "no")) dex = "fail";
  let screen: Tri = "warn";
  if (row.dexscreenerPairs === "") screen = "warn";
  else if (Number(row.dexscreenerPairs) > 0) screen = "pass";
  else if (row.dexscreenerPairs === "0") screen = "fail";
  return { info, dex, screen };
}

function cell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export const CSV_HEADER = [
  "symbol",
  "name",
  "fa_name",
  "fa_symbol",
  "fa_source",
  "fa_symbol_source",
  "network",
  "contract_address",
  "decimals",
  "logo_path",
  "logo_status",
  "rango_supported",
  "rango_route",
  "kyber_route",
  "kyber_impact_1k",
  "kyber_dexes",
  "dexscreener_pairs",
  "dexscreener_top_pair_url",
  "dexscreener_liquidity_usd",
  "dexscreener_volume_24h_usd",
  "dexscreener_pair_created",
  "flags",
  "onchain_symbol",
  "exchange_name",
  "checked_at",
];

export function toChecklistCsv(rows: ChecklistRow[]): string {
  const lines = [CSV_HEADER.join(",")];
  for (const row of rows) {
    const values = [
      row.canonical,
      row.name,
      row.faName,
      row.faSymbol,
      row.faSource,
      row.faSymbolSource,
      row.network,
      row.contractAddress,
      row.decimals,
      row.logoPath,
      row.logoStatus,
      row.rangoSupported,
      row.rangoRoute,
      row.kyberRoute,
      row.kyberImpact1k,
      row.kyberDexes,
      row.dexscreenerPairs,
      row.dexscreenerTopPairUrl,
      row.dexscreenerLiquidityUsd,
      row.dexscreenerVolume24hUsd,
      row.dexscreenerPairCreated,
      row.flags,
      row.onchainSymbol,
      row.exchangeName,
      row.checkedAt,
    ];
    lines.push(values.map((value) => cell(value)).join(","));
  }
  return `${lines.join("\n")}\n`;
}
