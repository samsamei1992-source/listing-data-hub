import assert from "node:assert/strict";
import test from "node:test";

import { getPool, closePool } from "../db";
import { ensureV3 } from "./ensure";
import { closeStaleRuns, finishRun, insertFinishedRunSql, openRun, runOutcome } from "./runs";

function localDatabase(): boolean {
  const raw = process.env.DATABASE_URL;
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname;
    return host === "127.0.0.1" || host === "localhost";
  } catch {
    return false;
  }
}

test("a finished run is stamped entirely from the database clock", () => {
  assert.match(insertFinishedRunSql, /LEAST\(\$3::timestamptz, NOW\(\)\)/);
  assert.match(insertFinishedRunSql, /NOW\(\), NULLIF\(\$4, ''\)/);
  assert.equal(runOutcome([{ source: "Gate currencies", status: "ok", rowCount: 1, detail: null }]), "ok");
  assert.equal(
    runOutcome([
      { source: "Gate currencies", status: "ok", rowCount: 1, detail: null },
      { source: "Bitget coins", status: "fail", rowCount: null, detail: "down" },
    ]),
    "partial",
  );
  assert.equal(runOutcome([], "rolled back"), "failed");
});

test("a networks run is committed before the work and keeps its outcome", { skip: !localDatabase() }, async () => {
  await ensureV3();
  const pool = getPool();
  const created: string[] = [];
  try {
    const burned = await pool.query<{ seq: string }>(`SELECT last_value::text AS seq FROM v3.run_id_seq`);
    const client = await pool.connect();
    let failed = false;
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO v3.run (job, status, started_at, finished_at)
         VALUES ('networks', 'ok', NOW() + interval '1 second', NOW())`,
      );
      await client.query("COMMIT");
    } catch (error) {
      failed = true;
      await client.query("ROLLBACK");
      assert.match(error instanceof Error ? error.message : "", /run_check/);
    } finally {
      client.release();
    }
    assert.equal(failed, true);
    const afterBurn = await pool.query<{ seq: string; present: string }>(
      `SELECT last_value::text AS seq,
              (SELECT COUNT(*)::text FROM v3.run WHERE id = last_value) AS present
       FROM v3.run_id_seq`,
    );
    assert.equal(Number(afterBurn.rows[0]?.seq), Number(burned.rows[0]?.seq) + 1);
    assert.equal(afterBurn.rows[0]?.present, "0");

    const stale = await pool.query<{ id: string }>(
      `INSERT INTO v3.run (job, status, started_at)
       VALUES ('networks', 'running', NOW() - interval '5 minutes')
       RETURNING id::text`,
    );
    const staleId = stale.rows[0]!.id;
    created.push(staleId);
    assert.ok((await closeStaleRuns("networks")) >= 1);
    const closed = await pool.query<{ status: string; error: string | null }>(
      `SELECT status::text, error FROM v3.run WHERE id = $1`,
      [staleId],
    );
    assert.equal(closed.rows[0]?.status, "failed");
    assert.match(closed.rows[0]?.error ?? "", /stopped before the outcome was saved/);

    const runId = await openRun("networks");
    created.push(runId);
    const running = await pool.query<{ status: string; finished_at: Date | null }>(
      `SELECT status::text, finished_at FROM v3.run WHERE id = $1`,
      [runId],
    );
    assert.equal(running.rows[0]?.status, "running");
    assert.equal(running.rows[0]?.finished_at, null);

    await finishRun(runId, [
      { source: "Binance Alpha contracts", status: "ok", rowCount: 4, detail: null },
      { source: "Gate currencies", status: "fail", rowCount: null, detail: "timeout" },
      { source: "Contract decimals", status: "ok", rowCount: 1, detail: "filled 1" },
    ]);
    const partial = await pool.query<{ status: string; error: string | null; detail: string | null }>(
      `SELECT r.status::text, r.error, s.detail
       FROM v3.run r
       JOIN v3.run_source s ON s.run_id = r.id
       JOIN v3.data_source d ON d.id = s.data_source_id AND d.code = 'binance-alpha'
       WHERE r.id = $1`,
      [runId],
    );
    assert.equal(partial.rows[0]?.status, "partial");
    assert.equal(partial.rows[0]?.error, null);
    assert.match(partial.rows[0]?.detail ?? "", /Binance Alpha contracts status=ok/);

    const failedId = await openRun("networks");
    created.push(failedId);
    await finishRun(failedId, [{ source: "Network job", status: "fail", rowCount: null, detail: "clock check would have dropped this" }], "clock check would have dropped this");
    const kept = await pool.query<{ status: string; error: string | null; detail: string | null }>(
      `SELECT r.status::text, r.error, s.detail
       FROM v3.run r
       JOIN v3.run_source s ON s.run_id = r.id
       JOIN v3.data_source d ON d.id = s.data_source_id
       WHERE r.id = $1 AND d.code = 'network-job'`,
      [failedId],
    );
    assert.equal(kept.rows[0]?.status, "failed");
    assert.equal(kept.rows[0]?.error, "clock check would have dropped this");
    assert.match(kept.rows[0]?.detail ?? "", /clock check would have dropped this/);
  } finally {
    if (created.length) {
      await pool.query(`DELETE FROM v3.run WHERE id = ANY($1::bigint[])`, [created]);
    }
    await closePool();
  }
});
