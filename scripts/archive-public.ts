import { closePool, getPool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { databaseHost, planArchive, PUBLIC_TABLES, type ArchiveMode, type Placement, type PublicTable } from "./archive-public-plan";

loadEnv();

type Located = { schema: string; name: string; kind: string };

async function locate(): Promise<Located[]> {
  const result = await getPool().query<Located>(
    `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'archive_public')
       AND c.relkind IN ('r', 'p', 'v', 'm')
     ORDER BY n.nspname, c.relname`,
  );
  return result.rows;
}

function placementOf(rows: Located[]): Partial<Record<PublicTable, Placement>> {
  const known = new Set<string>(PUBLIC_TABLES);
  const placement: Partial<Record<PublicTable, Placement>> = {};
  for (const row of rows) {
    if (!known.has(row.name) || (row.kind !== "r" && row.kind !== "p")) continue;
    const table = row.name as PublicTable;
    if (row.schema === "public" || row.schema === "archive_public") placement[table] = row.schema;
  }
  return placement;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const restore = args.includes("--restore");
  const unknown = args.filter((arg) => arg !== "--apply" && arg !== "--restore");
  if (unknown.length) throw new Error(`Unknown argument ${unknown.join(" ")}. Use --apply and, to move tables back, --restore.`);
  const mode: ArchiveMode = restore ? "restore" : "archive";
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  console.log(`[archive-public] host ${databaseHost(connectionString)}`);
  console.log(`[archive-public] mode ${mode}${apply ? " apply" : " dry-run"}`);

  const located = await locate();
  const known = new Set<string>(PUBLIC_TABLES);
  const plan = planArchive({
    mode,
    placement: placementOf(located),
    extraPublicTables: located.filter((row) => row.schema === "public" && (row.kind === "r" || row.kind === "p") && !known.has(row.name)).map((row) => row.name),
    publicViews: located.filter((row) => row.schema === "public" && (row.kind === "v" || row.kind === "m")).map((row) => row.name),
    extraArchiveTables: located.filter((row) => row.schema === "archive_public" && (row.kind === "r" || row.kind === "p") && !known.has(row.name)).map((row) => row.name),
  });

  for (const move of plan.moves) console.log(`[archive-public] move ${move.from}.${move.table} -> ${move.to}.${move.table}`);
  for (const table of plan.already) console.log(`[archive-public] already in ${mode === "archive" ? "archive_public" : "public"}: ${table}`);
  for (const error of plan.errors) console.error(`[archive-public] ${error}`);
  if (plan.errors.length) throw new Error("archive plan has errors; nothing was moved");
  if (!apply) {
    console.log("[archive-public] dry-run only; pass --apply to move tables");
    return;
  }
  if (!plan.moves.length) {
    console.log("[archive-public] nothing to move");
    return;
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA IF NOT EXISTS archive_public");
    for (const move of plan.moves) {
      await client.query(`ALTER TABLE ${move.from}.${move.table} SET SCHEMA ${move.to}`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  console.log(`[archive-public] moved ${plan.moves.length} tables`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
