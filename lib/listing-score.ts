import { venueCounts } from "./board-view";
import type { TokenRow } from "./types";

/** A day of volume at or above this is the top of the log scale. */
export const VOLUME_CAP_USD = 1_000_000_000;
export const COVERAGE_WEIGHT = 35;
export const VOLUME_WEIGHT = 40;
export const MOMENTUM_WEIGHT = 25;
/** Latest DEX liquidity under this is a thin-market penalty. */
export const THIN_DEX_USD = 50_000;
export const PENALTY = {
  delisting: 15,
  singleVenue: 10,
  thinDex: 10,
  openReview: 5,
} as const;

const TIER_WEIGHT = { tier1: 3, tier2: 2, iranian: 1 } as const;
const COVERAGE_MAX = 4 * TIER_WEIGHT.tier1 + 4 * TIER_WEIGHT.tier2 + 4 * TIER_WEIGHT.iranian;

export type ScorePart = {
  key: string;
  label: string;
  points: number;
  note: string;
};

export type ListingScore = {
  total: number;
  parts: ScorePart[];
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function volumePoints(volumeUsd: number | null): ScorePart {
  if (volumeUsd == null || volumeUsd < 0) {
    return { key: "volume", label: "Volume", points: 0, note: "No 24h volume" };
  }
  const ratio = Math.log10(volumeUsd + 1) / Math.log10(VOLUME_CAP_USD);
  const points = clamp(ratio, 0, 1) * VOLUME_WEIGHT;
  return {
    key: "volume",
    label: "Volume",
    points,
    note: `log10 of 24h USD, full marks at $${(VOLUME_CAP_USD / 1e9).toFixed(0)}B`,
  };
}

export function coveragePoints(venues: { tier1: number; tier2: number; iranian: number }): ScorePart {
  const weighted = venues.tier1 * TIER_WEIGHT.tier1 + venues.tier2 * TIER_WEIGHT.tier2 + venues.iranian * TIER_WEIGHT.iranian;
  const points = (weighted / COVERAGE_MAX) * COVERAGE_WEIGHT;
  return {
    key: "coverage",
    label: "Venues",
    points,
    note: `${venues.tier1} tier-1 ×3, ${venues.tier2} tier-2 ×2, ${venues.iranian} Iranian ×1`,
  };
}

/** Recent 7-day sum versus the prior 7. Null when either window has no stored days. */
export function momentumRatio(days: Array<number | null> | undefined): number | null {
  if (!days || days.length < 8) return null;
  const prior = days.slice(0, days.length - 7);
  const recent = days.slice(-7);
  const sum = (values: Array<number | null>) => {
    const known = values.filter((value): value is number => value != null);
    return known.length ? known.reduce((total, value) => total + value, 0) : null;
  };
  const before = sum(prior);
  const after = sum(recent);
  if (before == null || after == null) return null;
  if (before === 0) return after === 0 ? 0 : 1;
  return (after - before) / before;
}

export function momentumPoints(ratio: number | null): ScorePart {
  if (ratio == null) {
    return { key: "momentum", label: "Momentum", points: 0, note: "No prior week in listing_daily" };
  }
  const points = ((clamp(ratio, -1, 1) + 1) / 2) * MOMENTUM_WEIGHT;
  return {
    key: "momentum",
    label: "Momentum",
    points,
    note: ratio >= 0 ? `Last 7 days up ${Math.round(ratio * 100)}% vs the prior 7` : `Last 7 days down ${Math.round(Math.abs(ratio) * 100)}% vs the prior 7`,
  };
}

export function listingScore(input: {
  volumeUsd: number | null;
  venues: { tier1: number; tier2: number; iranian: number };
  momentum: number | null;
  delisting: boolean;
  singleVenue: boolean;
  thinDex: boolean;
  openReview: boolean;
}): ListingScore {
  const parts: ScorePart[] = [
    volumePoints(input.volumeUsd),
    coveragePoints(input.venues),
    momentumPoints(input.momentum),
  ];
  if (input.delisting) parts.push({ key: "delisting", label: "Delisting", points: -PENALTY.delisting, note: "Announcement or delist date" });
  if (input.singleVenue) parts.push({ key: "single", label: "Single venue", points: -PENALTY.singleVenue, note: "Only one exchange" });
  if (input.thinDex) parts.push({ key: "thin", label: "Thin DEX", points: -PENALTY.thinDex, note: `Best latest pool under $${THIN_DEX_USD.toLocaleString("en-US")}` });
  if (input.openReview) parts.push({ key: "review", label: "Open review", points: -PENALTY.openReview, note: "An open review_item names this ticker" });
  const raw = parts.reduce((sum, part) => sum + part.points, 0);
  return { total: clamp(Math.round(raw), 0, 100), parts };
}

export function isThinDex(liquidityUsd: number | null | undefined): boolean {
  return liquidityUsd != null && liquidityUsd < THIN_DEX_USD;
}

export function scoreForRow(row: TokenRow, momentum: number | null): ListingScore {
  const venues = venueCounts(row);
  const venueTotal = venues.tier1 + venues.tier2 + venues.iranian;
  return listingScore({
    volumeUsd: row.volumeKnown === false ? null : row.totalVolumeUsd,
    venues,
    momentum,
    delisting: row.delistingAnnounced === true,
    singleVenue: venueTotal === 1,
    thinDex: isThinDex(row.dexLiquidityUsd),
    openReview: row.openReview === true,
  });
}

export function scoreBreakdown(score: ListingScore): string {
  const lines = score.parts.map((part) => {
    const sign = part.points > 0 ? "+" : "";
    return `${part.label} ${sign}${part.points.toFixed(1)} · ${part.note}`;
  });
  return `Estimate ${score.total}. ${lines.join("; ")}`;
}

const IRANIAN = new Set(["Nobitex", "Wallex", "Tabdeal", "Bitpin"]);

/** An Iranian venue listed strictly before Nobitex, using stored listing dates. */
export function competitorLag(row: TokenRow): { exchange: string; days: number } | null {
  let nobitex: string | null = null;
  let earliest: { exchange: string; date: string } | null = null;
  for (const [key, cell] of Object.entries(row.cells)) {
    const exchange = key.split("|")[0] ?? "";
    if (!cell.listingDate || !IRANIAN.has(exchange)) continue;
    if (exchange === "Nobitex") {
      if (!nobitex || cell.listingDate < nobitex) nobitex = cell.listingDate;
      continue;
    }
    if (!earliest || cell.listingDate < earliest.date) earliest = { exchange, date: cell.listingDate };
  }
  if (!nobitex || !earliest || earliest.date >= nobitex) return null;
  const days = Math.round((Date.parse(`${nobitex}T00:00:00Z`) - Date.parse(`${earliest.date}T00:00:00Z`)) / 86_400_000);
  if (!Number.isFinite(days) || days <= 0) return null;
  return { exchange: earliest.exchange, days };
}
