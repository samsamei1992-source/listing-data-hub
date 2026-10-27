import { Pool } from "pg";
import { connectionConfig } from "../../lib/db";
import { loadEnv } from "../../lib/collector/env";
import { backfillV3 } from "./backfill";
import { createV3 } from "./create";
import { verifyV3 } from "./verify";

loadEnv();

function migrationDatabaseUrl(): string {
  const connectionString = process.env.V3_MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("Set V3_MIGRATION_DATABASE_URL or DATABASE_URL");
  return connectionString;
}

function databaseHost(connectionString: string): string {
  const url = new URL(connectionString);
  if (url.hostname.toLowerCase().includes("-pooler")) {
    throw new Error(
      `Refusing host ${url.host}. The v3 migration keeps temporary tables for one transaction, and a -pooler endpoint drops them. Use the direct database host.`,
    );
  }
  return url.host;
}

async function main(): Promise<void> {
  const connectionString = migrationDatabaseUrl();
  const host = databaseHost(connectionString);
  console.log(`[v3] connecting to ${host}`);
  const reset = process.argv.includes("--reset");
  const verifyOnly = process.argv.includes("--verify-only");
  const pool = new Pool({ ...connectionConfig(connectionString), max: 2 });
  try {
    let tickerNameFallbacks: number | undefined;
    if (!verifyOnly) {
      await createV3(pool, reset);
      tickerNameFallbacks = await backfillV3(pool);
    }
    const report = await verifyV3(pool);
    console.log(JSON.stringify({ ...report, tickerNameFallbacks: tickerNameFallbacks ?? report.tickerNameFallbacks }, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
