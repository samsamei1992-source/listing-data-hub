export type ListingSource = "exchange" | "first_seen";

export type Cell = {
  volumeUsd: number | null;
  listingDate: string | null;
  listingSource?: ListingSource | null;
  symbols: string[];
  bases: string[];
  quote?: string | null;
  maxLeverage?: number | null;
};

export type TokenNetwork = {
  chain: string;
  contractAddress: string;
  source: string;
  ambiguous: boolean;
  decimals?: number | null;
  decimalsNote?: string;
};

export type TokenRow = {
  token: string;
  bases: string[];
  newest: string | null;
  totalVolumeUsd: number;
  cells: Record<string, Cell>;
  networks?: TokenNetwork[];
  /**
   * Official Nobitex content list, when that table has rows.
   * Null means the list has not been fetched, and Nobitex checks fall back to market cells.
   */
  nobitexListed?: boolean | null;
};

export type OverviewMarket = {
  exchange: string;
  market: string;
  listed: number;
  new7: number;
  new30: number;
};

export type OverviewSource = {
  source: string;
  collectedAt: string | null;
  rowCount: number | null;
};

export type OverviewAnnouncements = {
  exchange: string;
  count: number;
};

export type OverviewResponse = {
  asOf: string | null;
  markets: OverviewMarket[];
  sources: OverviewSource[];
  announcements7d: OverviewAnnouncements[];
};

export type SourceStatus = {
  source: string;
  status: "ok" | "fail";
  rowCount: number | null;
  detail: string | null;
};

export type BoardResponse = {
  asOf: string | null;
  tokenCount: number;
  instrumentCount: number;
  rates: {
    rialPerUsdt: number | null;
    tomanPerUsdt: number | null;
    notes: string;
  };
  run: {
    kind: string;
    finishedAt: string | null;
    ok: number;
    failed: number;
    results: SourceStatus[];
  } | null;
  tokens: TokenRow[];
};
