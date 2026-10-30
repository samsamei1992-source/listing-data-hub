import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Ourbit prediction markets are `~~…YES` / `~~…NO` and are not tokens. */
export function isPredictionMarket(symbol: string): boolean {
  return symbol.toUpperCase().includes("~~");
}

/** A 429, 5xx, or a dropped connection. That is not "we looked and there is no logo". */
export function isTransientLogoError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/HTTP 429\b/.test(message)) return true;
  if (/HTTP 5\d\d\b/.test(message)) return true;
  if (/timed out|timeout|network|fetch failed|ECONN|ENOTFOUND|aborted|socket/i.test(message)) return true;
  return false;
}

export function logoFailureAction(error: unknown): "retry" | "missing" {
  return isTransientLogoError(error) ? "retry" : "missing";
}

export class LogoRetry extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LogoRetry";
  }
}

export type AddressHit = { address: string; source: string };

/**
 * Ambiguous contracts stay in review unless exactly one source resolves a single address.
 * Two sources that disagree, or one source with two addresses, is still a review.
 */
export function soleResolvedAddress(hits: AddressHit[]): { address: string; source: string } | null {
  const byAddress = new Map<string, string>();
  for (const hit of hits) {
    const key = hit.address.trim().toLowerCase();
    if (!key) continue;
    const previous = byAddress.get(key);
    if (!previous) byAddress.set(key, hit.source);
  }
  if (byAddress.size !== 1) return null;
  const [address, source] = [...byAddress.entries()][0] ?? [];
  if (!address || !source) return null;
  return { address, source };
}

let stockSymbols: Set<string> | null = null;

function csvCells(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current);
  return out;
}

/** Symbols the audit marked as tokenized stocks. Contract art for these is the issuer, not the company. */
export function tokenizedStockSymbols(): Set<string> {
  if (stockSymbols) return stockSymbols;
  const found = new Set<string>();
  try {
    const raw = readFileSync(join(process.cwd(), "data/missing-logos.csv"), "utf8");
    const [header, ...lines] = raw.split(/\r?\n/);
    const columns = csvCells(header ?? "");
    const symbolAt = columns.indexOf("symbol");
    const kindAt = columns.indexOf("kind");
    for (const line of lines) {
      if (!line.trim()) continue;
      const cell = csvCells(line);
      if ((cell[kindAt] ?? "") !== "tokenized_stock") continue;
      const symbol = (cell[symbolAt] ?? "").trim().toUpperCase();
      if (symbol) found.add(symbol);
    }
  } catch {
    // The seed file is optional at runtime. The name check still applies.
  }
  stockSymbols = found;
  return found;
}

export function isStockPerp(symbol: string, name = ""): boolean {
  if (/dinari|tokenized stock|xstock/i.test(name)) return true;
  return tokenizedStockSymbols().has(symbol.trim().toUpperCase());
}

export type LogoPlan =
  | { action: "skip" }
  | { action: "review"; reason: string }
  | { action: "fetch"; address: string; chain: string; resolvedBy: string | null };

export function planLogoLookup(input: {
  symbol: string;
  name?: string;
  ambiguous: boolean;
  contracts: { chain: string; address: string }[];
  resolved: AddressHit[];
}): LogoPlan {
  if (isPredictionMarket(input.symbol)) return { action: "skip" };
  if (isStockPerp(input.symbol, input.name ?? "")) {
    return { action: "review", reason: "stock perp: contract art is not the company logo" };
  }
  if (input.ambiguous) {
    const sole = soleResolvedAddress(input.resolved);
    const match = sole
      ? input.contracts.find((item) => item.address.toLowerCase() === sole.address.toLowerCase())
      : undefined;
    if (sole && match) {
      return { action: "fetch", address: match.address, chain: match.chain, resolvedBy: sole.source };
    }
    return { action: "review", reason: "ambiguous contract" };
  }
  const first = input.contracts[0];
  return {
    action: "fetch",
    address: first?.address ?? "",
    chain: first?.chain ?? "",
    resolvedBy: null,
  };
}
