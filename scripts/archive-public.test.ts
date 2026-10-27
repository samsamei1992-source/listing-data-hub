import assert from "node:assert/strict";
import test from "node:test";

import { databaseHost, planArchive, PUBLIC_TABLES, type Placement, type PublicTable } from "./archive-public-plan";

function placed(schema: Placement): Partial<Record<PublicTable, Placement>> {
  return Object.fromEntries(PUBLIC_TABLES.map((table) => [table, schema]));
}

test("the old public schema is these 18 tables", () => {
  assert.deepEqual(PUBLIC_TABLES, [
    "runs",
    "source_results",
    "instruments",
    "presence",
    "snapshots",
    "meta",
    "token_contracts",
    "contract_decimals",
    "announcements",
    "announcement_tokens",
    "announcement_cursors",
    "selections",
    "selection_tokens",
    "logo_assets",
    "nobitex_content",
    "fa_catalog",
    "rango_tokens",
    "alpha_checks",
  ]);
});

test("archive moves every public table and refuses an extra table or a view", () => {
  const ready = planArchive({
    mode: "archive",
    placement: placed("public"),
    extraPublicTables: [],
    publicViews: [],
    extraArchiveTables: [],
  });
  assert.equal(ready.errors.length, 0);
  assert.equal(ready.moves.length, 18);
  assert.equal(ready.moves[0]?.from, "public");
  assert.equal(ready.moves[0]?.to, "archive_public");

  const blocked = planArchive({
    mode: "archive",
    placement: placed("public"),
    extraPublicTables: ["cache_rango_token"],
    publicViews: ["listing_current"],
    extraArchiveTables: [],
  });
  assert.equal(blocked.moves.length, 18);
  assert.match(blocked.errors.join("\n"), /cache_rango_token/);
  assert.match(blocked.errors.join("\n"), /listing_current/);
});

test("archive is idempotent when the tables are already archived, and restore moves them back", () => {
  const again = planArchive({
    mode: "archive",
    placement: placed("archive_public"),
    extraPublicTables: [],
    publicViews: [],
    extraArchiveTables: [],
  });
  assert.equal(again.moves.length, 0);
  assert.equal(again.already.length, 18);
  assert.equal(again.errors.length, 0);

  const restore = planArchive({
    mode: "restore",
    placement: placed("archive_public"),
    extraPublicTables: [],
    publicViews: [],
    extraArchiveTables: [],
  });
  assert.equal(restore.errors.length, 0);
  assert.equal(restore.moves.length, 18);
  assert.equal(restore.moves[0]?.from, "archive_public");
  assert.equal(restore.moves[0]?.to, "public");
});

test("a missing table blocks the move", () => {
  const placement = placed("public");
  delete placement.meta;
  const plan = planArchive({
    mode: "archive",
    placement,
    extraPublicTables: [],
    publicViews: [],
    extraArchiveTables: [],
  });
  assert.match(plan.errors.join("\n"), /meta is in neither/);
});

test("databaseHost keeps the host and drops the secret", () => {
  assert.equal(
    databaseHost("postgresql://user:secret@ep-cool.us-east-1.aws.neon.tech/neondb?sslmode=require"),
    "ep-cool.us-east-1.aws.neon.tech",
  );
  assert.equal(databaseHost("postgresql://tracker:tracker@127.0.0.1:5432/token_tracker"), "127.0.0.1:5432");
});
