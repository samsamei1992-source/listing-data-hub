import { nobitexStatus, venueCounts, type NobitexStatus } from "./board-view";
import { COLUMNS } from "./columns";
import type { Condition } from "./filter";
import type { TokenRow } from "./types";

export type SavedView = {
  id: string;
  name: string;
  filter: DeskFilter;
  conditions: Condition[];
  query: string;
};

export type NobitexFilter = "" | NobitexStatus;

export type DeskFilter = {
  tiers: Array<1 | 2 | 3>;
  /** `Exchange|market` keys. Empty means every market. */
  markets: string[];
  chain: string;
  volumeMin: number | null;
  volumeMax: number | null;
  /** Listed within this many days of the snapshot. Null means no age limit. */
  ageDays: number | null;
  nobitex: NobitexFilter;
  /** At least this many Iranian venues. Null means no minimum. */
  iranianMin: number | null;
  delisting: boolean;
};

export const EMPTY_DESK_FILTER: DeskFilter = {
  tiers: [],
  markets: [],
  chain: "",
  volumeMin: null,
  volumeMax: null,
  ageDays: null,
  nobitex: "",
  iranianMin: null,
  delisting: false,
};

const TIER_OF = new Map<string, 1 | 2 | 3>(COLUMNS.map((column) => [column.exchange, column.tier]));

function cutoffDay(now: Date, days: number): string {
  const copy = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  copy.setUTCDate(copy.getUTCDate() - days);
  return copy.toISOString().slice(0, 10);
}

