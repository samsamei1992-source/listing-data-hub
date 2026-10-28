import type { PoolClient } from "pg";

import { getPool } from "../db";
import type { SourceResult } from "../collector/types";
import { labelSource } from "../../scripts/migrate-v3/rules";

export type V3Job = "listings" | "networks" | "announcements" | "logos" | "dex_checks";

/**
 * Both clocks are the database. A client `Date` compared with `NOW()` fails
 * `finished_at >= started_at` when the app clock is ahead, the insert rolls
 * back, and the identity value is gone.
 */
export const insertFinishedRunSql = `
  INSERT INTO v3.run (job, status, started_at, finished_at, error)
  VALUES ($1, $2::v3.run_status, LEAST($3::timestamptz, NOW()), NOW(), NULLIF($4, ''))
  RETURNING id::text
`;

export function runOutcome(results: SourceResult[], errorMessage?: string | null): "ok" | "partial" | "failed" {
  const ok = results.filter((item) => item.status === "ok").length;
  const failed = results.filter((item) => item.status === "fail").length + (errorMessage ? 1 : 0);
  if (failed > 0 && ok > 0) return "partial";
  if (failed > 0) return "failed";
  return "ok";
}

/** Commit a running row before the work, so a later timeout still leaves a run. */
export async function openRun(job: V3Job): Promise<string> {
  const inserted = await getPool().query<{ id: string }>(
    `INSERT INTO v3.run (job, status, started_at) VALUES ($1, 'running', NOW()) RETURNING id::text`,
    [job],
  );
  const runId = inserted.rows[0]?.id;
  if (!runId) throw new Error("v3 run insert did not return an id");
  return runId;
}

/**
 * A networks run still marked running is already dead: Hobby kills the
 * function at 60s. The next start closes it so the failure stays visible.
 */
export async function closeStaleRuns(job: V3Job): Promise<number> {
  const result = await getPool().query(
    `UPDATE v3.run
     SET status = 'failed',
         finished_at = NOW(),
         error = 'stopped before the outcome was saved'
     WHERE job = $1
       AND status = 'running'
       AND finished_at IS NULL
       AND started_at < NOW() - interval '90 seconds'`,
    [job],
  );
  return result.rowCount ?? 0;
}

/** Commit the outcome on its own. A source-line failure still leaves the run row. */
export async function finishRun(runId: string, results: SourceResult[], errorMessage?: string | null): Promise<void> {
  const message = (errorMessage ?? "").slice(0, 500);
  try {
    await writeFinish(runId, results, message);
  } catch (error) {
    const fallback = message || (error instanceof Error ? error.message : "could not finish the run");
    await getPool().query(
      `UPDATE v3.run
       SET status = 'failed', finished_at = NOW(), error = $2
       WHERE id = $1 AND finished_at IS NULL`,
      [runId, fallback.slice(0, 500)],
    );
  }
}

async function writeFinish(runId: string, results: SourceResult[], message: string): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE v3.run
       SET finished_at = NOW(),
           status = $2::v3.run_status,
           error = NULLIF($3, '')
       WHERE id = $1`,
      [runId, runOutcome(results, message), message],
    );
    await attachRunSources(client, runId, results);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function recordRun(
  client: PoolClient,
  job: V3Job,
  results: SourceResult[],
  startedAt: Date,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(insertFinishedRunSql, [
    job,
    runOutcome(results),
    startedAt,
    "",
  ]);
  const runId = inserted.rows[0]?.id;
  if (!runId) throw new Error("v3 run insert did not return an id");
  await attachRunSources(client, runId, results);
  return runId;
}

export async function attachRunSources(client: PoolClient, runId: string, results: SourceResult[]): Promise<void> {
  const folds = new Map<string, { code: string; labels: SourceResult[] }>();
  for (const result of results) {
    const code = labelSource(result.source);
    if (!code || result.source === "Contract decimals" || result.source === "seed csv") continue;
    const fold = folds.get(code) ?? { code, labels: [] };
    fold.labels.push(result);
    folds.set(code, fold);
  }
  const codes = [...folds.values()];
  if (codes.length) {
    await client.query(
      `INSERT INTO v3.run_source (run_id, data_source_id, status, row_count, detail)
       SELECT $1, s.id, row.status::v3.run_status, row.row_count, row.detail
       FROM unnest($2::text[], $3::text[], $4::int[], $5::text[]) AS row(code, status, row_count, detail)
       JOIN v3.data_source s ON s.code = row.code
       ON CONFLICT (run_id, data_source_id) DO UPDATE SET
         status = EXCLUDED.status,
         row_count = EXCLUDED.row_count,
         detail = EXCLUDED.detail`,
      [
        runId,
        codes.map((fold) => fold.code),
        codes.map((fold) => (fold.labels.some((label) => label.status === "fail") ? "failed" : "ok")),
        codes.map((fold) => {
          const counts = fold.labels.map((label) => label.rowCount);
          return counts.every((count) => count !== null) ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0) : null;
        }),
        codes.map((fold) =>
          fold.labels
            .map((label) => `${label.source} status=${label.status === "fail" ? "failed" : "ok"} row_count=${label.rowCount ?? "null"} detail=${label.detail ?? ""}`)
            .join("\n"),
        ),
      ],
    );
  }
}
