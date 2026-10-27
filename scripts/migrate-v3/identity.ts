import { NEWER_TICKER } from "./rules";

/** One `token_contracts` row, plus the chain id it mapped to. */
export type IdentityRow = {
  canonical: string;
  chainId: string;
  chain: string;
  address: string;
  source: string;
  ambiguous: boolean;
};

export type MergeRecord = {
  winner: string;
  aliases: string[];
  contracts: Array<{ chainId: string; chain: string; address: string }>;
};

export type MultiDecision = {
  action: "insert" | "conflict";
  /** Asset symbol when `action` is insert. Empty when the contract stays open. */
  symbol: string;
  /** `${canonical}\0${source}` rows that stay on the single asset_contract. */
  keepKeys: string[];
  dropped: Array<{ canonical: string; source: string }>;
  canonicals: string[];
};

export type IdentityPlan = {
  /** Canonical → asset.symbol. Aliases point at the winner; everyone else points at itself. */
  assetSymbol: Map<string, string>;
  aliases: Map<string, string>;
  merges: MergeRecord[];
  /** Keyed by `${chainId}\0${address}` for addresses that had more than one canonical. */
  multi: Map<string, MultiDecision>;
};

type Group = {
  chainId: string;
  chain: string;
  address: string;
  rows: IdentityRow[];
};

function rowKey(row: { canonical: string; source: string }): string {
  return `${row.canonical}\0${row.source}`;
}

function groupKey(chainId: string, address: string): string {
  return `${chainId}\0${address}`;
}

function contractKey(chainId: string, address: string): string {
  return `${chainId}\0${address}`;
}

/** Compare addresses across chains. EVM hex is case-insensitive. */
export function normAddress(address: string): string {
  return address.startsWith("0x") || address.startsWith("0X") ? address.toLowerCase() : address;
}

function ambiguousCoinGecko(row: IdentityRow): boolean {
  return row.source === "coingecko" && row.ambiguous;
}

/**
 * Both symbols already have a contract the other does not, and neither side's
 * addresses are just the other side's deployments on more chains.
 */
export function contractsConflict(left: Set<string>, right: Set<string>): boolean {
  let leftOnly = false;
  let rightOnly = false;
  const leftAddrs = new Set<string>();
  const rightAddrs = new Set<string>();
  for (const key of left) {
    const address = normAddress(key.split("\0")[1] ?? "");
    leftAddrs.add(address);
    if (!right.has(key)) leftOnly = true;
  }
  for (const key of right) {
    const address = normAddress(key.split("\0")[1] ?? "");
    rightAddrs.add(address);
    if (!left.has(key)) rightOnly = true;
  }
  if (!leftOnly || !rightOnly) return false;
  const leftSubset = [...leftAddrs].every((address) => rightAddrs.has(address));
  const rightSubset = [...rightAddrs].every((address) => leftAddrs.has(address));
  return !leftSubset && !rightSubset;
}

