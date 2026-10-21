export type Listing = {
  exchange: string;
  market: string;
  symbol: string;
  base: string;
  quote: string;
  listingDate: string | null;
  volumeQuote: number | null;
  maxLeverage: number | null;
  fetchedAt: Date;
  seenOn: string;
};

export type SourceResult = {
  source: string;
  status: "ok" | "fail";
  rowCount: number | null;
  detail: string | null;
};

export type CollectSummary = {
  kind: "collect" | "seed";
  stored: number;
  okSources: number;
  failedSources: number;
  results: SourceResult[];
  notes: string[];
};
