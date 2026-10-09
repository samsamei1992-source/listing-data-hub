import { closePool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { runSeed } from "../lib/collector/run";
import { migrate } from "../lib/collector/store";

loadEnv();

const file = process.argv[2] ?? "data/tokens.csv";

async function main() {
  await migrate();
  const summary = await runSeed(file);
  console.log(`[done] ok=${summary.okSources} fail=${summary.failedSources} stored=${summary.stored}`);
  if (summary.stored === 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
