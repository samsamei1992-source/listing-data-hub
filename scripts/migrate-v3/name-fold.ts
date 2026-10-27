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

/** Extra words that are still the same project on a tokenized stock, fan token, or marketing name. */
const PRODUCT_FILLER = new Set([...FILLER, "dao", "chain", "chains", "inu"]);

/**
 * Tickers whose English names stay a review even when a generic rule would fold them.
 * Different tokens, an uncertain stock, or a case Meisam left open.
 */
export const HOLD_COLLISION = new Set([
  "AVNT",
  "MEGA",
  "RON",
  "BOB",
  "LIT",
  "PROS",
  "FUEL",
  "AI",
  "BNCB",
  "BTT",
  "OM",
  "KNC",
  "NFT",
  "GRAM",
]);

/**
 * Explicit aliases where stripping suffixes is not enough.
 * Each inner list is one project. Compared after diacritics and punctuation are removed.
 */
const NAME_ALIASES: Record<string, string[][]> = {
  EIGEN: [["EigenLayer", "EigenCloud"]],
  FET: [["Fetch.ai", "Artificial Superintelligence Alliance", "ASI Alliance"]],
  POL: [["POL", "POL (MATIC)", "Polygon", "Polygon (prev. MATIC)", "MATIC"]],
  MAGIC: [["Magic", "Treasure"]],
  BURGER: [["Burger Swap", "BurgerCities", "Burger Cities"]],
  RBTC: [["RabBitcoin", "Rocky Rabbit"]],
  ELON: [["Dogelon", "Dogelon Mars"]],
  TSMON: [["TSMC", "TSMC Tokenized Stock (Ondo)", "Taiwan Semiconductor Manufacturing", "Taiwan Semiconductor Manufacturing Tokenized Stock (Ondo)"]],
  AVA: [["AVA", "AVA (Travala)", "Travala"]],
};

function letters(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Fold case and punctuation, then drop filler words.
 * "Immutable X" and "The Graph" meet "Immutable" and "Graph".
 * A name that is only filler keeps its last word, so "X" stays "x".
 */
export function fillerNameKey(value: string): string {
  const words = letters(value).split(/[^a-z0-9]+/).filter(Boolean);
  const kept = words.filter((word) => !FILLER.has(word));
  const basis = kept.length > 0 ? kept : words.slice(-1);
  return basis.join("");
}

/** Case and punctuation only, the same fold as a single spelling with a space removed. */
export function compactNameKey(value: string): string {
  return letters(value).replace(/[^a-z0-9]+/g, "");
}

/** Fiat currency names that must not fold onto a crypto project. */
export function fiatCode(value: string): string | null {
  const text = letters(value);
  if (/\bromanian\s+lei\b/.test(text) || /\bromanian\s+leu\b/.test(text)) return "ron";
  if (/\bbolivian\s+boliviano\b/.test(text) || /\bboliviano\b/.test(text)) return "bob";
  return null;
}

function fiatConflict(names: string[]): boolean {
  const codes = names.map((name) => fiatCode(name));
  if (!codes.some(Boolean)) return false;
  const fiat = codes.find(Boolean);
  return codes.some((code) => code !== fiat);
}

/**
 * Tokenized-stock, ETF, and fan-token names with the issuer wording removed.
 * "Tesla xStock" and "Tesla tokenized stock" both become "tesla".
 * "S.S. Lazio Fan Token" becomes "lazio". A trailing glued "dao" is removed.
 */
export function productNameKey(value: string): string {
  let text = letters(value);
  text = text.replace(/\((?:ondo|bstocks?|xstocks?|b|sol|based|matic)\)/g, " ");
  text = text.replace(/\[new\]/g, " ");
  text = text.replace(/\bondo\s+tokenized(?:\s+(?:stocks?|etfs?|funds?|bstocks?))?\b/g, " ");
  text = text.replace(/\btokenized\s+bstocks?\b/g, " ");
  text = text.replace(/\btokenized\s+(?:stocks?|etfs?|funds?)\b/g, " ");
  text = text.replace(/\bfan\s+tokens?\b/g, " ");
  text = text.replace(/\bxstocks?\b/g, " ");
  text = text.replace(/\bbstocks?\b/g, " ");
  text = text.replace(/\betfs?\b/g, " ");
  text = text.replace(/\bstocks?\b/g, " ");
  text = text.replace(/\bfunds?\b/g, " ");
  text = text.replace(/\btokenized\b/g, " ");
  text = text.replace(/\bondo\b/g, " ");
  const words = text
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => (word.length > 5 && word.endsWith("dao") ? word.slice(0, -3) : word))
    .map((word) => (word.length > 6 && word.endsWith("xstock") ? word.slice(0, -6) : word))
    .filter((word) => word.length > 1 && !PRODUCT_FILLER.has(word));
  return words.join("");
}

