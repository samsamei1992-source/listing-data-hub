// Minimal PNG reader: signature, IHDR (dimensions), chunk structure, IEND.
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type PngInfo = { width: number; height: number };

/** Returns dimensions, or throws with a reason if the buffer is not a structurally valid PNG. */
export function readPng(buf: Buffer): PngInfo {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("not a PNG (bad signature)");
  let off = 8;
  let info: PngInfo | undefined;
  let sawIend = false;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    if (off + 12 + len > buf.length) throw new Error(`truncated PNG (chunk ${type})`);
    if (info === undefined) {
      if (type !== "IHDR" || len !== 13) throw new Error("invalid PNG (first chunk is not IHDR)");
      info = { width: buf.readUInt32BE(off + 8), height: buf.readUInt32BE(off + 12) };
    }
    off += 12 + len;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }
  if (!info) throw new Error("invalid PNG (no IHDR)");
  if (!sawIend) throw new Error("truncated PNG (no IEND)");
  return info;
}
