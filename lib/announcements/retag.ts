import { storedAnnouncementCategory } from "./category";
import { classifyAnnouncement, isDepositSubcategory } from "./classify";
import { extractTokens, type TokenHit } from "./tokens";

export type PlannedTag = {
  /** Stored `v3.ann_category` value. `market_change` is already `market_condition`. */
  category: string;
  subcategory: string | null;
  tokens: TokenHit[];
};

export type RetagExample = {
  title: string;
  url: string;
  categoryFrom: string;
  categoryTo: string;
  removed: string[];
  added: string[];
  changed: string[];
};

export function planAnnouncementTag(
  title: string,
  excerpt: string,
  known: Set<string>,
  sourceCategory?: string | null,
): PlannedTag {
  const classified = classifyAnnouncement(title, excerpt, sourceCategory);
  return {
    category: storedAnnouncementCategory(classified.category),
    subcategory: classified.subcategory,
    tokens: extractTokens(title, excerpt, known, { networkOnly: isDepositSubcategory(classified.subcategory) }),
  };
}