function pickWinner(
  symbols: string[],
  sources: Map<string, Set<string>>,
  weight: Map<string, { exchanges: number; rows: number }>,
): string {
  const maxSources = Math.max(...symbols.map((symbol) => sources.get(symbol)?.size ?? 0));
  let tied = symbols.filter((symbol) => (sources.get(symbol)?.size ?? 0) === maxSources);
  const newer = tied.filter((symbol) => tied.some((other) => NEWER_TICKER[other] === symbol));
  if (newer.length > 0) tied = newer;
  tied.sort((left, right) => {
    const leftWeight = weight.get(left) ?? { exchanges: 0, rows: 0 };
    const rightWeight = weight.get(right) ?? { exchanges: 0, rows: 0 };
    if (rightWeight.exchanges !== leftWeight.exchanges) return rightWeight.exchanges - leftWeight.exchanges;
    if (rightWeight.rows !== leftWeight.rows) return rightWeight.rows - leftWeight.rows;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return tied[0] ?? symbols[0] ?? "";
}

/**
 * `(chain_id, address)` is one asset. Ambiguous CoinGecko claims are not identity,
 * except a known rebrand whose new ticker is the CoinGecko row (FXS → FRAX).
 * Remaining non-ambiguous claimants merge unless each has other contracts the
 * other's addresses do not cover.
 */
export function planIdentity(
  rows: IdentityRow[],
  weight: Map<string, { exchanges: number; rows: number }>,
): IdentityPlan {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    if (!row.address.trim()) continue;
    const key = groupKey(row.chainId, row.address);
    const group = groups.get(key) ?? { chainId: row.chainId, chain: row.chain, address: row.address, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const contractsOf = new Map<string, Set<string>>();
  const addContract = (symbol: string, chainId: string, address: string) => {
    const set = contractsOf.get(symbol) ?? new Set<string>();
    set.add(contractKey(chainId, address));
    contractsOf.set(symbol, set);
  };

  type Classified = {
    group: Group;
    kept: IdentityRow[];
    dropped: IdentityRow[];
    keptCanonicals: string[];
  };
  const classified: Classified[] = [];
  for (const group of groups.values()) {
    const canonicals = [...new Set(group.rows.map((row) => row.canonical))];
    if (canonicals.length < 2) {
      for (const row of group.rows) addContract(row.canonical, group.chainId, group.address);
      continue;
    }
    const nonAmbiguous = new Set(group.rows.filter((row) => !ambiguousCoinGecko(row)).map((row) => row.canonical));
    const kept: IdentityRow[] = [];
    const dropped: IdentityRow[] = [];
    for (const row of group.rows) {
      const rebrand = ambiguousCoinGecko(row) && [...nonAmbiguous].some((other) => NEWER_TICKER[other] === row.canonical);
      if (!ambiguousCoinGecko(row) || rebrand) kept.push(row);
      else dropped.push(row);
    }
    for (const row of kept) addContract(row.canonical, group.chainId, group.address);
    classified.push({
      group,
      kept,
      dropped,
      keptCanonicals: [...new Set(kept.map((row) => row.canonical))],
    });
  }

  const parent = new Map<string, string>();
  const find = (symbol: string): string => {
    let root = symbol;
    while (parent.has(root)) {
      const next = parent.get(root) ?? root;
      if (next === root) break;
      root = next;
    }
    return root;
  };
  const seen = new Set<string>();
  const union = (left: string, right: string) => {
    seen.add(left);
    seen.add(right);
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent.set(leftRoot, rightRoot);
  };

  const multi = new Map<string, MultiDecision>();
  const mergeContracts: Classified[] = [];
  for (const item of classified) {
    const key = groupKey(item.group.chainId, item.group.address);
    const conflicting =
      item.keptCanonicals.length >= 2 &&
      item.keptCanonicals.some((left, index) =>
        item.keptCanonicals.slice(index + 1).some((right) => contractsConflict(contractsOf.get(left) ?? new Set(), contractsOf.get(right) ?? new Set())),
      );
    if (conflicting || item.keptCanonicals.length === 0) {
      multi.set(key, {
        action: "conflict",
        symbol: "",
        keepKeys: [],
        dropped: item.dropped.map((row) => ({ canonical: row.canonical, source: row.source })),
        canonicals: [...new Set(item.group.rows.map((row) => row.canonical))],
      });
      continue;
    }
    if (item.keptCanonicals.length >= 2) {
      const first = item.keptCanonicals[0] ?? "";
      for (const symbol of item.keptCanonicals) union(first, symbol);
      mergeContracts.push(item);
    }
    multi.set(key, {
      action: "insert",
      symbol: "",
      keepKeys: item.kept.map(rowKey),
      dropped: item.dropped.map((row) => ({ canonical: row.canonical, source: row.source })),
      canonicals: [...new Set(item.group.rows.map((row) => row.canonical))],
    });
  }

  const members = new Map<string, Set<string>>();
  for (const symbol of seen) {
    const root = find(symbol);
    const set = members.get(root) ?? new Set<string>();
    set.add(symbol);
    members.set(root, set);
  }
  const componentSymbols = new Set<string>();
  for (const symbols of members.values()) {
    for (const symbol of symbols) componentSymbols.add(symbol);
  }

  const sources = new Map<string, Set<string>>();
  const addSource = (symbol: string, source: string) => {
    const set = sources.get(symbol) ?? new Set<string>();
    set.add(source);
    sources.set(symbol, set);
  };
  for (const row of rows) {
    if (!componentSymbols.has(row.canonical) || ambiguousCoinGecko(row)) continue;
    addSource(row.canonical, row.source);
  }
  for (const item of classified) {
    if (multi.get(groupKey(item.group.chainId, item.group.address))?.action === "conflict") continue;
    for (const row of item.kept) {
      if (!ambiguousCoinGecko(row) || !componentSymbols.has(row.canonical)) continue;
      addSource(row.canonical, row.source);
    }
  }

  const assetSymbol = new Map<string, string>();
  const aliases = new Map<string, string>();
  const merges: MergeRecord[] = [];
  for (const symbols of members.values()) {
    const list = [...symbols];
    const winner = pickWinner(list, sources, weight);
    const aliasList = list.filter((symbol) => symbol !== winner).sort();
    const contracts: MergeRecord["contracts"] = [];
    for (const item of mergeContracts) {
      if (!item.keptCanonicals.some((symbol) => symbols.has(symbol))) continue;
      contracts.push({ chainId: item.group.chainId, chain: item.group.chain, address: item.group.address });
    }
    contracts.sort((left, right) => left.chainId.localeCompare(right.chainId) || left.address.localeCompare(right.address));
    if (aliasList.length) merges.push({ winner, aliases: aliasList, contracts });
    for (const symbol of list) {
      assetSymbol.set(symbol, winner);
      if (symbol !== winner) aliases.set(symbol, winner);
    }
  }

  for (const [key, decision] of multi) {
    if (decision.action !== "insert") continue;
    const sample = decision.keepKeys[0]?.split("\0")[0] ?? decision.canonicals[0] ?? "";
    decision.symbol = assetSymbol.get(sample) ?? sample;
    void key;
  }

  merges.sort((left, right) => left.winner.localeCompare(right.winner) || left.aliases.join().localeCompare(right.aliases.join()));
  return { assetSymbol, aliases, merges, multi };
}
