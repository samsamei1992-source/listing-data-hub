export type Column = {
  exchange: string;
  market: string;
  tier: 1 | 2 | 3;
};

/** Bybit linear perpetuals are stored as market "futures". */
export const COLUMNS: Column[] = [
  { exchange: "Binance", market: "spot", tier: 1 },
  { exchange: "Binance", market: "futures", tier: 1 },
  { exchange: "Binance", market: "alpha", tier: 1 },
  { exchange: "OKX", market: "spot", tier: 1 },
  { exchange: "OKX", market: "futures", tier: 1 },
  { exchange: "Bybit", market: "spot", tier: 1 },
  { exchange: "Bybit", market: "futures", tier: 1 },
  { exchange: "Bybit", market: "alpha", tier: 1 },
  { exchange: "Coinbase", market: "spot", tier: 1 },
  { exchange: "Coinbase", market: "futures", tier: 1 },
  { exchange: "CoinEx", market: "spot", tier: 2 },
  { exchange: "CoinEx", market: "futures", tier: 2 },
  { exchange: "LBank", market: "spot", tier: 2 },
  { exchange: "LBank", market: "futures", tier: 2 },
  { exchange: "Ourbit", market: "spot", tier: 2 },
  { exchange: "Ourbit", market: "futures", tier: 2 },
  { exchange: "Bitunix", market: "spot", tier: 2 },
  { exchange: "Bitunix", market: "futures", tier: 2 },
  { exchange: "Tabdeal", market: "spot", tier: 3 },
  { exchange: "Tabdeal", market: "futures", tier: 3 },
  { exchange: "Tabdeal", market: "alpha", tier: 3 },
  { exchange: "Tabdeal", market: "margin", tier: 3 },
  { exchange: "Tabdeal", market: "convert", tier: 3 },
  { exchange: "Bitpin", market: "spot", tier: 3 },
  { exchange: "Bitpin", market: "margin", tier: 3 },
  { exchange: "Bitpin", market: "convert", tier: 3 },
  { exchange: "Wallex", market: "spot", tier: 3 },
  { exchange: "Wallex", market: "margin", tier: 3 },
  { exchange: "Wallex", market: "convert", tier: 3 },
  { exchange: "Nobitex", market: "spot", tier: 3 },
  { exchange: "Nobitex", market: "alpha", tier: 3 },
  { exchange: "Nobitex", market: "margin", tier: 3 },
];

/** Product names shown under a market. Margin is leveraged spot, not futures. */
export function marketLabel(exchange: string, market: string): { name: string; subtitle: string | null } {
  if (exchange === "Tabdeal" && market === "margin") return { name: "margin", subtitle: "اهرم کلاسیک" };
  if (exchange === "Tabdeal" && market === "convert") return { name: "convert", subtitle: "خرید آسان" };
  if (market === "margin") return { name: "margin", subtitle: "تعهدی" };
  if (exchange === "Tabdeal" && market === "futures") return { name: "futures", subtitle: "اهرم حرفه‌ای" };
  if (exchange === "Tabdeal" && market === "alpha") return { name: "Tdex", subtitle: "تی‌دکس" };
  return { name: market, subtitle: null };
}

export function cellKey(exchange: string, market: string): string {
  return `${exchange}|${market}`;
}

export const EXCHANGES = [...new Set(COLUMNS.map((column) => column.exchange))];

export function marketsFor(exchange: string): string[] {
  return COLUMNS.filter((column) => column.exchange === exchange).map((column) => column.market);
}

export function tierLabel(tier: Column["tier"]): string {
  if (tier === 1) return "Tier 1";
  if (tier === 2) return "Tier 2";
  return "Local";
}
