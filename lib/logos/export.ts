import sharp from "sharp";
import { XMLBuilder, XMLParser } from "fast-xml-parser";
import { checkSvg } from "../../listing-cli/svg";

export type ExportLogoOptions = { background?: string; rotation?: 90; artworkSize?: number; gradient?: boolean };
export type ExportLogo = { png: Buffer; svg: Buffer };
const SIZE = 256;
const LIMIT = 150 * 1024;
const PIXEL_LIMIT = 16_777_216;

async function rgba(input: Buffer): Promise<Buffer> {
  return sharp(input, { limitInputPixels: PIXEL_LIMIT }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
}

/** Select a backing color without making transparent white marks disappear. */
function backgroundColor(pixels: Buffer): string {
  const colors = new Map<string, number>();
  let ring = 0, opaque = 0, luminance = 0, visible = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4;
    if (pixels[i + 3]! > 128) {
      luminance += pixels[i]! * 0.2126 + pixels[i + 1]! * 0.7152 + pixels[i + 2]! * 0.0722;
      visible++;
    }
    const radius = Math.hypot(x + 0.5 - 128, y + 0.5 - 128);
    if (radius <= 104 || radius >= 116) continue;
    ring++;
    if (pixels[i + 3]! < 250) continue;
    opaque++;
    const color = [pixels[i], pixels[i + 1], pixels[i + 2]]
      .map(value => Math.min(255, Math.round(value! / 8) * 8).toString(16).padStart(2, "0")).join("");
    colors.set(color, (colors.get(color) ?? 0) + 1);
  }
  if (opaque / ring < 0.9) return visible && luminance / visible > 190 ? "#171b21" : "#ffffff";
  return `#${[...colors].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "ffffff"}`;
}

function detailedArtwork(pixels: Buffer): boolean {
  const colors = new Set<number>();
  for (let i = 0; i < pixels.length; i += 32) {
    if (pixels[i + 3]! < 128) continue;
    colors.add((pixels[i]! >> 4) * 256 + (pixels[i + 1]! >> 4) * 16 + (pixels[i + 2]! >> 4));
    if (colors.size > 32) return true;
  }
  return false;
}

// Repair near-opaque palette entries without expanding back to a truecolor PNG.
// PNG CRCs are regenerated; the CLI's decoder independently verifies them.
function solidPalette(input: Buffer): Buffer {
  if (input[25] !== 3) return input;
  const output = Buffer.from(input);
  for (let offset = 8; offset < output.length;) {
    const length = output.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > output.length) throw new Error("Invalid PNG chunk");
    if (output.toString("ascii", offset + 4, offset + 8) === "tRNS") {
      for (let i = offset + 8; i < end; i++) if (output[i]! >= 240) output[i] = 255;
      let crc = 0xffffffff;
      for (const value of output.subarray(offset + 4, end)) {
        crc ^= value;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, end);
    }
    offset = end + 4;
  }
  return output;
}

function acceptable(reference: Buffer, candidate: Buffer): boolean {
  let rgbError = 0, alphaError = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4, alpha = candidate[i + 3]!;
    const radius = Math.hypot(x + 0.5 - 128, y + 0.5 - 128);
    if ((radius <= 125 && alpha !== 255) || (radius >= 129 && alpha !== 0)) return false;
    for (let c = 0; c < 3; c++) {
      rgbError += (reference[i + c]! * reference[i + 3]! / 255 - candidate[i + c]! * alpha / 255) ** 2;
    }
    alphaError += (reference[i + 3]! - alpha) ** 2;
  }
  return Math.sqrt(rgbError / (SIZE * SIZE * 3)) <= 4.5 && Math.sqrt(alphaError / (SIZE * SIZE)) <= 2;
}

