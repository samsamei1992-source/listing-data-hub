import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { run, writeDemoBatch, writeInvalidBatch, mkBatchDir, exampleBatch, cdnSample } from "./helpers.js";
import { COOKIE, startMock, type Mock } from "./mock-admin.js";

describe("listing.ts", () => {
  it("bad input fails the whole batch with no admin requests", async () => {
    const dir = mkBatchDir("listing-bad-");
    writeInvalidBatch(dir);
    const mock = await startMock();
    try {
      const result = await run([dir], {
        ADMIN_BASE_URL: mock.base,
        ADMIN_COOKIE: COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      });
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /batch validation failed/);
      assert.match(result.stderr, /symbol must match|128x128/);
      assert.equal(mock.requests.length, 0);
    } finally {
      await mock.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("against combined mock", () => {
    let mock: Mock;
    let dir: string;
    let outRoot: string;
    beforeEach(async () => {
      mock = await startMock();
      dir = mkBatchDir("listing-mock-");
      outRoot = mkdtempSync(path.join(tmpdir(), "listing-out-"));
      writeDemoBatch(dir);
    });
    afterEach(async () => {
      await mock.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(outRoot, { recursive: true, force: true });
    });

    const env = () => ({
      ADMIN_BASE_URL: mock.base,
      ADMIN_COOKIE: COOKIE,
      ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      CDN_REPO: cdnSample,
    });

    it("dry-run prints would-create and sends no POSTs", async () => {
      const result = await run([dir], env());
      assert.equal(result.code, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /dry-run/);
      assert.match(result.stdout, /would-create/);
      assert.match(result.stdout, /network=Ethereum/);
      assert.match(result.stdout, /out\/crypto\/democoin\.png/);
      assert.doesNotMatch(result.stdout, /out\/crypto\/DemoCoin\.png/);
      assert.equal(mock.posts().length, 0);
    });

    it("writes logo files under lowercase symbol stem when CSV symbol is mixed case", async () => {
      const cwd = process.cwd();
      process.chdir(outRoot);
      try {
        const result = await run([dir, "--apply"], env());
        assert.equal(result.code, 0, result.stderr + result.stdout);
        assert.ok(existsSync(path.join(outRoot, "out", "crypto", "democoin.png")));
      } finally {
        process.chdir(cwd);
      }
    });

    it("first --apply creates logo and market; second run skips", async () => {
      const cwd = process.cwd();
      process.chdir(outRoot);
      try {
        const first = await run([dir, "--apply"], env());
        assert.equal(first.code, 0, first.stderr + first.stdout);
        assert.ok(existsSync(path.join(outRoot, "out", "crypto", "democoin.png")));
        assert.ok(!existsSync(path.join(outRoot, "out", "crypto", "DemoCoin.png")));
        assert.ok(mock.posts().length >= 1);
        const postsAfterFirst = mock.posts().length;
        const again = await run([dir, "--apply"], env());
        assert.equal(again.code, 0, again.stderr + again.stdout);
        assert.match(again.stdout, /skipped/);
        assert.equal(mock.posts().length, postsAfterFirst);
      } finally {
        process.chdir(cwd);
      }
    });

    it("dry-run on desk-shaped example batch folder", async () => {
      const result = await run([exampleBatch], env());
      assert.match(result.stdout, /would-create/);
      assert.match(result.stdout, /EXAMPLE.*currency.*would-create/);
      assert.equal(mock.posts().length, 0);
    });
  });
});
