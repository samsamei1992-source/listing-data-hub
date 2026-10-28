import { cellKey } from "./columns";
import type { TokenRow } from "./types";

export type ConditionType = "listed" | "not_listed" | "volume_above" | "on_chain" | "listed_within";

export type Condition = {
  id: string;
  type: ConditionType;
  exchange: string;
  /** Empty string means every market on the exchange. */
  market: string;
  usd?: number;
  chain?: string;
  days?: number;
};

export type SortKey = "newest" | "volume" | "name" | "listed_on" | "score";

function cutoffDay(now: Date, days: number): string {
  const copy = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  copy.setUTCDate(copy.getUTCDate() - days);
  return copy.toISOString().slice(0, 10);
}

export function dateOn(row: TokenRow, exchange: string, market: string): string {
  let best = "";
  for (const [, cell] of matchingCells(row, exchange, market)) {
    if (cell.listingDate && cell.listingDate > best) best = cell.listingDate;
  }
  return best;
}

export function matchingCells(row: TokenRow, exchange: string, market: string) {
  return Object.entries(row.cells).filter(([key]) => {
    const [rowExchange, rowMarket] = key.split("|");
    return rowExchange === exchange && (market === "" || rowMarket === market);
  });
}

export function volumeOf(row: TokenRow, exchange: string, market: string): number {
  return matchingCells(row, exchange, market).reduce((sum, [, cell]) => sum + (cell.volumeUsd ?? 0), 0);
}

export function matchesConditions(row: TokenRow, conditions: Condition[], now = new Date()): boolean {
  return conditions.every((condition) => {
    if (condition.type === "on_chain") {
      const chain = (condition.chain ?? "").toLowerCase();
      return (row.networks ?? []).some((network) => network.chain.toLowerCase() === chain);
    }
    const cells = matchingCells(row, condition.exchange, condition.market);
    const catalog = condition.exchange === "Nobitex" && condition.market === "" ? row.nobitexListed : null;
    if (condition.type === "listed") return catalog == null ? cells.length > 0 : catalog;
    if (condition.type === "not_listed") return catalog == null ? cells.length === 0 : !catalog;
    if (condition.type === "listed_within") {
      const cutoff = cutoffDay(now, condition.days ?? 0);
      return cells.some(([, cell]) => !!cell.listingDate && cell.listingDate >= cutoff);
    }
    return volumeOf(row, condition.exchange, condition.market) > (condition.usd ?? 0);
  });
}

export function matchesQuery(row: TokenRow, query: string): boolean {
  const needle = query.trim().toUpperCase();
  if (!needle) return true;
  if (row.token.toUpperCase().includes(needle)) return true;
  return row.bases.some((base) => base.toUpperCase().includes(needle));
}

export function compareTokens(sort: SortKey, conditions: Condition[] = []) {
  const focus = conditions.find(
    (condition) => condition.type === "listed" || condition.type === "listed_within",
  );
  return (left: TokenRow, right: TokenRow) => {
    if (sort === "name" || sort === "score") return left.token.localeCompare(right.token);
    if (sort === "volume") {
      return right.totalVolumeUsd - left.totalVolumeUsd || left.token.localeCompare(right.token);
    }
    const leftDate =
      sort === "listed_on" && focus ? dateOn(left, focus.exchange, focus.market) : (left.newest ?? "");
    const rightDate =
      sort === "listed_on" && focus ? dateOn(right, focus.exchange, focus.market) : (right.newest ?? "");
    if (leftDate !== rightDate) return leftDate < rightDate ? 1 : -1;
    return right.totalVolumeUsd - left.totalVolumeUsd || left.token.localeCompare(right.token);
  };
}

export function cellHighlighted(exchange: string, market: string, conditions: Condition[]): boolean {
  return conditions.some((condition) => {
    if (condition.type === "not_listed" || condition.type === "on_chain") return false;
    if (condition.exchange !== exchange) return false;
    return condition.market === "" || condition.market === market;
  });
}

