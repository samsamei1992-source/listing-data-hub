import assert from "node:assert/strict";
import test from "node:test";

import { storedAnnouncementCategory, presentedAnnouncementCategory } from "./announcements/category";
import { clearReadSchemaCache, readSchemaFromEnv } from "./read-schema";
import { directHost } from "./v3/refresh";

test("READ_SCHEMA accepts only v3 and public", () => {
  assert.equal(readSchemaFromEnv("v3"), "v3");
  assert.equal(readSchemaFromEnv(" public "), "public");
  assert.equal(readSchemaFromEnv(""), null);
  assert.equal(readSchemaFromEnv("V3"), "v3");
  assert.equal(readSchemaFromEnv("postgres"), null);
  clearReadSchemaCache();
});

test("announcement category market_change is market_condition in v3", () => {
  assert.equal(storedAnnouncementCategory("market_change"), "market_condition");
  assert.equal(storedAnnouncementCategory("delisting"), "delisting");
  assert.equal(presentedAnnouncementCategory("market_condition"), "market_change");
  assert.equal(presentedAnnouncementCategory("listing"), "listing");
});

test("v3 refresh refuses a pooler host and keeps the host only", () => {
  assert.equal(directHost("postgresql://tracker:tracker@127.0.0.1:5432/token_tracker"), "127.0.0.1:5432");
  assert.throws(
    () => directHost("postgresql://user:secret@ep-cool-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require"),
    /Refusing host ep-cool-pooler\.us-east-1\.aws\.neon\.tech/,
  );
});
