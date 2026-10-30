import assert from "node:assert/strict";
import test from "node:test";

import { insertDexCheckSql } from "./store";

function selectListPlaceholders(sql: string): string[] {
  const match = sql.match(/\bSELECT\b([\s\S]*?)\bFROM\b/i);
  assert.ok(match, "expected INSERT…SELECT with a FROM clause");
  const selectList = match[1]!;
  return [...selectList.matchAll(/\$(\d+)/g)].map((hit) => hit[0]);
}

test("dex_check insert select list casts every placeholder", () => {
  const placeholders = selectListPlaceholders(insertDexCheckSql);
  assert.ok(placeholders.length > 0);
  for (const token of placeholders) {
    assert.match(
      insertDexCheckSql,
      new RegExp(`${token.replace("$", "\\$")}::[a-z]+`),
      `${token} must carry an explicit ::type cast in the select list`,
    );
  }
});

test("dex_check insert keeps run_id and data_source code typed in WHERE", () => {
  assert.match(insertDexCheckSql, /\$2::bigint/);
  assert.match(insertDexCheckSql, /WHERE s\.code = \$15::text/);
});
