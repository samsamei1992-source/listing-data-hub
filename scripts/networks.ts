import { loadEnv } from "../lib/collector/env";
import { runNetworks } from "../lib/collector/networks";
import { migrate } from "../lib/collector/store";
import { closePool } from "../lib/db";
import { refreshV3AfterWrite } from "../lib/v3/refresh";

loadEnv();

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is not set");
  }
  await migrate();
  const summary = await runNetworks();
  if (summary.okSources === 0) {
    process.exitCode = 1;
    return;
  }
  const refresh = await refreshV3AfterWrite(["networks", "decimals"]);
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
