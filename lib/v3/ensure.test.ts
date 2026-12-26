import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { repairReferenceSequences } from "./ensure";

test("healthy reference counters are left alone", async () => {
  const calls: string[] = [];
  const client = { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } } as unknown as PoolClient;
  await repairReferenceSequences(client);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls.join("\n"), /setval|LOCK TABLE|DELETE FROM/);
});

test("exhausted source counters recover under a table lock without changing stored IDs", async () => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = { query: async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    return { rows: calls.length === 1 ? [{ table_name: "data_source", sequence_name: "v3.data_source_id_seq", max_value: "32767" }] : [] };
  } } as unknown as PoolClient;
  await repairReferenceSequences(client);
  assert.match(calls[1]!.sql, /LOCK TABLE v3\.data_source IN SHARE ROW EXCLUSIVE MODE/);
  assert.match(calls[2]!.sql, /MAX\(id\)/);
  assert.match(calls[2]!.sql, /HAVING COALESCE\(MAX\(id\), 0\) < \$2::bigint/, "a genuinely full ID range must not be rewound");
  assert.deepEqual(calls[2]!.params, ["v3.data_source_id_seq", "32767"]);
  assert.doesNotMatch(calls.map(c => c.sql).join("\n"), /DELETE FROM|UPDATE v3\.data_source/);
});
