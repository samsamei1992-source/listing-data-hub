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

/**
 * Tabdeal اهرم کلاسیک. The web app calls
 * GET https://api-web.tabdeal.org/margin/isolated-margin-config/
 * (`fetchIsolatedMarginConfig`). `leverage` is the published maximum.
 */
export function tabdealMarginRows(payload: unknown, when: Date): Listing[] {
  const items = Array.isArray(payload) ? payload : [];
  const rows: Listing[] = [];
  for (const value of items) {
    const item = obj(value);
    const pair = obj(item.pair);
    const base = text(obj(obj(item.first_currency_config).currency).symbol);
    const quote = text(obj(obj(item.second_currency_config).currency).symbol);
    const symbol = text(pair.symbol);
    if (!base || !quote || !symbol) continue;
    rows.push(
      listing({
        exchange: "Tabdeal",
        market: "margin",
        symbol,
        base,
        quote,
        listingDate: null,
        volume: null,
        maxLeverage: item.leverage,
        when,
      }),
    );
  }
  return rows;
}

const CONVERT_QUOTES = ["IRT", "USDT"];

/**
 * Tabdeal خرید آسان. The swap page calls
 * GET https://api-web.tabdeal.org/swap/currencies/v2/
 * (`fetchSwapCurrenciesInfo`). A coin is listed against تومان or تتر when
 * that quote's genre can pay for the coin's genre, the same check the page
 * uses (`pairs_as_dict`). A forbidden destination is left out.
 */
export function tabdealConvertRows(payload: unknown, when: Date): Listing[] {
  const record = obj(payload);
  const currencies = Array.isArray(record.currencies) ? record.currencies : [];
  const graph = obj(record.pairs_as_dict);
  const forbidden = Array.isArray(record.forbidden_swaps) ? record.forbidden_swaps : [];
  const blockedTo = new Set<string>();
  const blockedPair = new Set<string>();
  for (const value of forbidden) {
    const row = obj(value);
    const from = row.from_currency == null ? "" : text(obj(row.from_currency).symbol).toUpperCase();
    const to = row.to_currency == null ? "" : text(obj(row.to_currency).symbol).toUpperCase();
    if (!to) continue;
    if (!from) blockedTo.add(to);
    else blockedPair.add(`${from}->${to}`);
  }
  const bySymbol = new Map<string, { symbol: string; genre: string; listed: boolean }>();
  for (const value of currencies) {
    const item = obj(value);
    const symbol = text(item.symbol).toUpperCase();
    if (!symbol) continue;
    bySymbol.set(symbol, {
      symbol,
      genre: text(item.genre).toLowerCase(),
      listed: item.active !== false && item.swappable !== false && item.show_for_swap !== false,
    });
  }
  const allowedGenres = (genre: string) => {
    const list = graph[genre] ?? graph[genre.toUpperCase()] ?? graph[genre.toLowerCase()];
    return new Set((Array.isArray(list) ? list : []).map((item) => text(item).toLowerCase()));
  };
  const rows: Listing[] = [];
  for (const base of bySymbol.values()) {
    if (!base.listed || CONVERT_QUOTES.includes(base.symbol) || blockedTo.has(base.symbol)) continue;
    for (const quoteSymbol of CONVERT_QUOTES) {
      const quote = bySymbol.get(quoteSymbol);
      if (!quote?.listed) continue;
      if (!allowedGenres(quote.genre).has(base.genre)) continue;
      if (blockedPair.has(`${quote.symbol}->${base.symbol}`)) continue;
      rows.push(
        listing({
          exchange: "Tabdeal",
          market: "convert",
          symbol: `${base.symbol}_${quote.symbol}`,
          base: base.symbol,
          quote: quote.symbol,
          listingDate: null,
          volume: null,
          when,
        }),
      );
    }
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
