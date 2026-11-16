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

export type LogoPart = "png" | "svg";

export type TokenRow = {
  token: string;
  bases: string[];
  newest: string | null;
  totalVolumeUsd: number;
  /** Recent week versus prior week, calculated from daily volumes in Postgres. */
  momentum?: number | null;
  cells: Record<string, Cell>;
  networks?: TokenNetwork[];
  /**
   * Official Nobitex content list, when that table has rows.
   * Null means the list has not been fetched, and Nobitex checks fall back to market cells.
   */
  nobitexListed?: boolean | null;
  /** English project name from v3.asset. Null when the desk has not loaded identity. */
  name?: string | null;
  /** Stored Persian name. Blank when none of the sources has Arabic-script text. */
  faName?: string | null;
  /**
   * A logo file with bytes in v3.logo_file.
   * A CDN path alone is not a URL this app can render, so it stays null.
   */
  logoPart?: LogoPart | null;
  /** False when every active market left 24h volume empty. */
  volumeKnown?: boolean;
  /** Open review_item of kind convert_only for this ticker. */
  nobitexConvertOnly?: boolean;
  /**
   * True when an active listing points at a delist announcement,
   * or a delisting announcement is linked to this asset.
   */
  delistingAnnounced?: boolean;
  /** Best latest dex_check liquidity. Null when no pool reported a number. */
  dexLiquidityUsd?: number | null;
  /** An open review_item payload names this ticker. */
  openReview?: boolean;
};

export type OverviewMarket = {
  exchange: string;
  market: string;
  /** Distinct active assets. The large number on the overview and the desk. */
  listed: number;
  /** Active pairs (quotes) on that exchange and market. Shown smaller and grayer. */
  pairs: number;
  new7: number;
  new7Pairs: number;
  new30: number;
  new30Pairs: number;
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

/** Distinct active assets on one exchange, counted once across all of its markets. */
export type OverviewExchange = {
  exchange: string;
  tokens: number;
};

export type OverviewResponse = {
  asOf: string | null;
  markets: OverviewMarket[];
  /** One row per exchange. A token on several markets counts once. */
  exchanges: OverviewExchange[];
  /** Distinct active assets across every exchange. The ROLLUP total. */
  totalTokens: number;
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
  /** Distinct assets with an active listing. */
  tokenCount: number;
  /** Active pairs. The smaller market count beside the token count. */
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
