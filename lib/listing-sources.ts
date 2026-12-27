/** Listing source name that fills a desk cell. Shared sources cover both markets. */
export const LISTING_SOURCE: Record<string, string> = {
  "Binance|spot": "Binance spot",
  "Binance|futures": "Binance futures",
  "Binance|alpha": "Binance alpha",
  "OKX|spot": "OKX spot",
  "OKX|futures": "OKX futures",
  "Bybit|spot": "Bybit spot",
  "Bybit|futures": "Bybit futures",
  "Bybit|alpha": "Bybit alpha",
  "Coinbase|spot": "Coinbase spot",
  "Coinbase|futures": "Coinbase futures",
  "CoinEx|spot": "CoinEx",
  "CoinEx|futures": "CoinEx",
  "LBank|spot": "LBank",
  "LBank|futures": "LBank",
  "Ourbit|spot": "Ourbit",
  "Ourbit|futures": "Ourbit",
  "Bitunix|spot": "Bitunix",
  "Bitunix|futures": "Bitunix",
  "Nobitex|spot": "Nobitex spot",
  "Nobitex|margin": "Nobitex margin",
  "Wallex|spot": "Wallex spot",
  "Wallex|margin": "Wallex margin",
  "Wallex|convert": "Wallex convert",
  "Bitpin|spot": "Bitpin spot",
  "Bitpin|margin": "Bitpin margin",
  "Bitpin|convert": "Bitpin convert",
  "Tabdeal|spot": "Tabdeal spot",
  "Tabdeal|futures": "Tabdeal futures",
  "Tabdeal|alpha": "Tabdeal alpha",
  "Tabdeal|margin": "Tabdeal margin",
  "Tabdeal|convert": "Tabdeal convert",
};

export function listingSourceName(exchange: string, market: string): string | null {
  return LISTING_SOURCE[`${exchange}|${market}`] ?? null;
}
