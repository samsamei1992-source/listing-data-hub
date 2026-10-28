import { createHmac } from "node:crypto";

import { CollectError, Unavailable, arr, getJson, listing, messageOf, msDate, num, obj, postJson, splitSuffix, text } from "./http";
import {
  bitpinConvertRows,
  bitpinMarginRows,
  nobitexMarginRows,
  tabdealConvertRows,
  tabdealMarginRows,
  tdexRows,
  wallexMarginRows,
} from "./local-markets";
import { PriceBook } from "./pricing";
import type { Listing } from "./types";

const BYBIT_HOSTS = ["https://api.bybit.com", "https://api.bytick.com"];
const BYBIT_ALPHA_PUBLIC = [
  "https://api.bybit.com/v5/market/alpha/tokens",
  "https://api2.bybit.com/spot/api/alpha/public/token/list",
  "https://api2.bybit.com/spot/api/alpha/v1/token/list",
];
const NOBITEX_CONVERT = [
  "https://apiv2.nobitex.ir/v2/otc/markets",
  "https://apiv2.nobitex.ir/otc/markets",
  "https://apiv2.nobitex.ir/v2/convert/pairs",
  "https://apiv2.nobitex.ir/convert/pairs",
];
type SourceFn = (when: Date) => Promise<Listing[]>;

let bybitHostPromise: Promise<string> | null = null;

async function binanceSpot(when: Date): Promise<Listing[]> {
  const tickers = new Map<string, Record<string, unknown>>();
  for (const item of arr(await getJson("https://data-api.binance.vision/api/v3/ticker/24hr"))) {
    const row = obj(item);
    tickers.set(text(row.symbol), row);
  }
  const info = obj(await getJson("https://data-api.binance.vision/api/v3/exchangeInfo"));
  const rows: Listing[] = [];
  for (const item of arr(info.symbols)) {
    const row = obj(item);
    if (row.status !== "TRADING") continue;
    const ticker = tickers.get(text(row.symbol)) ?? {};
    rows.push(
      listing({
        exchange: "Binance",
        market: "spot",
        symbol: row.symbol,
        base: row.baseAsset,
        quote: row.quoteAsset,
        listingDate: null,
        volume: ticker.quoteVolume,
        when,
      }),
    );
  }
  return rows;
}

