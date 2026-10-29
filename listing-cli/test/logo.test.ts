import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { makePng } from "../scripts/pnggen.js";
import { listFiles, logoArgs, makeFixture, run, writeManifest, type Fixture } from "./helpers.js";

const fixtures: Fixture[] = [];
const fresh = () => {
  const f = makeFixture();
  fixtures.push(f);
  return f;
};
after(() => fixtures.forEach((f) => rmSync(f.root, { recursive: true, force: true })));

const repoSnapshot = (fx: Fixture) => listFiles(fx.repo).join("\n");

describe("logo step: validation (each rule fails the whole batch, nothing written)", () => {
  const cases: Array<[string, { png?: string; svg?: string; symbol?: string }, RegExp]> = [
    ["PNG wrong dims", { png: "small.png" }, /wrong size 128x128/],
    ["PNG non-square", { png: "nonsquare.png" }, /not square \(256x128\)/],
    ["PNG oversize", { png: "oversize.png" }, /is not < 150\.0 KB/],
    ["not a PNG", { png: "notpng.png" }, /not a PNG/],
    ["missing PNG file", { png: "nope.png" }, /cannot read .*nope\.png: ENOENT/],
    ["SVG missing viewBox", { svg: "noviewbox.svg" }, /missing viewBox/],
    ["SVG with <script>", { svg: "script.svg" }, /<script> element/],
    ["SVG with on* handler", { svg: "onload.svg" }, /event handler attribute onclick/],
    ["SVG with foreignObject", { svg: "foreign.svg" }, /foreignObject/],
    ["SVG external xlink:href", { svg: "exthref.svg" }, /external reference .*https:\/\/evil/],
    ["SVG external url()", { svg: "exturl.svg" }, /external reference .*\/\/evil/],
    ["SVG file: href", { svg: "filehref.svg" }, /external reference .*file:/],
    ["SVG malformed", { svg: "malformed.svg" }, /not well-formed/],
    ["SVG wrong root", { svg: "notsvg.svg" }, /root element must be <svg>/],
  ];
  for (const [name, bad, re] of cases) {
    it(name, async () => {
      const fx = fresh();
      const before = repoSnapshot(fx);
      const m = writeManifest(fx, [{ symbol: "goodtoken", png: "good2.png", svg: "good2.svg" }, { symbol: "badtoken", ...bad }]);
      const r = await run(logoArgs(fx, m, true));
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.match(r.stdout, re);
      assert.match(r.stdout, /nothing written/);
      assert.match(r.stdout, /badtoken\s+logo\s+failed/);
      assert.match(r.stdout, /goodtoken\s+logo\s+would-create .*not written: batch has failures/);
      assert.deepEqual(listFiles(fx.out), [], "nothing written to out");
      assert.equal(repoSnapshot(fx), before, "repo untouched");
    });
  }

  it("reports ALL errors across the batch at once", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [
      { symbol: "bad1", png: "small.png", svg: "script.svg" },
      { symbol: "bad2", png: "notpng.png", svg: "noviewbox.svg" },
    ]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 1);
    for (const re of [/bad1: png: wrong size/, /bad1: svg: <script>/, /bad2: png: not a PNG/, /bad2: svg: missing viewBox/]) assert.match(r.stdout, re);
    assert.match(r.stdout, /failed=2/);
    assert.deepEqual(listFiles(fx.out), []);
  });

  it("bad symbol name fails the batch (manifest validation)", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "ok_one" }, { symbol: "bad-sym" }, { symbol: "bad.sym" }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /manifest validation failed; nothing written/);
    assert.match(r.stderr, /tokens\.1\.symbol: symbol must match/);
    assert.match(r.stderr, /tokens\.2\.symbol: symbol must match/);
    assert.deepEqual(listFiles(fx.out), []);
  });

  it("duplicate symbol in batch fails (case-insensitive)", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "dupe" }, { symbol: "other", png: "good2.png", svg: "good2.svg" }, { symbol: "DUPE" }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /tokens\.2\.symbol: duplicate symbol "dupe" \(also tokens\[0\]\)/);
    assert.deepEqual(listFiles(fx.out), []);
  });

  it("schema errors: missing logo, unknown key, bad extension", async () => {
    const fx = fresh();
    const f = path.join(fx.root, "bad.json");
    writeFileSync(f, JSON.stringify({ tokens: [{ symbol: "x", logos: {} }] }));
    let r = await run(logoArgs(fx, f));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /tokens\.0\.logo/);
    assert.match(r.stderr, /logos/);
    const t = path.join(fx.root, "batch.txt");
    writeFileSync(t, "tokens: []");
    r = await run(logoArgs(fx, t));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /unsupported extension/);
  });
});

