import { EDUCATIONAL_TITLE, LESSON_TITLE, LISTING_TITLE, RULES, STRONG_TITLE, type AnnouncementCategory } from "./rules";

export type Classification = {
  category: AnnouncementCategory;
  subcategory: string | null;
};

/** Network, wallet, and deposit notices. One page kind, several stored subcategories. */
export const DEPOSIT_SUBCATEGORIES = ["wallet_maintenance", "network_upgrade", "hard_fork", "deposit_withdrawal"] as const;

export function isDepositSubcategory(value: string | null | undefined): boolean {
  return !!value && (DEPOSIT_SUBCATEGORIES as readonly string[]).includes(value);
}

export function foldAnnouncementText(value: string): string {
  return value.replace(/\u200c/g, "").toLowerCase();
}

function contains(text: string, phrase: string): boolean {
  return text.includes(foldAnnouncementText(phrase));
}

export function outOfScopeTitle(title: string): boolean {
  if (LESSON_TITLE.test(title)) return true;
  return (EDUCATIONAL_TITLE.test(title) || LISTING_TITLE.test(title)) && !STRONG_TITLE.test(title);
}

function classifyTitle(title: string, excerpt: string): Classification {
  const text = foldAnnouncementText(`${title}\n${excerpt}`);
  for (const rule of RULES) {
    const required = (rule.all ?? []).every((phrase) => contains(text, phrase));
    const optional = rule.any.some((phrase) => contains(text, phrase));
    if (required && optional) {
      return { category: rule.category, subcategory: rule.subcategory };
    }
  }
  return { category: "other", subcategory: null };
}

/**
 * Map a feed's own category onto ours when the title has no specific rule.
 * Mixed catalogs (Binance "Maintenance Updates", OKX "Trading updates", Bybit
 * maintenance_updates) stay unmapped so the title decides.
 */
export function classificationFromSource(sourceCategory: string | null | undefined): Classification | null {
  if (!sourceCategory?.trim()) return null;
  const folded = sourceCategory.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (/\bdelist/.test(folded)) return { category: "delisting", subcategory: "delisting" };
  if (/\bnew (cryptocurrency )?listings?\b/.test(folded)) return { category: "listing", subcategory: "listing" };
  if (/\bdeposits?\b/.test(folded) && /\bwithdrawals?\b/.test(folded)) {
    return { category: "market_change", subcategory: "deposit_withdrawal" };
  }
  if (/\bwallet maintenance\b/.test(folded)) return { category: "market_change", subcategory: "wallet_maintenance" };
  return null;
}

export function classifyAnnouncement(title: string, excerpt = "", sourceCategory?: string | null): Classification {
  if (outOfScopeTitle(title)) return { category: "other", subcategory: null };
  const fromTitle = classifyTitle(title, "");
  const fromAll = excerpt.trim() ? classifyTitle(title, excerpt) : fromTitle;
  // A merger, swap, or migration in the title or the body stays a rebrand, even when the title is a deposit halt.
  if (fromAll.subcategory === "token_swap" || fromAll.subcategory === "rename") return fromAll;
  // "Delist X" in the title and "spot" in the body is still a spot delisting.
  if (
    fromTitle.category === "delisting" &&
    fromTitle.subcategory === "delisting" &&
    fromAll.category === "delisting" &&
    fromAll.subcategory !== "delisting"
  ) {
    return fromAll;
  }
  if (fromTitle.category !== "other") return fromTitle;
  if (fromAll.category !== "other") return fromAll;
  return classificationFromSource(sourceCategory) ?? fromAll;
}

export function languageOf(text: string): "fa" | "en" {
  return /[\u0600-\u06FF]/.test(text) ? "fa" : "en";
}
