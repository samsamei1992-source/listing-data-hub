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
