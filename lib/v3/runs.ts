import type { PoolClient } from "pg";

import type { SourceResult } from "../collector/types";
import { labelSource } from "../../scripts/migrate-v3/rules";

export type V3Job = "listings" | "networks" | "announcements" | "logos" | "dex_checks";

export async function recordRun(client: PoolClient, job: V3Job, results: SourceResult[], startedAt: Date): Promise<string> {
  const ok = results.filter((item) => item.status === "ok").length;
  const failed = results.filter((item) => item.status === "fail").length;
  const status = failed > 0 && ok > 0 ? "partial" : failed > 0 ? "failed" : "ok";
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO v3.run (job, status, started_at, finished_at)
     VALUES ($1, $2::v3.run_status, $3, NOW())
     RETURNING id::text`,
    [job, status, startedAt],
  );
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
