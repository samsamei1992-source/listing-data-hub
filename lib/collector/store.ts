import type { PriceBook } from "./pricing";
import type { Listing, SourceResult } from "./types";
import { ensureV3, listingCount } from "../v3/ensure";
import { storeListings } from "../v3/listings";

/** Idempotent schema apply used by the Vercel build and by the cron routes. */
export async function ensureSchema(): Promise<void> {
  await ensureV3();
}

export async function migrate(): Promise<void> {
  await ensureV3();
}

export async function instrumentCount(): Promise<number> {
  return listingCount();
}

export async function storeRun(
  rows: Listing[],
  book: PriceBook,
  _kind: string,
  results: SourceResult[],
): Promise<number> {
  return storeListings(rows, book, results);
}
