import sharp from "sharp";

/** Fit a raster or an official SVG inside a 256×256 transparent PNG. */
export async function toPng256(input: Buffer): Promise<Buffer> {
  let png = await sharp(input, { density: 192, limitInputPixels: 16_777_216 })
    .resize(256, 256, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .png()
    .toBuffer();
  // Detailed artwork can grow past the CLI limit when enlarged (e.g. MIA).
  if (png.length >= 150 * 1024) {
    png = await sharp(png).png({ compressionLevel: 9, palette: true, quality: 100, effort: 10 }).toBuffer();
  }
  if (png.length >= 150 * 1024) throw new Error("Logo PNG exceeds the CLI size limit");
  return png;
}
