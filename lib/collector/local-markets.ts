import { listing, num, obj, text } from "./http";
import type { Listing } from "./types";

function enabled(value: unknown): boolean {
  return value !== false;
}

/** Nobitex تعهدی: GET /margin/markets/list */
export function nobitexMarginRows(payload: unknown, when: Date): Listing[] {
  const markets = obj(obj(payload).markets);
  const rows: Listing[] = [];
  for (const [symbol, value] of Object.entries(markets)) {
    const item = obj(value);
    if (!enabled(item.buyEnabled) && !enabled(item.sellEnabled)) continue;
    const base = text(item.srcCurrency);
    const quote = text(item.dstCurrency);
    if (!base || !quote) continue;
    rows.push(
      listing({
        exchange: "Nobitex",
        market: "margin",
        symbol,
        base,
        quote,
        listingDate: null,
        volume: null,
        maxLeverage: item.maxLeverage,
        when,
      }),
    );
  }
  return rows;
}

/** Wallex تعهدی: GET /margin-trade/v1/public/markets */
export function wallexMarginRows(payload: unknown, when: Date): Listing[] {
  const result = obj(payload).result;
  const items = Array.isArray(result) ? result : [];
  const rows: Listing[] = [];
  for (const value of items) {
    const item = obj(value);
    if (!text(item.base) || !text(item.quote)) continue;
    rows.push(
      listing({
        exchange: "Wallex",
        market: "margin",
        symbol: item.symbol || `${text(item.base)}${text(item.quote)}`,
        base: item.base,
        quote: item.quote,
        listingDate: null,
        volume: null,
        maxLeverage: item.max_risk_coef,
        when,
      }),
    );
  }
  return rows;
}

/** Bitpin تعهدی: GET /v1/mrg/margin/markets/ */
export function bitpinMarginRows(payload: unknown, when: Date): Listing[] {
  const items = Array.isArray(payload) ? payload : [];
  const rows: Listing[] = [];
  for (const value of items) {
    const item = obj(value);
    if (text(item.state) !== "global_active") continue;
    const code = text(obj(item.market).code);
    const parts = code.split("_");
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
    rows.push(
      listing({
        exchange: "Bitpin",
        market: "margin",
        symbol: code,
        base: parts[0],
        quote: parts[1],
        listingDate: null,
        volume: null,
        maxLeverage: item.max_leverage,
        when,
      }),
    );
  }
  return rows;
}

/** Bitpin OTC/convert: markets with otc_tradable on GET /v5/mkt/markets/ */
export function bitpinConvertRows(payload: unknown, when: Date): Listing[] {
  const record = obj(payload);
  const items = Array.isArray(record.results) ? record.results : Array.isArray(payload) ? payload : [];
  const rows: Listing[] = [];
  for (const value of items) {
    const item = obj(value);
    if (item.otc_tradable !== true || item.for_test === true || item.coming_soon === true) continue;
    const base = text(obj(item.currency1).code);
    const quote = text(obj(item.currency2).code);
    const symbol = text(item.code);
    if (!base || !quote || !symbol) continue;
    const book = obj(item.order_book_info);
    rows.push(
      listing({
        exchange: "Bitpin",
        market: "convert",
        symbol,
        base,
        quote,
        listingDate: null,
        volume: book.value,
        when,
      }),
    );
  }
  return rows;
}

/** Tabdeal Tdex: GET /r/swap/dex_swap_prices/ keyed by ETH, BNB, and S. */
export function tdexRows(payload: unknown, when: Date): Listing[] {
  const book = obj(payload);
  const rows: Listing[] = [];
  for (const [quote, value] of Object.entries(book)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      const item = obj(entry);
      if (item.active === false) continue;
      if (item.can_buy === false && item.can_sell === false) continue;
      const base = text(item.currency_symbol);
      if (!base || !quote) continue;
      rows.push(
        listing({
          exchange: "Tabdeal",
          market: "alpha",
          symbol: `${base}_${quote}`,
          base,
          quote,
          listingDate: null,
          volume: null,
          when,
        }),
      );
    }
  }
  return rows;
}

export function leverageOf(value: unknown): number | null {
  return num(value);
}
