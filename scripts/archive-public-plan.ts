/** Tables created by the old public schema. Order matches `lib/collector/schema.ts` before it was removed. */
export const PUBLIC_TABLES = [
  "runs",
  "source_results",
  "instruments",
  "presence",
  "snapshots",
  "meta",
  "token_contracts",
  "contract_decimals",
  "announcements",
  "announcement_tokens",
  "announcement_cursors",
  "selections",
  "selection_tokens",
  "logo_assets",
  "nobitex_content",
  "fa_catalog",
  "rango_tokens",
  "alpha_checks",
] as const;

export type PublicTable = (typeof PUBLIC_TABLES)[number];
export type Placement = "public" | "archive_public" | "missing";
export type ArchiveMode = "archive" | "restore";

export type ArchiveMove = {
  table: PublicTable;
  from: "public" | "archive_public";
  to: "public" | "archive_public";
};

export type ArchivePlan = {
  moves: ArchiveMove[];
  already: PublicTable[];
  errors: string[];
};

export function planArchive(input: {
  mode: ArchiveMode;
  placement: Partial<Record<PublicTable, Placement>>;
  extraPublicTables: string[];
  publicViews: string[];
  extraArchiveTables: string[];
}): ArchivePlan {
  const moves: ArchiveMove[] = [];
  const already: PublicTable[] = [];
  const errors: string[] = [];
  const source = input.mode === "archive" ? "public" : "archive_public";
  const target = input.mode === "archive" ? "archive_public" : "public";

  for (const table of PUBLIC_TABLES) {
    const place = input.placement[table] ?? "missing";
    if (place === source) moves.push({ table, from: source, to: target });
    else if (place === target) already.push(table);
    else errors.push(`${table} is in neither public nor archive_public`);
  }

  if (input.extraPublicTables.length) {
    errors.push(`unexpected public base tables: ${input.extraPublicTables.join(", ")}`);
  }
  if (input.publicViews.length) {
    errors.push(`unexpected public views: ${input.publicViews.join(", ")}`);
  }
  if (input.extraArchiveTables.length) {
    errors.push(`unexpected archive_public tables: ${input.extraArchiveTables.join(", ")}`);
  }

  return { moves, already, errors };
}

/** Hostname and port only. Never return the user, password, or path. */
export function databaseHost(connectionString: string): string {
  const url = new URL(connectionString);
  return url.host;
}
