import assert from "node:assert/strict";
import test from "node:test";

import { latestListingsRunSql } from "./desk";

test("the board banner follows the newest finished listings run, not the highest id", () => {
  const sql = latestListingsRunSql.replace(/\s+/g, " ");
  assert.match(sql, /WHERE job = 'listings'/);
  assert.match(sql, /ORDER BY finished_at DESC NULLS LAST, id DESC/);
  assert.equal(sql.includes("ORDER BY id DESC"), false);
});
