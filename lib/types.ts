export type Cell = {
  volumeUsd: number | null;
  listingDate: string | null;
  symbols: string[];
  bases: string[];
};

export type TokenRow = {
  token: string;
  bases: string[];
  newest: string | null;
  totalVolumeUsd: number;
  cells: Record<string, Cell>;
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
