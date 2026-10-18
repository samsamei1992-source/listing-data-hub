import assert from "node:assert/strict";
import test from "node:test";

import { connectionConfig } from "./db";

test("a local URL without sslmode stays unencrypted", () => {
  const config = connectionConfig("postgresql://tracker:tracker@127.0.0.1:5432/token_tracker");
  assert.equal(config.ssl, undefined);
  assert.match(String(config.connectionString), /127\.0\.0\.1:5432\/token_tracker$/);
});

test("Neon pooled sslmode=require encrypts without verifying the CA", () => {
  const config = connectionConfig(
    "postgresql://user:secret@ep-cool-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
  );
  assert.deepEqual(config.ssl, { rejectUnauthorized: false });
  const url = new URL(String(config.connectionString));
  assert.equal(url.searchParams.get("sslmode"), null);
  assert.equal(url.searchParams.get("channel_binding"), null);
  assert.equal(url.hostname, "ep-cool-pooler.us-east-1.aws.neon.tech");
  assert.equal(url.pathname, "/neondb");
});

test("verify-full keeps certificate verification", () => {
  const config = connectionConfig("postgresql://user:secret@ep.neon.tech/neondb?sslmode=verify-full");
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
});
