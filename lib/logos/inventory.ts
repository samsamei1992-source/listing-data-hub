import { readFileSync } from "node:fs";
import { join } from "node:path";

export type CdnFile = {
  symbol: string;
  pngPath: string;
  svgPath: string;
  blackVariant: string;
};

let cache: Map<string, CdnFile> | null = null;

function splitCsv(line: string): string[] {
  return line.split(",");
}

/** Case-insensitive inventory of files already in the company CDN repo. */
export function cdnInventory(): Map<string, CdnFile> {
  if (cache) return cache;
  const raw = readFileSync(join(process.cwd(), "data/cdn_logos.csv"), "utf8");
  const map = new Map<string, CdnFile>();
  for (const line of raw.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const [symbol, pngPath, svgPath, blackVariant] = splitCsv(line);
    if (!symbol) continue;
    map.set(symbol.toLowerCase(), {
      symbol,
      pngPath: pngPath ?? "",
      svgPath: svgPath ?? "",
      blackVariant: blackVariant ?? "",
    });
  }
  cache = map;
  return map;
}

/** CDN file stem for a desk canonical. Multipliers are already folded into that canonical. */
export function cdnSymbol(canonical: string): string {
  return canonical.trim().toLowerCase();
}

export function lookupCdn(canonical: string): CdnFile | null {
  return cdnInventory().get(cdnSymbol(canonical)) ?? null;
}
