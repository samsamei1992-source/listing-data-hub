import { closePool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { runSeed } from "../lib/collector/run";
import { ensureSchema, instrumentCount } from "../lib/collector/store";

loadEnv();

const seedFile = "data/tokens.csv";

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.log("[db] DATABASE_URL is not set; skipping schema and seed");
    return;
  }

  await ensureSchema();
  console.log("[db] schema applied");

  const existing = await instrumentCount();
  if (existing > 0) {
    console.log(`[db] ${existing} instruments already stored; skipping seed`);
    return;
  }

  console.log(`[db] database is empty; seeding ${seedFile}`);
  const summary = await runSeed(seedFile);
  console.log(`[db] seeded ${summary.stored} instruments`);
  if (summary.stored === 0) {
    throw new Error(`seed loaded no instruments from ${seedFile}`);
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
