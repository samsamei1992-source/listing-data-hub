import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createExportLogo } from "./export";
import { checkSvg } from "../../listing-cli/svg";
import { readPng } from "../../listing-cli/png";

async function pixels(input: Buffer) {
  return sharp(input).toColourspace("srgb").ensureAlpha().raw().toBuffer();
}

function pixel(data: Buffer, x: number, y: number) {
  return [...data.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)];
}

test("export logos have opaque circular backgrounds, clear corners and 256px PNG/SVG dimensions", async () => {
  const input = await sharp({ create: { width: 200, height: 200, channels: 4, background: "#0044ff" } }).png().toBuffer();
  const output = await createExportLogo(input);
  assert.deepEqual(readPng(output.png), { width: 256, height: 256 });
  assert.ok(output.png.length < 32 * 1024);
  assert.deepEqual(checkSvg(output.svg.toString()).errors, []);
  const svgMeta = await sharp(output.svg).metadata();
  assert.equal(svgMeta.width, 256);
  assert.equal(svgMeta.height, 256);
  const data = await pixels(output.png);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const radius = Math.hypot(x + 0.5 - 128, y + 0.5 - 128), alpha = pixel(data, x, y)[3];
    if (radius <= 125) assert.equal(alpha, 255);
    if (radius >= 129) assert.equal(alpha, 0);
  }
  assert.ok(pixel(data, 128, 128)[2]! > 240, "brand color remains blue");
  const rendered = await pixels(output.svg);
  assert.ok(pixel(rendered, 128, 128)[2]! > 240, "embedded SVG displays the same badge");
});

test("transparent white artwork gets a contrasting opaque background", async () => {
  const source = Buffer.from('<svg width="256" height="256"><rect x="88" y="88" width="80" height="80" fill="white"/></svg>');
  const input = await sharp(source).png().toBuffer();
  const output = await createExportLogo(input);
  const data = await pixels(output.png);
  assert.ok(pixel(data, 128, 128)[0]! > 240);
  assert.ok(pixel(data, 128, 30)[0]! < 60);
  assert.equal(pixel(data, 128, 30)[3], 255);
});

test("original vectors are retained, scaled to 256px and rotated clockwise when requested", async () => {
  const source = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50"><rect width="50" height="50" fill="white"/><rect x="10" y="10" width="10" height="10" fill="red"/></svg>');
  const input = await sharp(source).png().toBuffer();
  const output = await createExportLogo(input, source, { rotation: 90 });
  assert.doesNotMatch(output.svg.toString(), /data:image/);
  assert.match(output.svg.toString(), /rotate\(90 128 128\)/);
  assert.deepEqual(checkSvg(output.svg.toString()).errors, []);
  const data = await pixels(output.png);
  assert.ok(pixel(data, 179, 76)[0]! > 230 && pixel(data, 179, 76)[2]! < 20);
  assert.ok(pixel(data, 76, 76)[2]! > 230);
});

test("inset artwork preserves a square frame within the badge", async () => {
  const source = Buffer.from('<svg width="256" height="256"><rect width="256" height="256" fill="black"/><rect x="8" y="8" width="240" height="240" stroke="#ff00ff" stroke-width="8" fill="none"/></svg>');
  const output = await createExportLogo(await sharp(source).png().toBuffer(), null, { artworkSize: 176, background: "#000000" });
  const data = await pixels(output.png);
  assert.ok(pixel(data, 46, 46)[0]! > 150 && pixel(data, 46, 46)[2]! > 150, "frame corner was not cropped away");
  assert.equal(pixel(data, 128, 20)[3], 255);
});

test("gradient PNGs are compact and normalization is deterministic", async () => {
  const source = Buffer.from('<svg width="256" height="256"><defs><linearGradient id="g"><stop stop-color="#111122"/><stop offset="1" stop-color="#6666ff"/></linearGradient></defs><rect width="256" height="256" fill="url(#g)"/></svg>');
  const input = await sharp(source).png().toBuffer();
  const first = await createExportLogo(input, null, { gradient: true });
  const second = await createExportLogo(input, null, { gradient: true });
  assert.deepEqual(first, second);
  assert.ok(first.png.length < 32 * 1024);
});

test("unsafe vectors fail before rendering and invalid formatting options are rejected", async () => {
  const png = await sharp({ create: { width: 16, height: 16, channels: 4, background: "white" } }).png().toBuffer();
  await assert.rejects(createExportLogo(png, Buffer.from('<svg viewBox="0 0 256 256"><image href="https://untrusted.invalid/logo.png"/></svg>')), /Unsafe source SVG/);
  await assert.rejects(createExportLogo(png, null, { background: 'red" onload="bad' }), /Invalid logo background/);
  await assert.rejects(createExportLogo(png, null, { artworkSize: 0 }), /Invalid logo artwork/);
});