async function binanceFutures(when: Date): Promise<Listing[]> {
  const errors: string[] = [];
  let info: Record<string, unknown> | null = null;
  for (const url of [
    "https://data-api.binance.vision/fapi/v1/exchangeInfo",
    "https://www.binance.com/fapi/v1/exchangeInfo",
  ]) {
    try {
      info = obj(await getJson(url));
      break;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!info) throw new CollectError(errors.join(" ; "));
  const rows: Listing[] = [];
  for (const item of arr(info.symbols)) {
    const row = obj(item);
    if (row.status !== "TRADING") continue;
    rows.push(
      listing({
        exchange: "Binance",
        market: "futures",
        symbol: row.symbol,
        base: row.baseAsset,
        quote: row.quoteAsset,
        listingDate: msDate(row.onboardDate),
        volume: null,
        when,
      }),
    );
  }
  return rows;
}

async function binanceAlpha(when: Date): Promise<Listing[]> {
  const payload = obj(
    await getJson("https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list"),
  );
  const code = text(payload.code);
  if (code !== "000000" && code !== "0") throw new CollectError(`Binance Alpha code ${code}`);
  const rows: Listing[] = [];
  for (const item of arr(payload.data)) {
    const row = obj(item);
    if (row.fullyDelisted || row.offline) continue;
    rows.push(
      listing({
        exchange: "Binance",
        market: "alpha",
        symbol: row.alphaId || row.tokenId,
        base: row.symbol,
        quote: "USD",
        listingDate: msDate(row.listingTime),
        volume: row.volume24h,
        when,
      }),
    );
  }
  return rows;
}

async function okx(kind: string, market: string, when: Date): Promise<Listing[]> {
  const tickers = obj(await getJson(`https://www.okx.com/api/v5/market/tickers?instType=${kind}`));
  const instruments = obj(await getJson(`https://www.okx.com/api/v5/public/instruments?instType=${kind}`));
  if (tickers.code !== "0" || instruments.code !== "0") {
    throw new CollectError(text(tickers.msg || instruments.msg || "OKX error"));
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of arr(tickers.data)) {
    const row = obj(item);
    byId.set(text(row.instId), row);
  }
  const rows: Listing[] = [];
  for (const item of arr(instruments.data)) {
    const row = obj(item);
    if (row.state !== "live") continue;
    const instId = text(row.instId);
    let base: unknown;
    let quote: unknown;
    if (kind === "SPOT") {
      base = row.baseCcy;
      quote = row.quoteCcy;
    } else {
      const parts = instId.split("-");
      base = parts.length >= 2 ? parts[0] : instId;
      quote = parts.length >= 2 ? parts[1] : "";
    }
    const ticker = byId.get(instId) ?? {};
    const volCcy = num(ticker.volCcy24h);
    const last = num(ticker.last);
    const volume = kind === "SPOT" ? volCcy : volCcy == null ? null : volCcy * (last || 0);
    rows.push(
      listing({
        exchange: "OKX",
        market,
        symbol: instId,
        base,
        quote,
        listingDate: msDate(row.listTime),
        volume,
        when,
      }),
    );
  }
  return rows;
}

async function probeBybitHost(): Promise<string> {
  const errors: string[] = [];
  for (const host of BYBIT_HOSTS) {
    try {
      const payload = obj(await getJson(`${host}/v5/market/time`));
      if (payload.retCode === 0) return host;
      errors.push(`${host}: ${text(payload.retMsg)}`);
    } catch (error) {
      errors.push(`${host}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new CollectError(errors.join(" ; "));
}

function bybitHost(): Promise<string> {
  if (!bybitHostPromise) {
    bybitHostPromise = probeBybitHost().catch((error: unknown) => {
      bybitHostPromise = null;
      throw error;
    });
  }
  return bybitHostPromise;
}

async function bybitList(host: string, path: string, params: Record<string, string | number>): Promise<Record<string, unknown>[]> {
  let cursor = "";
  const items: Record<string, unknown>[] = [];
  for (let page = 0; page < 40; page += 1) {
    const query = { ...params };
    if (cursor) query.cursor = cursor;
    const payload = obj(await getJson(`${host}${path}`, query));
    if (payload.retCode !== 0) throw new CollectError(text(payload.retMsg || "Bybit error"));
    const result = obj(payload.result);
    for (const item of arr(result.list)) items.push(obj(item));
    cursor = text(result.nextPageCursor);
    if (!cursor) break;
  }
  return items;
}

async function bybitMarket(category: string, market: string, when: Date): Promise<Listing[]> {
  const host = await bybitHost();
  const tickers = new Map<string, Record<string, unknown>>();
  for (const item of await bybitList(host, "/v5/market/tickers", { category })) {
    tickers.set(text(item.symbol), item);
  }
  const rows: Listing[] = [];
  for (const item of await bybitList(host, "/v5/market/instruments-info", { category, limit: 1000 })) {
    if (item.status !== "Trading") continue;
    const symbol = text(item.symbol);
    const ticker = tickers.get(symbol) ?? {};
    rows.push(
      listing({
        exchange: "Bybit",
        market,
        symbol,
        base: item.baseCoin,
        quote: item.quoteCoin,
        listingDate: msDate(item.launchTime),
        volume: ticker.turnover24h,
        when,
      }),
    );
  }
  return rows;
}

function bybitSign(body: string): Record<string, string> {
  const key = (process.env.BYBIT_API_KEY ?? "").trim();
  const secret = (process.env.BYBIT_API_SECRET ?? "").trim();
  if (!key || !secret) {
    throw new CollectError(
      "Bybit Alpha's documented list is signed. Set BYBIT_API_KEY and BYBIT_API_SECRET. Public Alpha URLs did not return a token list.",
    );
  }
  const timestamp = String(Date.now());
  const window = "5000";
  const signature = createHmac("sha256", secret).update(`${timestamp}${key}${window}${body}`).digest("hex");
  return {
    "X-BAPI-API-KEY": key,
    "X-BAPI-TIMESTAMP": timestamp,
    "X-BAPI-RECV-WINDOW": window,
    "X-BAPI-SIGN": signature,
    "Content-Type": "application/json",
  };
}

function alphaTokens(payload: Record<string, unknown>): Record<string, unknown>[] {
  const result = payload.result;
  if (Array.isArray(result)) return result.map((item) => obj(item));
  if (result && typeof result === "object") {
    const record = obj(result);
    for (const key of ["list", "tokens", "data"]) {
      if (Array.isArray(record[key])) return arr(record[key]).map((item) => obj(item));
    }
  }
  if (Array.isArray(payload.data)) return arr(payload.data).map((item) => obj(item));
  return [];
}

function rowsFromAlpha(payload: Record<string, unknown>, when: Date, volumes: Map<string, unknown>): Listing[] {
  const rows: Listing[] = [];
  for (const item of alphaTokens(payload)) {
    const symbol = text(item.symbol || item.tokenSymbol);
    if (!symbol) continue;
    const tokenCode = text(item.tokenCode || item.tokenAddress || symbol);
    const chain = text(item.chainCode);
    const key = `${chain}:${text(item.tokenAddress || tokenCode)}`;
    const volume = volumes.get(key) ?? item.vol24h ?? item.volume24h;
    rows.push(
      listing({
        exchange: "Bybit",
        market: "alpha",
        symbol: tokenCode,
        base: symbol,
        quote: "USD",
        listingDate: msDate(item.createTime || item.listingTime),
        volume,
        when,
      }),
    );
  }
  return rows;
}

async function bybitAlphaVolumes(host: string, tokens: Record<string, unknown>[]): Promise<Map<string, unknown>> {
  const pairs: { chainCode: string; tokenAddress: string }[] = [];
  for (const item of tokens) {
    const chain = text(item.chainCode);
    const address = text(item.tokenAddress);
    if (chain && address) pairs.push({ chainCode: chain, tokenAddress: address });
  }
  const volumes = new Map<string, unknown>();
  for (let offset = 0; offset < pairs.length; offset += 20) {
    const chunk = pairs.slice(offset, offset + 20);
    const raw = JSON.stringify({ tokenAddressInfo: chunk });
    const payload = obj(await postJson(`${host}/v5/alpha/trade/biz-token-price-list`, raw, bybitSign(raw)));
    const result = obj(payload.result);
    for (const info of arr(result.tokenPriceInfoList ?? result.list)) {
      const row = obj(info);
      volumes.set(`${text(row.chainCode)}:${text(row.tokenAddress)}`, row.vol24h);
    }
  }
  return volumes;
}

async function bybitAlpha(when: Date): Promise<Listing[]> {
  const publicErrors: string[] = [];
  for (const url of BYBIT_ALPHA_PUBLIC) {
    try {
      const payload = obj(await getJson(url));
      const rows = rowsFromAlpha(payload, when, new Map());
      if (rows.length) return rows;
      publicErrors.push(`${url}: no tokens in payload`);
    } catch (error) {
      publicErrors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const host = BYBIT_HOSTS[0]!;
  const raw = JSON.stringify({ tokenTag: 0 });
  let headers: Record<string, string>;
  try {
    headers = bybitSign(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CollectError(`${reason} Public attempts: ${publicErrors.join(" | ")}`);
  }
  let payload: Record<string, unknown>;
  try {
    payload = obj(await postJson(`${host}/v5/alpha/trade/biz-token-list`, raw, headers));
  } catch (error) {
    if (error instanceof CollectError) throw error;
    throw new CollectError(`${messageOf(error)}. Public attempts: ${publicErrors.join(" | ")}`);
  }
  const code = payload.retCode;
  if (code != null && code !== 0 && code !== "0") {
    throw new CollectError(text(payload.retMsg || "Bybit Alpha error"));
  }
  const tokens = alphaTokens(payload);
  const volumes = await bybitAlphaVolumes(host, tokens);
  const rows = rowsFromAlpha({ result: tokens }, when, volumes);
  if (!rows.length) {
    throw new CollectError(`Bybit Alpha returned no tokens. Public attempts: ${publicErrors.join(" | ")}`);
  }
  return rows;
}

function coinexOk(payload: Record<string, unknown>): void {
  if (payload.code !== 0 && payload.code !== "0") {
    throw new CollectError(text(payload.message || payload.code));
  }
}

async function coinex(when: Date): Promise<Listing[]> {
  const tickerPayload = obj(await getJson("https://api.coinex.com/v2/spot/ticker"));
  const marketPayload = obj(await getJson("https://api.coinex.com/v2/spot/market"));
  coinexOk(tickerPayload);
  coinexOk(marketPayload);
  const tickers = new Map<string, Record<string, unknown>>();
  for (const item of arr(tickerPayload.data)) {
    const row = obj(item);
    tickers.set(text(row.market), row);
  }
  const rows: Listing[] = [];
  for (const item of arr(marketPayload.data)) {
    const row = obj(item);
    if (row.delisted_at !== 0 && row.delisted_at !== "0" && row.delisted_at != null) continue;
    const market = text(row.market);
    rows.push(
      listing({
        exchange: "CoinEx",
        market: "spot",
        symbol: market,
        base: row.base_ccy,
        quote: row.quote_ccy,
        listingDate: null,
        volume: tickers.get(market)?.value,
        when,
      }),
    );
  }
  const futures = obj(await getJson("https://api.coinex.com/v2/futures/ticker"));
  coinexOk(futures);
  for (const item of arr(futures.data)) {
    const row = obj(item);
    const market = text(row.market);
    if (!market || market.endsWith("_INDEX")) continue;
    const [base, quote] = splitSuffix(market, ["USDT", "USDC", "USD"]);
    rows.push(
      listing({
        exchange: "CoinEx",
        market: "futures",
        symbol: market,
        base,
        quote,
        listingDate: null,
        volume: row.value,
        when,
      }),
    );
  }
  return rows;
}

async function lbank(when: Date): Promise<Listing[]> {
  const spot = obj(await getJson("https://api.lbkex.com/v2/ticker/24hr.do?symbol=all"));
  const rows: Listing[] = [];
  for (const item of arr(spot.data)) {
    const row = obj(item);
    const parts = text(row.symbol).split("_");
    if (parts.length !== 2) continue;
    const ticker = obj(row.ticker);
    rows.push(
      listing({
        exchange: "LBank",
        market: "spot",
        symbol: row.symbol,
        base: parts[0],
        quote: parts[1],
        listingDate: null,
        volume: ticker.turnover,
        when,
      }),
    );
  }
  const futures = obj(await getJson("https://lbkperp.lbank.com/cfd/openApi/v1/pub/marketData?productGroup=SwapU"));
  for (const item of arr(futures.data)) {
    const row = obj(item);
    const symbol = text(row.symbol);
    let [base, quote] = splitSuffix(symbol, ["USDT", "USDC", "USD"]);
    if (quote === "USD" && symbol.endsWith("USDT")) {
      base = symbol.slice(0, -4);
      quote = "USDT";
    }
    rows.push(
      listing({
        exchange: "LBank",
        market: "futures",
        symbol,
        base,
        quote: quote || "USDT",
        listingDate: null,
        volume: row.turnover,
        when,
      }),
    );
  }
  return rows;
}

async function ourbit(when: Date): Promise<Listing[]> {
  const rows: Listing[] = [];
  for (const item of arr(await getJson("https://api.ourbit.com/api/v3/ticker/24hr"))) {
    const row = obj(item);
    const symbol = text(row.symbol);
    const [base, quote] = splitSuffix(symbol, ["USDT", "USDC", "USD"]);
    if (!quote) continue;
    rows.push(
      listing({
        exchange: "Ourbit",
        market: "spot",
        symbol,
        base,
        quote,
        listingDate: null,
        volume: row.quoteVolume,
        when,
      }),
    );
  }
  const futures = obj(await getJson("https://futures.ourbit.com/api/v1/contract/ticker"));
  for (const item of arr(futures.data)) {
    const row = obj(item);
    const parts = text(row.symbol).split("_");
    if (parts.length !== 2) continue;
    rows.push(
      listing({
        exchange: "Ourbit",
        market: "futures",
        symbol: row.symbol,
        base: parts[0],
        quote: parts[1],
        listingDate: null,
        volume: row.amount24,
        when,
      }),
    );
  }
  return rows;
}

function payloadList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const data = obj(payload).data;
  return Array.isArray(data) ? data : [];
}

async function bitunix(when: Date): Promise<Listing[]> {
  const spot = await getJson("https://openapi.bitunix.com/api/spot/v1/common/coin_pair/list");
  const rows: Listing[] = [];
  for (const item of payloadList(spot)) {
    const row = obj(item);
    rows.push(
      listing({
        exchange: "Bitunix",
        market: "spot",
        symbol: row.symbol,
        base: row.base || row.baseCoin,
        quote: row.quote || row.quoteCoin,
        listingDate: msDate(row.listTime || row.launchTime),
        volume: row.quoteVol || row.quoteVolume,
        when,
      }),
    );
  }
  const futures = await getJson("https://fapi.bitunix.com/api/v1/futures/market/tickers");
  for (const item of payloadList(futures)) {
    const row = obj(item);
    const symbol = text(row.symbol);
    const [base, quote] = splitSuffix(symbol, ["USDT", "USDC", "USD"]);
    rows.push(
      listing({
        exchange: "Bitunix",
        market: "futures",
        symbol,
        base,
        quote: quote || "USDT",
        listingDate: null,
        volume: row.quoteVol,
        when,
      }),
    );
  }
  return rows;
}

async function nobitex(when: Date): Promise<Listing[]> {
  const payload = obj(await getJson("https://apiv2.nobitex.ir/market/stats"));
  if (payload.status !== "ok") throw new CollectError("Nobitex stats not ok");
  const rows: Listing[] = [];
  for (const [key, value] of Object.entries(obj(payload.stats))) {
    const item = obj(value);
    if (item.isClosed === true) continue;
    const parts = key.split("-");
    if (parts.length !== 2) continue;
    rows.push(
      listing({
        exchange: "Nobitex",
        market: "spot",
        symbol: key,
        base: parts[0],
        quote: parts[1],
        listingDate: null,
        volume: item.volumeDst,
        when,
      }),
    );
  }
  return rows;
}

async function wallex(when: Date): Promise<Listing[]> {
  const payload = obj(await getJson("https://api.wallex.ir/v1/markets"));
  const symbols = obj(obj(payload.result).symbols);
  const rows: Listing[] = [];
  for (const value of Object.values(symbols)) {
    const item = obj(value);
    rows.push(
      listing({
        exchange: "Wallex",
        market: "spot",
        symbol: item.symbol,
        base: item.baseAsset,
        quote: item.quoteAsset,
        listingDate: null,
        volume: obj(item.stats)["24h_quoteVolume"],
        when,
      }),
    );
  }
  return rows;
}

async function wallexConvert(when: Date): Promise<Listing[]> {
  const payload = obj(await getJson("https://api.wallex.ir/v1/otc/markets"));
  const result = obj(payload.result);
  if (!Object.keys(result).length) throw new CollectError("Wallex OTC payload was empty");
  const rows: Listing[] = [];
  for (const value of Object.values(result)) {
    const item = obj(value);
    const stats = obj(item.stats);
    let volume: unknown = stats["24h_quoteVolume"];
    if (volume == null && num(stats["24h_volume"]) != null && num(stats.lastPrice) != null) {
      volume = num(stats["24h_volume"])! * num(stats.lastPrice)!;
    }
    rows.push(
      listing({
        exchange: "Wallex",
        market: "convert",
        symbol: item.symbol,
        base: item.baseAsset,
        quote: item.quoteAsset,
        listingDate: null,
        volume,
        when,
      }),
    );
  }
  return rows;
}

async function bitpin(when: Date): Promise<Listing[]> {
  const markets = arr(await getJson("https://api.bitpin.ir/api/v1/mkt/markets/"));
  const tickers = new Map<string, Record<string, unknown>>();
  for (const item of arr(await getJson("https://api.bitpin.ir/api/v1/mkt/tickers/"))) {
    const row = obj(item);
    tickers.set(text(row.symbol), row);
  }
  const rows: Listing[] = [];
  for (const item of markets) {
    const row = obj(item);
    if (row.tradable === false || row.suspended === true) continue;
    const symbol = text(row.symbol);
    const ticker = tickers.get(symbol) ?? {};
    rows.push(
      listing({
        exchange: "Bitpin",
        market: "spot",
        symbol,
        base: row.base,
        quote: row.quote,
        listingDate: null,
        volume: ticker.quote_volume || ticker.volume,
        when,
      }),
    );
  }
  return rows;
}

async function tabdeal(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api1.tabdeal.org/r/api/v1/exchangeInfo");
  const items = Array.isArray(payload) ? payload : arr(obj(payload).symbols);
  const rows: Listing[] = [];
  for (const item of items) {
    const row = obj(item);
    if (row.status != null && row.status !== "TRADING") continue;
    rows.push(
      listing({
        exchange: "Tabdeal",
        market: "spot",
        symbol: row.symbol,
        base: row.baseAsset,
        quote: row.quoteAsset,
        listingDate: null,
        volume: null,
        when,
      }),
    );
  }
  return rows;
}

async function nobitexMargin(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://apiv2.nobitex.ir/margin/markets/list");
  const rows = nobitexMarginRows(payload, when);
  if (!rows.length) throw new CollectError("Nobitex margin list was empty");
  return rows;
}

async function wallexMargin(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api.wallex.ir/margin-trade/v1/public/markets");
  const rows = wallexMarginRows(payload, when);
  if (!rows.length) throw new CollectError("Wallex margin list was empty");
  return rows;
}

async function bitpinMargin(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api.bitpin.ir/v1/mrg/margin/markets/");
  const rows = bitpinMarginRows(payload, when);
  if (!rows.length) throw new CollectError("Bitpin margin list was empty");
  return rows;
}

async function bitpinConvert(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api.bitpin.ir/v5/mkt/markets/?limit=2000");
  const rows = bitpinConvertRows(payload, when);
  if (!rows.length) throw new CollectError("Bitpin OTC list was empty");
  return rows;
}

async function tabdealMargin(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api-web.tabdeal.org/margin/isolated-margin-config/");
  const rows = tabdealMarginRows(payload, when);
  if (!rows.length) throw new CollectError("Tabdeal margin list was empty");
  return rows;
}

async function tabdealConvert(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api-web.tabdeal.org/swap/currencies/v2/");
  const rows = tabdealConvertRows(payload, when);
  if (!rows.length) throw new CollectError("Tabdeal convert list was empty");
  return rows;
}

async function tabdealTdex(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api1.tabdeal.org/r/swap/dex_swap_prices/");
  const rows = tdexRows(payload, when);
  if (!rows.length) throw new CollectError("Tabdeal Tdex list was empty");
  return rows;
}

async function tabdealFutures(when: Date): Promise<Listing[]> {
  const payload = await getJson("https://api1.tabdeal.org/r/fapi/v1/exchangeInfo");
  const items = Array.isArray(payload) ? payload : arr(obj(payload).symbols);
  const rows: Listing[] = [];
  for (const item of items) {
    const row = obj(item);
    if (row.status != null && row.status !== "TRADING") continue;
    rows.push(
      listing({
        exchange: "Tabdeal",
        market: "futures",
        symbol: row.symbol,
        base: row.baseAsset,
        quote: row.quoteAsset,
        listingDate: msDate(row.onboardDate),
        volume: null,
        when,
      }),
    );
  }
  return rows;
}

function convertRows(exchange: string, payload: unknown, when: Date): Listing[] {
  let items: unknown[] = [];
  if (Array.isArray(payload)) items = payload;
  else {
    const record = obj(payload);
    for (const key of ["markets", "symbols", "data", "result", "pairs"]) {
      const value = record[key];
      if (Array.isArray(value)) {
        items = value;
        break;
      }
      if (key === "result" && value && typeof value === "object" && !Array.isArray(value)) {
        items = Object.values(value);
        break;
      }
    }
  }
  const rows: Listing[] = [];
  for (const item of items) {
    const row = obj(item);
    if (!Object.keys(row).length) continue;
    const base = row.base || row.baseAsset || row.srcCurrency;
    const quote = row.quote || row.quoteAsset || row.dstCurrency;
    const symbol = row.symbol || row.market;
    if (!base || !quote || !symbol) continue;
    rows.push(
      listing({
        exchange,
        market: "convert",
        symbol,
        base,
        quote,
        listingDate: null,
        volume: row.volume,
        when,
      }),
    );
  }
  return rows;
}

async function probeConvert(exchange: string, urls: readonly string[], when: Date): Promise<Listing[]> {
  const notes: string[] = [];
  for (const url of urls) {
    try {
      const payload = await getJson(url);
      const rows = convertRows(exchange, payload, when);
      if (rows.length) return rows;
      notes.push(`${url} -> 200 but not a convert market list`);
    } catch (error) {
      notes.push(`${url} -> ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Unavailable(`No public convert catalog. ${notes.join(" | ")}`);
}

export const SOURCES: { name: string; run: SourceFn }[] = [
  { name: "Binance spot", run: binanceSpot },
  { name: "Binance futures", run: binanceFutures },
  { name: "Binance alpha", run: binanceAlpha },
  { name: "OKX spot", run: (when) => okx("SPOT", "spot", when) },
  { name: "OKX futures", run: (when) => okx("SWAP", "futures", when) },
  { name: "Bybit spot", run: (when) => bybitMarket("spot", "spot", when) },
  { name: "Bybit futures", run: (when) => bybitMarket("linear", "futures", when) },
  { name: "Bybit alpha", run: bybitAlpha },
  { name: "CoinEx", run: coinex },
  { name: "LBank", run: lbank },
  { name: "Ourbit", run: ourbit },
  { name: "Bitunix", run: bitunix },
  { name: "Nobitex spot", run: nobitex },
  { name: "Nobitex margin", run: nobitexMargin },
  { name: "Nobitex convert", run: (when) => probeConvert("Nobitex", NOBITEX_CONVERT, when) },
  { name: "Wallex spot", run: wallex },
  { name: "Wallex margin", run: wallexMargin },
  { name: "Wallex convert", run: wallexConvert },
  { name: "Bitpin spot", run: bitpin },
  { name: "Bitpin margin", run: bitpinMargin },
  { name: "Bitpin convert", run: bitpinConvert },
  { name: "Tabdeal spot", run: tabdeal },
  { name: "Tabdeal futures", run: tabdealFutures },
  { name: "Tabdeal alpha", run: tabdealTdex },
  { name: "Tabdeal margin", run: tabdealMargin },
  { name: "Tabdeal convert", run: tabdealConvert },
];

export async function buildPriceBook(): Promise<PriceBook> {
  const book = new PriceBook();
  try {
    const stats = obj(await getJson("https://apiv2.nobitex.ir/market/stats"));
    const usdt = obj(obj(stats.stats)["usdt-rls"]);
    book.setRialRate(num(usdt.latest), "Nobitex USDT-RLS");
  } catch (error) {
    book.notes.push(`Nobitex rate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const markets = obj(await getJson("https://api.wallex.ir/v1/markets"));
    const symbols = obj(obj(markets.result).symbols);
    const last = num(obj(obj(symbols.USDTTMN).stats).lastPrice);
    if (last) book.setTomanRate(last, "Wallex USDTTMN");
  } catch (error) {
    book.notes.push(`Wallex rate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    for (const item of arr(await getJson("https://data-api.binance.vision/api/v3/ticker/price"))) {
      const row = obj(item);
      book.absorbUsdtPair(text(row.symbol), num(row.price));
    }
    book.notes.push("majors via Binance vision ticker/price");
  } catch (error) {
    book.notes.push(`Binance prices failed: ${error instanceof Error ? error.message : String(error)}`);
    try {
      const payload = obj(await getJson("https://www.okx.com/api/v5/market/tickers?instType=SPOT"));
      for (const item of arr(payload.data)) {
        const row = obj(item);
        const inst = text(row.instId);
        if (inst.endsWith("-USDT")) book.setUsd(inst.slice(0, -5), num(row.last));
      }
      book.notes.push("majors via OKX spot tickers");
    } catch (okxError) {
      book.notes.push(`OKX prices failed: ${okxError instanceof Error ? okxError.message : String(okxError)}`);
    }
  }
  return book;
}
