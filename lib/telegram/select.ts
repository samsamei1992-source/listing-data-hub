import { NOBITEX_LISTED_MARKETS } from "../announcements/filter";

const NOBITEX_MARKETS = new Set<string>(NOBITEX_LISTED_MARKETS);

export type TelegramLink = {
  confidence: string;
  nobitexMarkets: string[];
};

/** Same Nobitex book as the announcements filter, but high-confidence links only, English, and not Nobitex itself. */
export function shouldPostAnnouncement(input: {
  exchange: string;
  language: string;
  links: TelegramLink[];
}): boolean {
  if (input.exchange === "Nobitex") return false;
  if (input.language !== "en") return false;
  return input.links.some(
    (link) => link.confidence === "high" && link.nobitexMarkets.some((market) => NOBITEX_MARKETS.has(market)),
  );
}

/** A pending or sent row already owns the announcement. An error row can be tried again. */
export function claimDecision(existing: { status: string } | null): "send" | "skip" {
  if (!existing) return "send";
  if (existing.status === "pending" || existing.status === "sent") return "skip";
  return "send";
}