export function holdCollision(symbol: string): boolean {
  return HOLD_COLLISION.has(symbol.toUpperCase());
}

/** The name is only the ticker, so it is not a second project. */
export function isTickerEcho(symbol: string, name: string): boolean {
  const key = compactNameKey(symbol);
  return Boolean(key) && compactNameKey(name) === key;
}

function aliasGroup(symbol: string, name: string): string | null {
  const groups = NAME_ALIASES[symbol.toUpperCase()];
  if (!groups) return null;
  const compact = compactNameKey(name);
  const product = productNameKey(name);
  for (let index = 0; index < groups.length; index += 1) {
    for (const member of groups[index] ?? []) {
      if (compact === compactNameKey(member) || (product && product === productNameKey(member))) {
        return `${symbol.toUpperCase()}#${index}`;
      }
    }
  }
  return null;
}

function sameProduct(symbol: string, left: string, right: string): boolean {
  const leftProduct = productNameKey(left);
  const rightProduct = productNameKey(right);
  if (leftProduct && leftProduct === rightProduct) return true;
  const leftAlias = aliasGroup(symbol, left);
  const rightAlias = aliasGroup(symbol, right);
  return leftAlias != null && leftAlias === rightAlias;
}

/**
 * Cluster indexes for one ticker's English names.
 * Name rules (tokenized suffixes, aliases, ticker echo) stay off when `allowNameRules` is false,
 * which is how a same-chain contract disagreement refuses a name merge.
 */
export function clusterProjectNames(symbol: string, names: string[], allowNameRules: boolean): number[] {
  const parent = names.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index] ?? index)));
  const union = (left: number, right: number) => {
    parent[find(left)] = find(right);
  };
  const rules = allowNameRules && !holdCollision(symbol) && !fiatConflict(names);
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const left = names[i] ?? "";
      const right = names[j] ?? "";
      if (sameSpelling(left, right) || (rules && sameProduct(symbol, left, right))) union(i, j);
    }
  }
  if (rules) {
    const nonEcho = new Set<number>();
    for (let i = 0; i < names.length; i += 1) {
      if (!isTickerEcho(symbol, names[i] ?? "")) nonEcho.add(find(i));
    }
    if (nonEcho.size === 1) {
      const target = [...nonEcho][0] ?? 0;
      for (let i = 0; i < names.length; i += 1) {
        if (isTickerEcho(symbol, names[i] ?? "")) union(i, target);
      }
    }
  }
  return names.map((_, index) => find(index));
}

/** True when the names are one project, so they are not a ticker_collision. */
export function projectNamesFold(symbol: string, names: string[]): boolean {
  if (names.length <= 1) return true;
  return new Set(clusterProjectNames(symbol, names, true)).size === 1;
}

/**
 * Two source tickers disagree when each has a contract on one chain and those addresses do not overlap.
 * A shared address on that chain is still one asset.
 */
export function contractsDisagreeOnChain(groups: Set<string>[], contracts: Map<string, Set<string>>): boolean {
  const canonicals = new Set<string>();
  for (const group of groups) for (const canonical of group) canonicals.add(canonical);
  if (canonicals.size < 2) return false;
  const perChain = new Map<string, Map<string, Set<string>>>();
  for (const canonical of canonicals) {
    for (const key of contracts.get(canonical) ?? []) {
      const splitAt = key.indexOf("\0");
      const chain = splitAt >= 0 ? key.slice(0, splitAt) : "";
      const address = splitAt >= 0 ? key.slice(splitAt + 1) : "";
      if (!chain || !address) continue;
      const byCanonical = perChain.get(chain) ?? new Map<string, Set<string>>();
      const addresses = byCanonical.get(canonical) ?? new Set<string>();
      addresses.add(address);
      byCanonical.set(canonical, addresses);
      perChain.set(chain, byCanonical);
    }
  }
  for (const byCanonical of perChain.values()) {
    const lists = [...byCanonical.values()];
    for (let i = 0; i < lists.length; i += 1) {
      for (let j = i + 1; j < lists.length; j += 1) {
        const left = lists[i];
        const right = lists[j];
        if (!left || !right) continue;
        let shared = false;
        for (const address of left) if (right.has(address)) shared = true;
        if (!shared) return true;
      }
    }
  }
  return false;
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
