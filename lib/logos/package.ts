import { strToU8, zipSync } from "fflate";

export type PackageFile = { canonical: string; pngPath: string; svgPath: string };

/** Build the CDN zip in the browser so one serverless response never holds the whole package. */
export async function buildLogoZip(input: {
  csv: string;
  files: PackageFile[];
  fetchAsset: (canonical: string, part: "png" | "svg") => Promise<Uint8Array | null>;
  onProgress?: (done: number, total: number) => void;
}): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = { "logos.csv": strToU8(input.csv) };
  const queue = [...input.files];
  let done = 0;
  const total = input.files.length;
  const workers = Array.from({ length: Math.min(4, Math.max(queue.length, 1)) }, async () => {
    while (queue.length) {
      const file = queue.shift();
      if (!file) return;
      if (file.pngPath) {
        const bytes = await input.fetchAsset(file.canonical, "png");
        if (bytes) entries[file.pngPath] = bytes;
      }
      if (file.svgPath) {
        const bytes = await input.fetchAsset(file.canonical, "svg");
        if (bytes) entries[file.svgPath] = bytes;
      }
      done += 1;
      input.onProgress?.(done, total);
    }
  });
  await Promise.all(workers);
  return zipSync(entries, { level: 6 });
}
