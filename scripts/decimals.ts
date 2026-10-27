import { backfillDecimals } from "../lib/collector/decimals";
import { loadEnv } from "../lib/collector/env";
import { migrate } from "../lib/collector/store";
import { closePool } from "../lib/db";
import { refreshV3AfterWrite } from "../lib/v3/refresh";

loadEnv();

const minutes = Number(process.env.DECIMALS_MINUTES ?? "4");

async function main() {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is not set");
  await migrate();
  const summary = await backfillDecimals(Date.now() + minutes * 60_000);
  console.log(`[done] decimals filled ${summary.filled}, blank ${summary.blank}, pending ${summary.pending}`);
  const refresh = await refreshV3AfterWrite(["decimals"]);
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
