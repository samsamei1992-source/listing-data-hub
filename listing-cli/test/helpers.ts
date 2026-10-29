import { cpSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { main } from "../src/cli.js";
import { makePng, makeSvg } from "../scripts/pnggen.js";

const defaultCdnSample = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/cdn-sample");
export const CDN_SAMPLE = process.env.CDN_SAMPLE ?? defaultCdnSample;

export type Fixture = { root: string; repo: string; out: string; logos: string };

/** Fresh temp dir with a copy of the sample CDN repo and a set of generated logos. */
export function makeFixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), "listing-cli-test-"));
  const repo = path.join(root, "cdn-repo");
  cpSync(CDN_SAMPLE, repo, { recursive: true });
  const logos = path.join(root, "logos");
  mkdirSync(logos);
  const w = (f: string, d: string | Buffer) => writeFileSync(path.join(logos, f), d);
  w("good.png", makePng(256, 256));
  w("good2.png", makePng(256, 256, { rgba: [200, 30, 30, 255] }));
  w("small.png", makePng(128, 128));
  w("nonsquare.png", makePng(256, 128));
  w("oversize.png", makePng(256, 256, { noise: true }));
  w("notpng.png", "this is not a png\n");
  w("good.svg", makeSvg());
  w("good2.svg", makeSvg("#c81e1e"));
  w("embedded.svg", makeSvg("#000", '<image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/><rect fill="url(#g)" width="1" height="1"/>'));
  w("noviewbox.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><circle cx="1" cy="1" r="1"/></svg>');
  w("script.svg", makeSvg("#000", "<script>alert(1)</script>"));
  w("onload.svg", makeSvg("#000", '<rect width="1" height="1" onclick="alert(1)"/>'));
  w("foreign.svg", makeSvg("#000", "<foreignObject><div/></foreignObject>"));
  w("exthref.svg", makeSvg("#000", '<image xlink:href="https://evil.example/x.png" xmlns:xlink="http://www.w3.org/1999/xlink"/>'));
  w("exturl.svg", makeSvg("#000", '<rect style="fill:url(//evil.example/a.svg#p)" width="1" height="1"/>'));
  w("filehref.svg", makeSvg("#000", '<use href="file:///etc/passwd#x"/>'));
  w("malformed.svg", "<svg viewBox='0 0 1 1'><g></svg>");
  w("notsvg.svg", '<html viewBox="0 0 1 1"></html>');
  return { root, repo, out: path.join(root, "out"), logos };
}

export type TokenIn = { symbol: string; png?: string; svg?: string | null };

/** Writes a manifest (yaml or json) into the fixture root; logo paths relative to it. */
export function writeManifest(fx: Fixture, tokens: TokenIn[], fmt: "yaml" | "json" = "yaml", name = "batch"): string {
  const doc = {
    batch: "test",
    tokens: tokens.map((t) => ({
      symbol: t.symbol,
      name: t.symbol.toUpperCase(),
      chain: "ethereum",
      contractAddress: "0x0",
      decimals: 18,
      logo: t.svg === null ? { png: `logos/${t.png ?? "good.png"}` } : { png: `logos/${t.png ?? "good.png"}`, svg: `logos/${t.svg ?? "good.svg"}` },
    })),
  };
  const file = path.join(fx.root, `${name}.${fmt}`);
  writeFileSync(file, fmt === "json" ? JSON.stringify(doc, null, 2) : stringify(doc));
  return file;
}

export async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }, env);
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

export function logoArgs(fx: Fixture, manifest: string, apply = false): string[] {
  return ["logo", "-m", manifest, "--cdn-repo", fx.repo, "--out", fx.out, ...(apply ? ["--apply"] : [])];
}

/** Recursive file list under dir (relative paths), [] if dir is missing. */
export function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(dir, path.join(d.parentPath, d.name)))
      .sort();
  } catch {
    return [];
  }
}
