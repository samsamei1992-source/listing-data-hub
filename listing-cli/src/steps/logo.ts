// Logo step: builds crypto/<symbol>.png and, when the manifest has one, crypto/<symbol>.svg in an output folder that mirrors
// the CDN repo, ready to be copied into a checkout for a merge request.
// No network access. Never overwrites anything.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { LoadedManifest, Token } from "../manifest.js";
import { readPng } from "../png.js";
import type { Row } from "../report.js";
import { checkSvg } from "../svg.js";
import type { Step, StepOptions, StepResult } from "./types.js";

export const PNG_SIZE = 256;
export const PNG_MAX_BYTES = 150 * 1024;
const DIR = "crypto";

type Ext = "png" | "svg";
type FilePlan = { ext: Ext; src: string; dest: string; data: Buffer; desc: string; action: "write" | "same" };
type TokenPlan = { token: Token; errors: string[]; repoSkip?: string; files: FilePlan[] };

export const logoStep: Step = {
  name: "logo",
  implemented: true,
  run: runLogo,
};

async function runLogo(m: LoadedManifest, opts: StepOptions): Promise<StepResult> {
  if (!m.manifest.tokens.length) throw new Error("logo step needs tokens[] in the manifest");
  if (!opts.cdnRepo) throw new Error("logo step requires --cdn-repo <path to local CDN repo checkout>");
  const repoDir = path.join(path.resolve(opts.cdnRepo), DIR);
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    throw new Error(`--cdn-repo: ${repoDir} is not a directory (expected a CDN repo checkout with ${DIR}/)`);
  }
  const outDir = path.join(path.resolve(opts.out), DIR);
  // Case-insensitive index of the repo, so "PAXGold.png" counts as existing for "paxgold".
  const repoIndex = new Map<string, string>();
  for (const f of readdirSync(repoDir)) repoIndex.set(f.toLowerCase(), f);

  const plans = m.manifest.tokens.map((t) => planToken(t, m.dir, repoIndex, outDir));
  const failed = plans.filter((p) => p.errors.length > 0);
  const log: string[] = [];
  const doWrite = opts.apply && failed.length === 0;

  if (opts.apply && failed.length > 0) {
    log.push(`batch has ${failed.length} failing token(s); nothing written. Errors:`);
  } else if (failed.length > 0) {
    log.push(`validation failed for ${failed.length} token(s):`);
  }
  for (const p of failed) for (const e of p.errors) log.push(`  - ${p.token.symbol}: ${e}`);

  if (!opts.apply) {
    log.push(failed.length ? "dry-run (nothing would be written until all errors are fixed):" : "dry-run, would write:");
    for (const p of plans) for (const f of p.files) if (f.action === "write") log.push(`  ${f.src} -> ${f.dest} (${f.desc})`);
    log.push("re-run with --apply to write files.");
  }

  if (doWrite) {
    mkdirSync(outDir, { recursive: true });
    for (const p of plans)
      for (const f of p.files)
        if (f.action === "write") {
          writeFileSync(f.dest, f.data, { flag: "wx" }); // wx: fail rather than overwrite
          log.push(`wrote ${f.dest} (${f.desc})`);
        }
  }

  const rows: Row[] = plans.map((p) => rowFor(p, opts.apply, doWrite));
  return { rows, log };
}

