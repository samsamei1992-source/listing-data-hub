const BODY_EXCHANGES = new Set(["Binance", "Bybit", "Ourbit"]);

export function excerptIsTitleOnly(title: string, excerpt: string | null): boolean {
  const body = (excerpt ?? "").replace(/\s+/g, " ").trim();
  const head = title.replace(/\s+/g, " ").trim();
  return !body || body === head;
}

export function excerptLooksTruncated(excerpt: string | null): boolean {
  return (excerpt ?? "").trimEnd().endsWith("…");
}

/** Shared LBank summaries, plus Binance/Bybit/Ourbit rows whose excerpt is missing, just the title, or cut off. */
export function excerptRefreshIds(rows: { id: string; exchange: string; title: string; excerpt: string | null }[]): Set<string> {
  const ids = sharedExcerptIds(rows);
  for (const row of rows) {
    const thin = excerptIsTitleOnly(row.title, row.excerpt);
    const cut = excerptLooksTruncated(row.excerpt);
    if (BODY_EXCHANGES.has(row.exchange) && (thin || cut)) ids.add(row.id);
    if (row.exchange === "LBank" && cut) ids.add(row.id);
  }
  return ids;
}

/** Same opening text on two notices means the stored excerpt was reused from another post. */
export function sharedExcerptIds(rows: { id: string; excerpt: string | null }[]): Set<string> {
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const key = (row.excerpt ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (key.length < 40) continue;
    const list = groups.get(key) ?? [];
    list.push(row.id);
    groups.set(key, list);
  }
  const shared = new Set<string>();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (const id of list) shared.add(id);
  }
  return shared;
}
