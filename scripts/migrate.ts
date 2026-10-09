import { closePool } from "../lib/db";
import { loadEnv } from "../lib/collector/env";
import { migrate } from "../lib/collector/store";

loadEnv();

async function main() {
  await migrate();
  console.log("[db] schema applied");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
