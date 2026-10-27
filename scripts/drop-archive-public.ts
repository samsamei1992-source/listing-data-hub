import { closePool, getPool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { databaseHost, PUBLIC_TABLES } from "./archive-public-plan";

loadEnv();

/**
 * Drops schema archive_public. Run this only after the archive move has been
 * checked and v3 has been serving production. It does not touch schema v3 or public.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm-drop");
  const unknown = args.filter((arg) => arg !== "--confirm-drop");
  if (unknown.length) throw new Error(`Unknown argument ${unknown.join(" ")}. The only flag is --confirm-drop.`);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  console.log(`[drop-archive-public] host ${databaseHost(connectionString)}`);

  const located = await getPool().query<{ schema: string; name: string }>(
    `SELECT n.nspname AS schema, c.relname AS name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'archive_public')
       AND c.relkind IN ('r', 'p')
       AND c.relname = ANY($1::text[])`,
    [PUBLIC_TABLES],
  );
  const inArchive = new Set(located.rows.filter((row) => row.schema === "archive_public").map((row) => row.name));
  const inPublic = located.rows.filter((row) => row.schema === "public").map((row) => row.name);
  const missing = PUBLIC_TABLES.filter((table) => !inArchive.has(table));
  console.log(`[drop-archive-public] archive_public holds ${inArchive.size} of ${PUBLIC_TABLES.length} old tables`);
  if (inPublic.length) throw new Error(`refusing: still in public: ${inPublic.join(", ")}. Restore is scripts/archive-public.ts --restore.`);
  if (missing.length) throw new Error(`refusing: not in archive_public: ${missing.join(", ")}`);
  if (!confirm) {
    console.log("[drop-archive-public] dry-run only; pass --confirm-drop to DROP SCHEMA archive_public CASCADE");
    return;
  }

  await getPool().query("DROP SCHEMA archive_public CASCADE");
  console.log("[drop-archive-public] dropped schema archive_public");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
