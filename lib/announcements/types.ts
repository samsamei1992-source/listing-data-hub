export type RawNotice = {
  exchange: string;
  sourceUrl: string;
  title: string;
  publishedAt: Date | null;
  excerpt: string;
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
  maxPages: number;
  fetchPage?: (page: number) => Promise<PageBatch>;
  fetchOnce?: (known: Set<string>, cutoff: Date, deadline: number) => Promise<RawNotice[]>;
};
