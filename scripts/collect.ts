import { closePool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { runCollect } from "../lib/collector/run";
import { migrate } from "../lib/collector/store";
import { refreshV3AfterWrite } from "../lib/v3/refresh";

loadEnv();

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is not set");
  }
  await migrate();
  const summary = await runCollect();
  if (summary.okSources === 0) {
    console.error("[done] every source failed; the run was logged and did not wipe earlier snapshots");
    process.exitCode = 1;
    return;
  }
  const refresh = await refreshV3AfterWrite(["listings"]);
  if (!refresh.ok) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
