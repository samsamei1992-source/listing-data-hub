import { Pool } from "pg";
import { connectionConfig } from "../../lib/db";
import { loadEnv } from "../../lib/collector/env";
import { backfillV3 } from "./backfill";
import { createV3 } from "./create";
import { verifyV3 } from "./verify";

loadEnv();

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString?.trim()) throw new Error("DATABASE_URL is not set");
  const reset = process.argv.includes("--reset");
  const verifyOnly = process.argv.includes("--verify-only");
  const pool = new Pool({ ...connectionConfig(connectionString), max: 2 });
  try {
    if (!verifyOnly) {
      await createV3(pool, reset);
      await backfillV3(pool);
    }
    const report = await verifyV3(pool);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
