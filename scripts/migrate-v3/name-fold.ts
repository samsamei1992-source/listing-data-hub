/** Filler words dropped before two English names are treated as different tokens. */
const FILLER = new Set([
  "the",
  "network",
  "networks",
  "protocol",
  "protocols",
  "token",
  "tokens",
  "coin",
  "coins",
  "finance",
  "labs",
  "lab",
  "ai",
  "x",
]);

/**
 * Fold case and punctuation, then drop filler words.
 * "Immutable X" and "The Graph" meet "Immutable" and "Graph".
 * A name that is only filler keeps its last word, so "X" stays "x".
 */
export function fillerNameKey(value: string): string {
  const words = value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const kept = words.filter((word) => !FILLER.has(word));
  const basis = kept.length > 0 ? kept : words.slice(-1);
  return basis.join("");
}

/** Case and punctuation only, the same fold as a single spelling with a space removed. */
export function compactNameKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** True when two spellings are one name: same letters, or the same after filler words are removed. */
export function sameSpelling(left: string, right: string): boolean {
  const leftCompact = compactNameKey(left);
  const rightCompact = compactNameKey(right);
  if (leftCompact && leftCompact === rightCompact) return true;
  const leftFiller = fillerNameKey(left);
  const rightFiller = fillerNameKey(right);
  return Boolean(leftFiller) && leftFiller === rightFiller;
}

/** True when every name group is the same asset because different source tickers share a contract. */
export function groupsShareOneContract(groups: Set<string>[], contracts: Map<string, Set<string>>): boolean {
  if (groups.length < 2) return false;
  const canonicals = new Set<string>();
  for (const group of groups) for (const canonical of group) canonicals.add(canonical);
  if (canonicals.size < 2) return false;

  const parent = groups.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index]!)));
  const union = (left: number, right: number) => {
    parent[find(left)] = find(right);
  };
  const shares = (left: string, right: string) => {
    if (left === right) return false;
    const a = contracts.get(left);
    const b = contracts.get(right);
    if (!a || !b) return false;
    for (const key of a) if (b.has(key)) return true;
    return false;
  };
  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      let linked = false;
      for (const left of groups[i] ?? []) {
        for (const right of groups[j] ?? []) {
          if (shares(left, right)) linked = true;
        }
      }
      if (linked) union(i, j);
    }
  }
  const root = find(0);
  return groups.every((_, index) => find(index) === root);
}

export type CatalogNameRow = {
  symbol: string;
  faName: string | null;
  faSymbol: string | null;
  enName: string | null;
  checkedAt: Date;
};

/**
 * After a ticker merge, an exchange can have two catalog names for one asset.
 * Keep the name on the ticker that exchange lists now (the asset symbol when that ticker is listed).
 * Drop names that belong only to the old ticker. A disagreement that is not that merge stays unresolved.
 */
export function chooseMergedCatalogName<T extends CatalogNameRow>(
  rows: T[],
  assetSymbol: string,
  listedTickers: Set<string>,
  aliases: Map<string, string>,
): { kept: T; dropped: T[]; updatedAt: Date } | null {
  const signature = (row: T) => JSON.stringify([row.faName, row.faSymbol, row.enName]);
  if (new Set(rows.map(signature)).size <= 1) return null;
  const winner = assetSymbol.toUpperCase();
  const isOld = (symbol: string) => {
    const folded = aliases.get(symbol);
    return folded != null && folded.toUpperCase() === winner && symbol.toUpperCase() !== winner;
  };
  const listed = rows.filter((row) => listedTickers.has(row.symbol.toUpperCase()));
  const pool = listed.length > 0 ? listed : rows;
  let current = pool.filter((row) => row.symbol.toUpperCase() === winner);
  if (current.length === 0) current = pool.filter((row) => !isOld(row.symbol));
  if (current.length === 0) return null;
  if (new Set(current.map(signature)).size > 1) return null;
  const keptSignature = signature(current[0]!);
  if (rows.some((row) => !isOld(row.symbol) && signature(row) !== keptSignature)) return null;
  const dropped = rows.filter((row) => isOld(row.symbol));
  if (dropped.length === 0) return null;
  const updatedAt = current.reduce((latest, row) => (row.checkedAt > latest ? row.checkedAt : latest), current[0]!.checkedAt);
  return { kept: current[0]!, dropped, updatedAt };
}
