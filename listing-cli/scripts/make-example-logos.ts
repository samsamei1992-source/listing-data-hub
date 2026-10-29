// Regenerates examples/logos/* used by examples/batch.example.yaml.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makePng, makeSvg } from "./pnggen.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "examples", "logos");
mkdirSync(dir, { recursive: true });
const tokens: Array<[string, [number, number, number, number], string]> = [
  ["demoalpha", [230, 80, 40, 255], "#e65028"],
  ["demobeta", [40, 170, 90, 255], "#28aa5a"],
  ["eth", [98, 126, 234, 255], "#627eea"],
];
for (const [sym, rgba, fill] of tokens) {
  writeFileSync(path.join(dir, `${sym}.png`), makePng(256, 256, { rgba }));
  writeFileSync(path.join(dir, `${sym}.svg`), makeSvg(fill));
}
console.log(`wrote ${tokens.length * 2} files to ${dir}`);