function planToken(t: Token, baseDir: string, repoIndex: Map<string, string>, outDir: string): TokenPlan {
  const plan: TokenPlan = { token: t, errors: [], files: [] };
  const names: Record<Ext, string> = { png: `${t.symbol}.png`, svg: `${t.symbol}.svg` };
  // Only the files this token actually provides. An SVG left out of the manifest is not required,
  // and a repo file we are not adding is left alone.
  const provided = (["png", "svg"] as const).filter((e) => e === "png" || t.logo.svg !== undefined);

  // 1. Repo existence is by filename, case-insensitive, not by bytes.
  //    Every provided file already there -> skip (even if the bytes differ; nothing is overwritten).
  //    Some but not all provided files there -> conflict. We would add a missing sibling next to a
  //    file the repo already has under this symbol.
  const inRepo = provided.filter((e) => repoIndex.has(names[e]));
  if (inRepo.length === provided.length) {
    plan.repoSkip = `already exists in CDN repo: ${inRepo.map((e) => `${DIR}/${repoIndex.get(names[e])}`).join(", ")}`;
    return plan;
  }
  if (inRepo.length > 0) {
    const have = inRepo.map((e) => `${DIR}/${repoIndex.get(names[e])}`).join(", ");
    const missing = provided.filter((e) => !repoIndex.has(names[e])).map((e) => `${DIR}/${names[e]}`).join(", ");
    plan.errors.push(`conflict: CDN repo has ${have} but not ${missing}; fix the repo manually`);
  }

  // 2. Source validation (always run, so all errors are reported at once).
  const srcs: Partial<Record<Ext, string>> = { png: path.resolve(baseDir, t.logo.png) };
  if (t.logo.svg !== undefined) srcs.svg = path.resolve(baseDir, t.logo.svg);
  const data: Partial<Record<Ext, Buffer>> = {};
  const desc: Partial<Record<Ext, string>> = {};
  for (const ext of provided) {
    const src = srcs[ext];
    if (!src) continue;
    try {
      data[ext] = readFileSync(src);
    } catch (e) {
      plan.errors.push(`${ext}: cannot read ${src}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  if (data.png) {
    const b = data.png;
    try {
      const { width, height } = readPng(b);
      if (width !== height) plan.errors.push(`png: not square (${width}x${height}), must be ${PNG_SIZE}x${PNG_SIZE}`);
      else if (width !== PNG_SIZE) plan.errors.push(`png: wrong size ${width}x${height}, must be ${PNG_SIZE}x${PNG_SIZE}`);
      desc.png = `${fmtBytes(b.length)}, ${width}x${height}`;
    } catch (e) {
      plan.errors.push(`png: ${(e as Error).message}`);
    }
    if (b.length >= PNG_MAX_BYTES) plan.errors.push(`png: ${fmtBytes(b.length)} is not < ${fmtBytes(PNG_MAX_BYTES)}`);
  }
  if (data.svg) {
    const r = checkSvg(data.svg.toString("utf8"));
    for (const e of r.errors) plan.errors.push(`svg: ${e}`);
    desc.svg = `${fmtBytes(data.svg.length)}, viewBox="${r.viewBox ?? ""}"`;
  }

  // 3. Output folder: identical -> skip that file; different -> fail.
  for (const ext of provided) {
    const b = data[ext];
    const src = srcs[ext];
    if (!b || !src) continue;
    const dest = path.join(outDir, names[ext]);
    let action: FilePlan["action"] = "write";
    if (existsSync(dest)) {
      if (readFileSync(dest).equals(b)) action = "same";
      else plan.errors.push(`${ext}: ${dest} already exists in --out with different content; not overwriting`);
    }
    plan.files.push({ ext, src, dest, data: b, desc: desc[ext] ?? fmtBytes(b.length), action });
  }
  return plan;
}

function rowFor(p: TokenPlan, apply: boolean, wrote: boolean): Row {
  const base = { token: p.token.symbol, step: "logo" };
  if (p.repoSkip) return { ...base, status: "skipped", detail: p.repoSkip };
  if (p.errors.length) return { ...base, status: "failed", detail: p.errors.join("\n") };
  const toWrite = p.files.filter((f) => f.action === "write");
  const same = p.files.filter((f) => f.action === "same");
  if (toWrite.length === 0) {
    return { ...base, status: "skipped", detail: `identical files already in out: ${same.map((f) => f.dest).join(", ")}` };
  }
  const paths = toWrite.map((f) => f.dest).join(", ");
  const note = same.length ? ` (already in out: ${same.map((f) => path.basename(f.dest)).join(", ")})` : "";
  if (wrote) return { ...base, status: "created", detail: paths + note };
  if (apply) return { ...base, status: "would-create", detail: `${paths}${note} [not written: batch has failures]` };
  return { ...base, status: "would-create", detail: paths + note };
}

function fmtBytes(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}
