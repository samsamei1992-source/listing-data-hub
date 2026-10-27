import { runAnnouncements } from "../lib/announcements/run";
import { loadEnv } from "../lib/collector/env";
import { migrate } from "../lib/collector/store";
import { closePool, getPool } from "../lib/db";

loadEnv();

function passes(): number {
  const parsed = Number(process.env.ANNOUNCEMENTS_PASSES ?? "1");
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 1;
}

function caughtUp(status: string, detail: string | null): boolean {
  if (status === "fail") return true;
  if (!detail || detail.includes("paused") || detail.includes("next page")) return false;
  return detail.includes("caught up");
}

async function main() {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is not set");
  }
  await migrate();
  const limit = passes();
  for (let pass = 1; pass <= limit; pass += 1) {
    console.log(`[pass ${pass}/${limit}]`);
    const summary = await runAnnouncements();
    if (summary.okSources === 0) process.exitCode = 1;
    if (summary.results.every((result) => caughtUp(result.status, result.detail))) break;
  }
  const counts = await getPool().query(
    `SELECT e.name AS exchange, a.category, COUNT(*)::int AS n
     FROM v3.announcement a
     JOIN v3.exchange e ON e.id = a.exchange_id
     GROUP BY 1, 2
     ORDER BY 1, 2`,
  );
  console.log(`[counts] ${JSON.stringify(counts.rows)}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
