export type RawNotice = {
  exchange: string;
  sourceUrl: string;
  title: string;
  publishedAt: Date | null;
  excerpt: string;
  /** The feed's own category, such as a Binance catalog name or an OKX annType description. */
  sourceCategory?: string | null;
};

export type PageBatch = {
  notices: RawNotice[];
  hasMore: boolean;
};

export type CursorState = {
  nextPage: number;
  backfillDone: boolean;
};

export type AnnouncementSource = {
  name: string;
  exchange: string;
  /** Broad feeds keep a row only when a keyword matches. Delisting catalogs keep every row. */
  broad: boolean;
  /** Category name the exchange publishes for this feed. */
  sourceCategory: string;
  maxPages: number;
  fetchPage?: (page: number) => Promise<PageBatch>;
  fetchOnce?: (known: Set<string>, cutoff: Date, deadline: number) => Promise<RawNotice[]>;
};
