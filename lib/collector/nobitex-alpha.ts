import { z } from "zod";
import { canonicalBase } from "./aliases";
import { normalizeContract } from "./chains";
import { listing } from "./http";
import type { ContractRow } from "./networks";

const ticker = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}_.-]+$/u);
const market = z.object({
  marketId: z.number().int().positive(),
  baseCurrencySymbol: ticker,
  quoteCurrencySymbol: ticker,
  baseContractAddress: z.string().trim().regex(/^0x[0-9a-f]{40}$/i),
  status: z.string().trim().min(1),
});
const response = z.object({
  status: z.literal("ok"),
  result: z.array(z.object({
    network: z.enum(["ETH", "BASE", "BSC", "ROBINHOOD"]),
    markets: z.array(market),
  })).min(1),
  hasNext: z.literal(false),
});
const chains = { ETH: "Ethereum", BASE: "Base", BSC: "BSC", ROBINHOOD: "Robinhood" };

/** A complete options response is listing evidence; prices are not listing dates or volumes. */
export function parseNobitexAlpha(payload: unknown, capturedAt: Date) {
  if (!Number.isFinite(capturedAt.getTime())) throw new Error("Invalid snapshot time");
  const parsed = response.parse(payload);
  const ids = new Set<number>();
  const networks = new Set<string>();
  const rows = [];
  const contracts: ContractRow[] = [];
  for (const group of parsed.result) {
    if (networks.has(group.network)) throw new Error(`Duplicate network ${group.network}`);
    networks.add(group.network);
    for (const item of group.markets) {
      if (ids.has(item.marketId)) throw new Error(`Duplicate marketId ${item.marketId}`);
      ids.add(item.marketId);
      // An unavailable market remains in the catalog; availability is not a delisting.
      rows.push(listing({
        exchange: "Nobitex", market: "alpha", symbol: String(item.marketId),
        base: item.baseCurrencySymbol, quote: item.quoteCurrencySymbol,
        listingDate: null, volume: null, when: capturedAt,
      }));
      contracts.push({
        canonical: canonicalBase(item.baseCurrencySymbol), chain: chains[group.network],
        contractAddress: normalizeContract(item.baseContractAddress),
        source: "nobitex-alpha-options", ambiguous: false,
      });
    }
  }
  if (!rows.length) throw new Error("Empty Alpha snapshot; existing listings were not changed");
  return { rows, contracts, networks: [...networks] };
}
