import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makePng, makeSvg } from "../scripts/pnggen.js";
import { readPng } from "../src/png.js";
import { mask, redact } from "../src/redact.js";
import { checkSvg } from "../src/svg.js";

describe("png reader", () => {
  it("reads dimensions", () => assert.deepEqual(readPng(makePng(256, 128)), { width: 256, height: 128 }));
  it("rejects non-PNG", () => assert.throws(() => readPng(Buffer.from("hello")), /not a PNG/));
  it("rejects truncated PNG", () => assert.throws(() => readPng(makePng(4, 4).subarray(0, 40)), /truncated/));
});

describe("svg checks", () => {
  const errs = (s: string) => checkSvg(s).errors.join(" | ");
  it("accepts a clean svg", () => assert.deepEqual(checkSvg(makeSvg()).errors, []));
  it("accepts embedded data:image and #fragment refs", () =>
    assert.equal(errs(makeSvg("#000", '<image href="data:image/png;base64,AAAA"/><use href="#a"/><rect fill="url(#g)"/>')), ""));
  it("rejects data:image/svg+xml", () => assert.match(errs(makeSvg("#000", '<image href="data:image/svg+xml;base64,AAAA"/>')), /external reference/));
  it("rejects missing viewBox", () => assert.match(errs('<svg xmlns="http://www.w3.org/2000/svg"/>'), /viewBox/));
  it("rejects script", () => assert.match(errs(makeSvg("#000", "<script>1</script>")), /<script>/));
  it("rejects on* handlers", () => assert.match(errs(makeSvg("#000", '<g onLoad="x()"/>')), /event handler/));
  it("rejects foreignObject", () => assert.match(errs(makeSvg("#000", "<foreignObject/>")), /foreignObject/));
  it("rejects http href", () => assert.match(errs(makeSvg("#000", '<image href="http://x/y.png"/>')), /external reference/));
  it("rejects protocol-relative url() in <style>", () =>
    assert.match(errs(makeSvg("#000", "<style><![CDATA[ .a{fill:url(//x/y)} ]]></style>")), /external reference/));
  it("rejects @import", () => assert.match(errs(makeSvg("#000", "<style>@import 'x.css';</style>")), /@import/));
  it("rejects file: href", () => assert.match(errs(makeSvg("#000", '<use href="file:///x"/>')), /external reference/));
  it("rejects javascript: href", () => assert.match(errs(makeSvg("#000", '<a href="javascript:alert(1)"/>')), /external reference/));
  it("rejects DOCTYPE/ENTITY", () => assert.match(errs('<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 1 1"/>'), /DOCTYPE/));
  it("rejects malformed XML", () => assert.match(errs("<svg viewBox='0 0 1 1'><g></svg>"), /well-formed/));
  it("rejects non-svg root", () => assert.match(errs("<html/>"), /root element/));
});

describe("redact", () => {
  it("masks secrets in text", () => {
    const s = "sk_live_abcdef123456";
    const out = redact(`Authorization: Bearer ${s}`, [s, undefined]);
    assert.ok(!out.includes(s));
    assert.ok(out.includes(mask(s)));
  });
});