function parseNonNegative(value: string | null): number | null {
  if (!value) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

function parseTierList(value: string | null): Array<1 | 2 | 3> {
  if (!value) return [];
  const tiers = new Set<1 | 2 | 3>();
  for (const part of value.split(",")) {
    if (part === "1" || part === "2" || part === "3") tiers.add(Number(part) as 1 | 2 | 3);
  }
  return [...tiers].sort();
}

export function parseDeskFilter(params: URLSearchParams): DeskFilter {
  const nobitexRaw = params.get("nb");
  const nobitex: NobitexFilter =
    nobitexRaw === "listed" || nobitexRaw === "convert-only" || nobitexRaw === "not-listed" ? nobitexRaw : "";
  const markets = (params.get("mk") ?? "")
    .split(",")
    .map((part) => {
      const dot = part.indexOf(".");
      if (dot <= 0) return "";
      return `${part.slice(0, dot)}|${part.slice(dot + 1)}`;
    })
    .filter(Boolean);
  return {
    tiers: parseTierList(params.get("tiers")),
    markets,
    chain: params.get("chain") ?? "",
    volumeMin: parseNonNegative(params.get("vmin")),
    volumeMax: parseNonNegative(params.get("vmax")),
    ageDays: parseNonNegative(params.get("age")),
    nobitex,
    iranianMin: parseNonNegative(params.get("ir")),
    delisting: params.get("delist") === "1",
  };
}

export function writeDeskFilter(params: URLSearchParams, filter: DeskFilter) {
  if (filter.tiers.length) params.set("tiers", filter.tiers.join(","));
  if (filter.markets.length) {
    params.set("mk", filter.markets.map((key) => key.replace("|", ".")).join(","));
  }
  if (filter.chain) params.set("chain", filter.chain);
  if (filter.volumeMin != null) params.set("vmin", String(filter.volumeMin));
  if (filter.volumeMax != null) params.set("vmax", String(filter.volumeMax));
  if (filter.ageDays != null) params.set("age", String(filter.ageDays));
  if (filter.nobitex) params.set("nb", filter.nobitex);
  if (filter.iranianMin != null) params.set("ir", String(filter.iranianMin));
  if (filter.delisting) params.set("delist", "1");
}

export function filtersEqual(left: DeskFilter, right: DeskFilter): boolean {
  const sameList = (a: readonly string[] | readonly number[], b: readonly string[] | readonly number[]) =>
    a.length === b.length && a.every((item, index) => item === b[index]);
  return (
    sameList([...left.tiers].sort(), [...right.tiers].sort()) &&
    sameList([...left.markets].sort(), [...right.markets].sort()) &&
    left.chain === right.chain &&
    left.volumeMin === right.volumeMin &&
    left.volumeMax === right.volumeMax &&
    left.ageDays === right.ageDays &&
    left.nobitex === right.nobitex &&
    left.iranianMin === right.iranianMin &&
    left.delisting === right.delisting
  );
}

export function matchesDeskFilter(row: TokenRow, filter: DeskFilter, now = new Date()): boolean {
  if (filter.tiers.length) {
    const wanted = new Set(filter.tiers);
    const listed = Object.keys(row.cells).some((key) => {
      const tier = TIER_OF.get(key.split("|")[0] ?? "");
      return tier != null && wanted.has(tier);
    });
    if (!listed) return false;
  }
  if (filter.markets.length && !filter.markets.some((key) => row.cells[key])) return false;
  if (filter.chain) {
    const needle = filter.chain.toLowerCase();
    if (!(row.networks ?? []).some((network) => network.chain.toLowerCase() === needle)) return false;
  }
  if (filter.volumeMin != null || filter.volumeMax != null) {
    if (row.volumeKnown === false) return false;
    if (filter.volumeMin != null && row.totalVolumeUsd < filter.volumeMin) return false;
    if (filter.volumeMax != null && row.totalVolumeUsd > filter.volumeMax) return false;
  }
  if (filter.ageDays != null) {
    const cutoff = cutoffDay(now, filter.ageDays);
    const keys = filter.markets.length ? filter.markets : Object.keys(row.cells);
    const fresh = keys.some((key) => {
      const date = row.cells[key]?.listingDate;
      return !!date && date >= cutoff;
    });
    if (!fresh) return false;
  }
  if (filter.nobitex && nobitexStatus(row) !== filter.nobitex) return false;
  if (filter.iranianMin != null && venueCounts(row).iranian < filter.iranianMin) return false;
  if (filter.delisting && row.delistingAnnounced !== true) return false;
  return true;
}

export const FILTER_PRESETS: Array<{ id: string; name: string; description: string; filter: DeskFilter }> = [
  {
    id: "tier1-not-nobitex",
    name: "Tier-1 listed, not on Nobitex",
    description: "On Binance, OKX, Bybit, or Coinbase, with no Nobitex spot, margin, or convert listing.",
    filter: { ...EMPTY_DESK_FILTER, tiers: [1], nobitex: "not-listed" },
  },
  {
    id: "binance-alpha-7d",
    name: "New on Binance Alpha (7d)",
    description: "A Binance Alpha market whose listing date is within 7 days of the snapshot.",
    filter: { ...EMPTY_DESK_FILTER, markets: ["Binance|alpha"], ageDays: 7 },
  },
  {
    id: "iranian-not-nobitex",
    name: "On 2+ Iranian exchanges, not Nobitex",
    description: "Listed on at least two of Nobitex, Wallex, Tabdeal, and Bitpin, and not on Nobitex.",
    filter: { ...EMPTY_DESK_FILTER, iranianMin: 2, nobitex: "not-listed" },
  },
  {
    id: "nobitex-convert",
    name: "Convert-only on Nobitex",
    description: "In the Nobitex convert catalog, with no Nobitex spot or margin book.",
    filter: { ...EMPTY_DESK_FILTER, nobitex: "convert-only" },
  },
  {
    id: "delisting",
    name: "Delisting announced",
    description: "An active listing with a delist announcement, or a delist date already stored.",
    filter: { ...EMPTY_DESK_FILTER, delisting: true },
  },
];

export function activePreset(filter: DeskFilter): string | null {
  return FILTER_PRESETS.find((preset) => filtersEqual(preset.filter, filter))?.id ?? null;
}
