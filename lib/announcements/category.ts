/** Public announcements store `market_change`. v3 stores that same row as `market_condition`. */
export function storedAnnouncementCategory(category: string): string {
  return category === "market_change" ? "market_condition" : category;
}

export function presentedAnnouncementCategory(category: string): string {
  return category === "market_condition" ? "market_change" : category;
}
