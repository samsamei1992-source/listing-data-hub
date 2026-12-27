import { CollectError, arr, getJson, listing, obj, parseDay, text } from "./http";
import type { Listing } from "./types";

const PRODUCTS = "https://api.coinbase.com/api/v3/brokerage/market/products";

function productsOf(payload: unknown): Record<string, unknown>[] {
  return arr(obj(payload).products).map((item) => obj(item));
}

function disabled(row: Record<string, unknown>): boolean {
  return row.is_disabled === true || row.trading_disabled === true;
}

function cdeRoot(value: string): boolean {
  return value.toUpperCase().startsWith("CDE");
}

/** Public Coinbase Advanced Trade spot catalog. Active online, non-disabled pairs only. */
export function coinbaseSpotRows(payload: unknown, when: Date): Listing[] {
  const rows: Listing[] = [];
  for (const row of productsOf(payload)) {
    if (row.status !== "online" || disabled(row)) continue;
    const symbol = text(row.product_id).trim();
    const base = text(row.base_currency_id).trim();
    const quote = text(row.quote_currency_id).trim();
    if (!symbol || !base || !quote) continue;
    rows.push(
      listing({
        exchange: "Coinbase",
        market: "spot",
        symbol,
        base,
        quote,
        listingDate: parseDay(text(row.new_at)),
        volume: row.approximate_quote_24h_volume,
        when,
      }),
    );
  }
  return rows;
}

function futuresBase(row: Record<string, unknown>): string {
  const details = obj(row.future_product_details);
  return text(details.contract_root_unit || row.base_currency_id).trim();
}

function cryptoFuture(row: Record<string, unknown>, base: string): boolean {
  if (cdeRoot(base) || cdeRoot(text(row.product_id))) return false;
  const details = obj(row.future_product_details);
  if (details.non_crypto === true) return false;
  const assetType = text(details.futures_asset_type);
  if (assetType && assetType !== "FUTURES_ASSET_TYPE_CRYPTO") return false;
  return Boolean(base);
}

/** Public Coinbase futures catalog. Non-disabled crypto contracts only; CDE* equity roots are skipped. */
export function coinbaseFuturesRows(payload: unknown, when: Date): Listing[] {
  const rows: Listing[] = [];
  for (const row of productsOf(payload)) {
    if (disabled(row)) continue;
    const symbol = text(row.product_id).trim();
    const base = futuresBase(row);
    const quote = text(row.quote_currency_id).trim() || "USD";
    if (!symbol || !cryptoFuture(row, base)) continue;
    rows.push(
      listing({
        exchange: "Coinbase",
        market: "futures",
        symbol,
        base,
        quote,
        listingDate: parseDay(text(row.new_at)),
        volume: row.approximate_quote_24h_volume,
        when,
      }),
    );
  }
  return rows;
}

export async function coinbaseSpot(when: Date): Promise<Listing[]> {
  const payload = await getJson(PRODUCTS, { product_type: "SPOT", limit: 1000 });
  const rows = coinbaseSpotRows(payload, when);
  if (!rows.length) throw new CollectError("Coinbase spot list was empty");
  return rows;
}

export async function coinbaseFutures(when: Date): Promise<Listing[]> {
  const payload = await getJson(PRODUCTS, { product_type: "FUTURE", limit: 1000 });
  const rows = coinbaseFuturesRows(payload, when);
  if (!rows.length) throw new CollectError("Coinbase futures list was empty");
  return rows;
}