async function compactPng(pixels: Buffer, gradient: boolean): Promise<Buffer> {
  const input = () => sharp(pixels, { raw: { width: SIZE, height: SIZE, channels: 4 } });
  let best: Buffer = await input().png({ palette: false, compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  // Bound CPU per logo; gradient artwork uses higher-quality palettes and dithering.
  const candidates = gradient
    ? [{ quality: 80, colours: 256, dither: 0.5 }, { quality: 70, colours: 256, dither: 0.5 }]
    : [{ quality: 65, colours: 256, dither: 0 }, { quality: 45, colours: 256, dither: 0 }, { quality: 70, colours: 16, dither: 0 }];
  for (const options of candidates) {
    const candidate = solidPalette(await input().png({ ...options, palette: true, effort: 10, compressionLevel: 9, adaptiveFiltering: true }).toBuffer());
    if (candidate.length < best.length && acceptable(pixels, await rgba(candidate))) best = candidate;
  }
  if (best.length >= LIMIT) throw new Error("Normalized logo PNG exceeds 150 KiB");
  return best;
}

function nestedVector(source: string, size: number, offset: number): string {
  const errors = checkSvg(source).errors;
  if (errors.length) throw new Error(`Unsafe source SVG: ${errors.join("; ")}`);
  const config = { preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", processEntities: true };
  const document = new XMLParser(config).parse(source) as Array<Record<string, unknown>>;
  const root = document.find(node => Object.hasOwn(node, "svg"));
  if (!root) throw new Error("Source SVG root is missing");
  root[":@"] = { ...(root[":@"] as Record<string, unknown>), width: String(size), height: String(size), x: String(offset), y: String(offset) };
  // Omit XML declarations/comments outside the nested SVG root.
  return new XMLBuilder({ ...config, suppressEmptyNode: true }).build([root]) as string;
}

/** Deterministic CDN formatting. Keeps original vectors when supplied; otherwise embeds the compact PNG. */
export async function createExportLogo(png: Buffer, vector: Buffer | null = null, options: ExportLogoOptions = {}): Promise<ExportLogo> {
  const size = options.artworkSize ?? SIZE;
  if (!Number.isInteger(size) || size < 1 || size > SIZE) throw new Error("Invalid logo artwork size");
  if (options.background && !/^#[a-f0-9]{6}$/i.test(options.background)) throw new Error("Invalid logo background color");
  const source = vector ?? png;
  // Validate SVG references before handing them to the renderer.
  if (vector) {
    const errors = checkSvg(vector.toString("utf8")).errors;
    if (errors.length) throw new Error(`Unsafe source SVG: ${errors.join("; ")}`);
  }
  const meta = await sharp(source, { density: 72, limitInputPixels: PIXEL_LIMIT }).metadata();
  if ((meta.pages ?? 1) > 1) throw new Error("Animated logo sources are not supported");
  const square = await sharp(source, { density: 72, limitInputPixels: PIXEL_LIMIT })
    .resize(SIZE, SIZE, { fit: "contain", background: "#00000000" }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
  const background = options.background ?? backgroundColor(square);
  const offset = (SIZE - size) / 2;
  const artwork = vector ? nestedVector(vector.toString("utf8"), size, offset)
    : `<image x="${offset}" y="${offset}" width="${size}" height="${size}" href="data:image/png;base64,${(await sharp(square, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png({ palette: false }).toBuffer()).toString("base64")}"/>`;
  const rotation = options.rotation ? `<g transform="rotate(${options.rotation} 128 128)">${artwork}</g>` : artwork;
  let clipId = "cdn-badge-clip";
  while (artwork.includes(clipId)) clipId += "-x";
  const composition = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><defs><clipPath id="${clipId}"><circle cx="128" cy="128" r="128"/></clipPath></defs><g clip-path="url(#${clipId})"><circle cx="128" cy="128" r="128" fill="${background}"/>${rotation}</g></svg>`;
  const rendered = await rgba(Buffer.from(composition));
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4 + 3;
    if (Math.hypot(x + 0.5 - 128, y + 0.5 - 128) <= 125) {
      if (rendered[i]! < 250) throw new Error("Logo background is not opaque");
      rendered[i] = 255; // Correct renderer rounding of fully composited alpha to 254.
    }
  }
  const output = await compactPng(rendered, options.gradient ?? detailedArtwork(rendered));
  const svg = vector ? composition : `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><image width="256" height="256" href="data:image/png;base64,${output.toString("base64")}"/></svg>`;
  const errors = checkSvg(svg).errors;
  if (errors.length) throw new Error(`Invalid normalized SVG: ${errors.join("; ")}`);
  return { png: output, svg: Buffer.from(svg) };
}