describe("logo step: dry-run, apply, idempotency", () => {
  it("dry-run is default, prints src -> dest with size and dims, writes nothing", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "NewCoin" }]);
    const r = await run(logoArgs(fx, m));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /mode: dry-run/);
    assert.match(r.stdout, /logos\/good\.png -> .*out\/crypto\/newcoin\.png \(\d+ B, 256x256\)/);
    assert.match(r.stdout, /logos\/good\.svg -> .*out\/crypto\/newcoin\.svg \(\d+ B, viewBox="0 0 256 256"\)/);
    assert.match(r.stdout, /newcoin\s+logo\s+would-create/);
    assert.equal(existsSync(fx.out), false);
  });

  it("--apply creates files (json manifest), embedded data: images allowed; re-run is fully skipped", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "newcoin" }, { symbol: "newcoin2", png: "good2.png", svg: "embedded.svg" }], "json");
    const before = repoSnapshot(fx);
    let r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /newcoin\s+logo\s+created/);
    assert.match(r.stdout, /created=2/);
    assert.deepEqual(listFiles(fx.out), ["crypto/newcoin.png", "crypto/newcoin.svg", "crypto/newcoin2.png", "crypto/newcoin2.svg"]);
    assert.ok(readFileSync(path.join(fx.out, "crypto/newcoin2.svg")).equals(readFileSync(path.join(fx.logos, "embedded.svg"))));
    assert.equal(repoSnapshot(fx), before, "CDN repo checkout is never modified");

    r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0);
    assert.match(r.stdout, /newcoin\s+logo\s+skipped\s+identical files already in out/);
    assert.match(r.stdout, /created=0 would-create=0 skipped=2 failed=0/);
  });

  it("differing content already in out fails and is not overwritten", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "newcoin" }]);
    assert.equal((await run(logoArgs(fx, m, true))).code, 0);
    const m2 = writeManifest(fx, [{ symbol: "newcoin", png: "good2.png" }], "yaml", "batch2");
    const r = await run(logoArgs(fx, m2, true));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /png: .*newcoin\.png already exists in --out with different content/);
    assert.ok(readFileSync(path.join(fx.out, "crypto/newcoin.png")).equals(readFileSync(path.join(fx.logos, "good.png"))));
  });

  it("token already in repo (eth) is skipped and never overwritten, even with bad logos", async () => {
    const fx = fresh();
    const ethPng = readFileSync(path.join(fx.repo, "crypto/eth.png"));
    const m = writeManifest(fx, [{ symbol: "ETH", png: "small.png" }, { symbol: "newcoin" }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /eth\s+logo\s+skipped\s+already exists in CDN repo: crypto\/eth\.png, crypto\/eth\.svg/);
    assert.deepEqual(listFiles(fx.out), ["crypto/newcoin.png", "crypto/newcoin.svg"]);
    assert.ok(readFileSync(path.join(fx.repo, "crypto/eth.png")).equals(ethPng));
  });

  it("repo match is case-insensitive (PAXGold.png + paxg.svg style names)", async () => {
    const fx = fresh();
    writeFileSync(path.join(fx.repo, "crypto/MixedCase.svg"), "x");
    writeFileSync(path.join(fx.repo, "crypto/mixedcase.png"), "x");
    const m = writeManifest(fx, [{ symbol: "mixedcase" }]);
    const r = await run(logoArgs(fx, m));
    assert.match(r.stdout, /mixedcase\s+logo\s+skipped\s+already exists .*crypto\/MixedCase\.svg/);
  });

  it("half-present in repo (only png, or only svg) fails as conflict, batch not written", async () => {
    const fx = fresh();
    // sample repo really has tethergold.png without tethergold.svg
    unlinkSync(path.join(fx.repo, "crypto/btc.png")); // btc now only has .svg
    const m = writeManifest(fx, [{ symbol: "tethergold" }, { symbol: "btc" }, { symbol: "newcoin" }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /tethergold\s+logo\s+failed\s+conflict: CDN repo has crypto\/tethergold\.png but not crypto\/tethergold\.svg/);
    assert.match(r.stdout, /btc\s+logo\s+failed\s+conflict: CDN repo has crypto\/btc\.svg but not crypto\/btc\.png/);
    assert.deepEqual(listFiles(fx.out), []);
  });

  it("never produces crypto/black variants", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "newcoin" }]);
    await run(logoArgs(fx, m, true));
    assert.ok(listFiles(fx.out).every((f) => !f.includes("black")));
  });

  it("PNG-only token is valid: dry-run and apply write just the png", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "pngonly", svg: null }]);
    let r = await run(logoArgs(fx, m));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /logos\/good\.png -> .*out\/crypto\/pngonly\.png/);
    assert.doesNotMatch(r.stdout, /pngonly\.svg/);
    assert.equal(existsSync(fx.out), false);
    r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(listFiles(fx.out), ["crypto/pngonly.png"]);
  });

  it("PNG-only skips when that png is already in the repo, and ignores an extra svg", async () => {
    const fx = fresh();
    // eth.png and eth.svg are both in the fixture. A PNG-only manifest still skips: every provided file exists.
    const m = writeManifest(fx, [{ symbol: "ETH", png: "small.png", svg: null }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /eth\s+logo\s+skipped\s+already exists in CDN repo: crypto\/eth\.png/);
    assert.doesNotMatch(r.stdout, /eth\.svg/);
    assert.deepEqual(listFiles(fx.out), []);
  });

  it("PNG-only does not conflict when the repo has only the svg we are not adding", async () => {
    const fx = fresh();
    unlinkSync(path.join(fx.repo, "crypto/btc.png"));
    const m = writeManifest(fx, [{ symbol: "btc", svg: null }]);
    const r = await run(logoArgs(fx, m, true));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /btc\s+logo\s+created/);
    assert.deepEqual(listFiles(fx.out), ["crypto/btc.png"]);
  });

  it("tethergold.png alone skips a PNG-only token and still conflicts when an svg is also requested", async () => {
    const fx = fresh();
    const only = writeManifest(fx, [{ symbol: "tethergold", svg: null }]);
    const skipped = await run(logoArgs(fx, only));
    assert.equal(skipped.code, 0, skipped.stdout + skipped.stderr);
    assert.match(skipped.stdout, /tethergold\s+logo\s+skipped\s+already exists in CDN repo: crypto\/tethergold\.png/);
    const both = writeManifest(fx, [{ symbol: "tethergold" }], "yaml", "both");
    const conflict = await run(logoArgs(fx, both));
    assert.equal(conflict.code, 1);
    assert.match(conflict.stdout, /conflict: CDN repo has crypto\/tethergold\.png but not crypto\/tethergold\.svg/);
  });

  it("PNG exactly at the 150 KB limit fails (must be strictly less)", async () => {
    const fx = fresh();
    const base = makePng(256, 256);
    const pad = Buffer.alloc(150 * 1024 - base.length); // pad before IEND via a private ancillary chunk would be nicer; trailing bytes after IEND are ignored by readers
    writeFileSync(path.join(fx.logos, "limit.png"), Buffer.concat([base, pad]));
    const m = writeManifest(fx, [{ symbol: "limitcoin", png: "limit.png" }]);
    const r = await run(logoArgs(fx, m));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /150\.0 KB is not < 150\.0 KB/);
  });
});

describe("cli structure", () => {
  it("--cdn-repo is required for logo", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "newcoin" }]);
    const r = await run(["logo", "-m", m, "--out", fx.out]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /requires --cdn-repo/);
  });

  it("--cdn-repo without crypto/ is rejected", async () => {
    const fx = fresh();
    const m = writeManifest(fx, [{ symbol: "newcoin" }]);
    const r = await run(["logo", "-m", m, "--cdn-repo", fx.logos, "--out", fx.out]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /is not a directory/);
  });

  for (const step of ["token", "translation", "all"]) {
    it(`"${step}" is a stub that refuses to run (no invented API calls)`, async () => {
      const fx = fresh();
      const m = writeManifest(fx, [{ symbol: "newcoin" }]);
      const r = await run([step, "-m", m, "--cdn-repo", fx.repo, "--out", fx.out, "--apply"]);
      assert.equal(r.code, 2);
      assert.match(r.stderr, /not implemented yet \(API spec pending\)/);
      assert.equal(existsSync(fx.out), false);
    });
  }
});
