import { readFileSync } from "node:fs";
import path from "node:path";
import type { Pool, PoolClient } from "pg";

const DDL_PATH = path.join(process.cwd(), "docs/data-model-v3/schema-v3.sql");

const V3_RELATIONS = new Set([
  "exchange_tier", "market_type", "listing_status", "delist_origin", "date_origin", "contract_status",
  "value_origin", "logo_variant", "logo_status", "contract_kind", "review_status", "ann_category",
  "match_confidence", "run_status", "source_kind", "batch_status", "item_decision",
  "exchange", "market", "chain", "data_source", "chain_source_ref", "asset", "asset_contract",
  "asset_contract_source", "logo_file", "logo", "exchange_ticker", "exchange_asset_name", "listing",
  "listing_daily", "announcement", "announcement_asset", "telegram_post", "telegram_state", "dex_check", "alpha_batch", "alpha_batch_item",
  "run", "run_source", "source_cursor", "review_item", "app_setting", "nobitex_content", "rango_token",
  "listing_current", "dex_check_latest",
]);

/** Qualify tables and enum types so a transaction-mode pooler cannot land DDL in public. */
export function qualifyV3(sql: string): string {
  let out = "";
  let index = 0;
  while (index < sql.length) {
    if (sql.startsWith("--", index)) {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(index, stop);
      index = stop;
      continue;
    }
    if (sql[index] === "'") {
      let next = index + 1;
      while (next < sql.length) {
        if (sql[next] === "'" && sql[next + 1] === "'") {
          next += 2;
          continue;
        }
        if (sql[next] === "'") {
          next += 1;
          break;
        }
        next += 1;
      }
      out += sql.slice(index, next);
      index = next;
      continue;
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(index));
    if (match) {
      const word = match[0];
      const previous = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(out)?.[1]?.toUpperCase() ?? "";
      const nextWord = /^\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(sql.slice(index + word.length))?.[1] ?? "";
      // `market_type market_type` is a column whose type shares its name. Qualify only the type.
      const columnBeforeType = V3_RELATIONS.has(word) && V3_RELATIONS.has(nextWord);
      // A longer identifier such as per_chain must stay intact. A view alias (`AS exchange`) is not the table.
      if (V3_RELATIONS.has(word) && previous !== "AS" && !columnBeforeType && !out.endsWith("v3.")) out += `v3.${word}`;
      else out += word;
      index += word.length;
      continue;
    }
    out += sql[index];
    index += 1;
  }
  if (/CREATE\s+TABLE\s+(?!v3\.)/i.test(out) || /CREATE\s+TYPE\s+(?!v3\.)/i.test(out)) {
    throw new Error("schema v3 DDL still has an unqualified CREATE TABLE or CREATE TYPE");
  }
  return out;
}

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

    await client.query("BEGIN");
    await client.query("CREATE SCHEMA v3");
    await client.query(qualifyV3(readFileSync(DDL_PATH, "utf8")));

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
    if (tables.rows[0]?.n !== "28") {
      throw new Error(`expected 28 v3 tables, found ${tables.rows[0]?.n}`);
    }
    const viewNames = views.rows.map((row) => row.name).join(",");
    if (viewNames !== "dex_check_latest,listing_current") {
      throw new Error(`unexpected v3 views: ${viewNames}`);
    }
    await client.query("COMMIT");
    console.log("[v3] created 28 tables and 2 views in schema v3");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
