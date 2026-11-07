import pngjs from "pngjs";

export type PngInfo = { width: number; height: number };

/** Decode pixels and validate CRCs, rather than accepting an IHDR/IEND shell. */
export function readPng(buf: Buffer): PngInfo {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(signature))
    throw new Error("not a PNG (bad signature/header)");
  const width = buf.readUInt32BE(16),
    height = buf.readUInt32BE(20);
  // Bound allocations before calling a decoder on untrusted compressed content.
  if (
    !width ||
    !height ||
    width > 4096 ||
    height > 4096 ||
    width * height > 4_194_304
  )
    throw new Error("PNG dimensions exceed decoding limits");
  const decoded = pngjs.PNG.sync.read(buf, { checkCRC: true });
  return { width: decoded.width, height: decoded.height };
}
