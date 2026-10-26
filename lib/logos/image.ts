import sharp from "sharp";

/** Fit a raster or an official SVG inside a 256×256 transparent PNG. */
export async function toPng256(input: Buffer): Promise<Buffer> {
  return sharp(input, { density: 192, unlimited: true })
    .resize(256, 256, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .png()
    .toBuffer();
}
