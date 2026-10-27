import { readFileSync } from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";

const DDL_PATH = path.join(process.cwd(), "docs/data-model-v3/schema-v3.sql");

async function publicObjects(client: PoolClient): Promise<Set<string>> {
  const result = await client.query<{ kind: string; name: string }>(`
    SELECT 'table' AS kind, c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
    UNION ALL
    SELECT 'type', t.typname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype = 'e'
  `);
  return new Set(result.rows.map((row) => `${row.kind}:${row.name}`));
}

/** Create schema v3 from schema-v3.sql. Does not touch public tables.

Re-running is a no-op once v3.asset exists. `--reset` drops schema v3 only.
*/
export async function createV3(pool: Pool, reset: boolean): Promise<void> {
  const client = await pool.connect();
  try {
    const before = await publicObjects(client);
    if (reset) {
      await client.query("DROP SCHEMA IF EXISTS v3 CASCADE");
      console.log("[v3] dropped schema v3");
    }

    const schema = await client.query<{ present: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'v3') AS present",
    );
    const asset = await client.query<{ rel: string | null }>("SELECT to_regclass('v3.asset')::text AS rel");
    if (schema.rows[0]?.present && !asset.rows[0]?.rel) {
      throw new Error("schema v3 exists without v3.asset; re-run with --reset");
    }
    if (asset.rows[0]?.rel) {
      console.log("[v3] schema already present; create step left it in place");
      return;
    }

    await client.query("CREATE SCHEMA v3");
    await client.query("SET search_path TO v3, pg_catalog");
    await client.query(readFileSync(DDL_PATH, "utf8"));
    await client.query("RESET search_path");

    const after = await publicObjects(client);
    const extra = [...after].filter((name) => !before.has(name));
    if (extra.length > 0) {
      throw new Error(`create step touched public objects: ${extra.join(", ")}`);
    }

    const tables = await client.query<{ n: string }>(`
      SELECT COUNT(*)::text AS n
      FROM information_schema.tables
      WHERE table_schema = 'v3' AND table_type = 'BASE TABLE'
    `);
    const views = await client.query<{ name: string }>(`
      SELECT table_name AS name
      FROM information_schema.views
      WHERE table_schema = 'v3'
      ORDER BY 1
    `);
    if (tables.rows[0]?.n !== "24") {
      throw new Error(`expected 24 v3 tables, found ${tables.rows[0]?.n}`);
    }
    const viewNames = views.rows.map((row) => row.name).join(",");
    if (viewNames !== "dex_check_latest,listing_current") {
      throw new Error(`unexpected v3 views: ${viewNames}`);
    }
    console.log("[v3] created 24 tables and 2 views in schema v3");
  } finally {
    await client.query("RESET search_path").catch(() => undefined);
    client.release();
  }
}