export function conditionLabel(condition: Condition): string {
  const place = condition.market
    ? `${condition.exchange} ${condition.market}`
    : condition.exchange;
  if (condition.type === "on_chain") return `On ${condition.chain || "chain"}`;
  if (condition.type === "listed_within") {
    return `Listed on ${place} within ${condition.days ?? 0} days`;
  }
  if (condition.type === "listed") return `Listed on ${place}`;
  if (condition.type === "not_listed") return `Not listed on ${place}`;
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(condition.usd ?? 0);
  return `Volume on ${place} above ${amount}`;
}

export function serializeConditions(conditions: Condition[]): string {
  return conditions
    .map((condition) => {
      if (condition.type === "volume_above") {
        return `vol:${condition.exchange}:${condition.market}:${condition.usd ?? 0}`;
      }
      if (condition.type === "on_chain") return `chain:${condition.chain ?? ""}`;
      if (condition.type === "listed_within") {
        return `within:${condition.exchange}:${condition.market}:${condition.days ?? 0}`;
      }
      if (condition.type === "not_listed") return `not:${condition.exchange}:${condition.market}`;
      return `listed:${condition.exchange}:${condition.market}`;
    })
    .join(",");
}

export function parseConditions(value: string | null): Condition[] {
  if (!value) return [];
  const conditions: Condition[] = [];
  for (const part of value.split(",")) {
    const bits = part.split(":");
    const kind = bits[0];
    if (kind === "chain") {
      const chain = bits.slice(1).join(":");
      if (!chain) continue;
      conditions.push({
        id: `q${conditions.length}`,
        type: "on_chain",
        exchange: "",
        market: "",
        chain,
      });
      continue;
    }
    const exchange = bits[1];
    const market = bits[2] ?? "";
    if (!exchange) continue;
    if (kind === "within") {
      const days = Number(bits[3]);
      if (!Number.isFinite(days) || days < 0) continue;
      conditions.push({
        id: `q${conditions.length}`,
        type: "listed_within",
        exchange,
        market,
        days,
      });
      continue;
    }
    if (kind === "listed" || kind === "not") {
      conditions.push({
        id: `q${conditions.length}`,
        type: kind === "not" ? "not_listed" : "listed",
        exchange,
        market,
      });
    } else if (kind === "vol") {
      const usd = Number(bits[3]);
      if (!Number.isFinite(usd)) continue;
      conditions.push({
        id: `q${conditions.length}`,
        type: "volume_above",
        exchange,
        market,
        usd,
      });
    }
  }
  return conditions;
}

export function withIds(conditions: Array<Omit<Condition, "id">>): Condition[] {
  return conditions.map((condition, index) => ({ ...condition, id: `p${index}-${condition.type}` }));
}

export const PRESETS: Array<{
  id: string;
  name: string;
  description: string;
  conditions: Array<Omit<Condition, "id">>;
}> = [
  {
    id: "liquid-alpha",
    name: "Binance Alpha, liquid on LBank and Ourbit, not Nobitex",
    description:
      "Listed on Binance Alpha, 24h volume above $100k on LBank and on Ourbit, and absent from Nobitex.",
    conditions: [
      { type: "listed", exchange: "Binance", market: "alpha" },
      { type: "volume_above", exchange: "LBank", market: "", usd: 100_000 },
      { type: "volume_above", exchange: "Ourbit", market: "", usd: 100_000 },
      { type: "not_listed", exchange: "Nobitex", market: "" },
    ],
  },
  {
    id: "both-alphas",
    name: "Binance Alpha and Bybit Alpha, CoinEx and LBank volume, not Nobitex",
    description:
      "On Binance Alpha and Bybit Alpha, volume above $100k on CoinEx and on LBank, and not listed on Nobitex.",
    conditions: [
      { type: "listed", exchange: "Binance", market: "alpha" },
      { type: "listed", exchange: "Bybit", market: "alpha" },
      { type: "volume_above", exchange: "CoinEx", market: "", usd: 100_000 },
      { type: "volume_above", exchange: "LBank", market: "", usd: 100_000 },
      { type: "not_listed", exchange: "Nobitex", market: "" },
    ],
  },
];

export function columnKeyListed(exchange: string, market: string): string {
  return cellKey(exchange, market);
}
