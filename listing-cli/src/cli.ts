#!/usr/bin/env node
// listing-cli: one subcommand per listing step. "currency", "market" and "logo" are implemented.
import { Command, CommanderError } from "commander";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadBatchFolder } from "./batch-folder.js";
import { loadManifest, ManifestError } from "./manifest.js";
import { formatTable, type Row } from "./report.js";
import { logoStep } from "./steps/logo.js";
import { currencyStep } from "./steps/currency.js";
import { marketStep } from "./steps/market.js";
import { pendingStep } from "./steps/pending.js";
import { redact } from "./redact.js";
import { StepAbort, type Step } from "./steps/types.js";

// Order matters for "all": currencies before markets (but see README: a new currency gets the integer
// id that markets use only when it is launched by hand, so "all" cannot chain them in one run anyway).
export const STEPS: Step[] = [pendingStep("token"), currencyStep, marketStep, logoStep, pendingStep("translation")];

export type Io = { out: (s: string) => void; err: (s: string) => void };
const defaultIo: Io = { out: (s) => console.log(s), err: (s) => console.error(s) };

type Opts = { manifest?: string; batch?: string; apply?: boolean; cdnRepo?: string; out: string };

/** Runs the CLI and returns the exit code (0 ok, 1 failures, 2 usage / not implemented). */
export async function main(argv: string[], io: Io = defaultIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let code = 0;
  const program = new Command("listing-cli")
    .description("Token listing helper. Dry-run by default; pass --apply to write.")
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) });

  const addCommon = (c: Command) =>
    c
      .option("-m, --manifest <file>", "batch manifest (.yaml/.yml/.json)")
      .option("--batch <folder>", "batch folder: tokens.csv, settings.yaml, and logos/")
      .option("--apply", "actually write files / send requests that change data (default is dry-run)", false)
      .option("--cdn-repo <path>", "local checkout of the CDN git repo (logo step)")
      .option("--out <dir>", "output folder for the CDN merge request (logo step)", "./out/cdn-mr");

  for (const step of STEPS) {
    addCommon(program.command(step.name))
      .description(step.implemented ? `run the ${step.name} step` : `${step.name} step (not implemented: API spec pending)`)
      .action(async (o: Opts) => {
        code = await runSteps([step], o, io, env);
      });
  }
  addCommon(program.command("all"))
    .description("run every step (refuses while token/translation are not implemented)")
    .action(async (o: Opts) => {
      code = await runSteps(STEPS, o, io, env);
    });

  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode === 0 ? 0 : 2;
    throw e;
  }
  return code;
}

async function runSteps(steps: Step[], o: Opts, rawIo: Io, env: NodeJS.ProcessEnv): Promise<number> {
  const pending = steps.filter((s) => !s.implemented).map((s) => s.name);
  if (pending.length) {
    rawIo.err(`error: not implemented yet (API spec pending): ${pending.join(", ")}. Run the implemented step(s) directly: "currency", "market" or "logo".`);
    return 2;
  }
  // 1. env checks, before reading anything else. Their secret values are scrubbed from all output.
  const envErrors: string[] = [];
  const secrets: string[] = [];
  for (const s of steps) {
    const r = s.preflight?.(env);
    if (r) {
      envErrors.push(...r.errors);
      secrets.push(...r.secrets);
    }
  }
  const io: Io = { out: (t) => rawIo.out(redact(t, secrets)), err: (t) => rawIo.err(redact(t, secrets)) };
  if (envErrors.length) {
    io.err("environment invalid; nothing sent:");
    for (const m of envErrors) io.err(`  - ${m}`);
    return 1;
  }
  // 2. the whole manifest, or a batch folder converted into that same manifest.
  const hasManifest = Boolean(o.manifest);
  const hasBatch = Boolean(o.batch);
  if (hasManifest === hasBatch) {
    io.err("error: pass exactly one of --manifest <file> or --batch <folder>");
    return 2;
  }
  const requireAlphaConfig = steps.some((s) => s.name === "market");
  let loaded;
  try {
    loaded = o.batch ? loadBatchFolder(o.batch, { requireAlphaConfig }) : loadManifest(o.manifest!);
  } catch (e) {
    if (e instanceof ManifestError) {
      io.err(o.batch ? "batch validation failed; nothing written or sent:" : "manifest validation failed; nothing written or sent:");
      for (const m of e.errors) io.err(`  - ${m}`);
      return 1;
    }
    throw e;
  }
  const mf = loaded.manifest;
  io.out(
    `mode: ${o.apply ? "APPLY" : "dry-run"}  manifest: ${loaded.file}  tokens: ${mf.tokens.length}  currencies: ${mf.currencies.length}  markets: ${mf.markets.length}`,
  );
  const rows: Row[] = [];
  for (const step of steps) {
    try {
      const r = await step.run(loaded, { apply: !!o.apply, cdnRepo: o.cdnRepo, out: o.out, env, secrets });
      for (const l of r.log) io.out(l);
      rows.push(...r.rows);
    } catch (e) {
      if (e instanceof StepAbort) {
        io.err(`${step.name} step aborted; nothing sent: ${e.message}`);
        return 1;
      }
      const cause = (e as Error).cause ? ` (${String((e as { cause: unknown }).cause)})` : "";
      io.err(`error in ${step.name} step: ${(e as Error).message}${cause}`);
      return 2;
    }
  }
  io.out("");
  io.out(formatTable(rows));
  const count = (s: Row["status"]) => rows.filter((r) => r.status === s).length;
  const failed = count("failed") + count("failed-unknown");
  const unknown = count("failed-unknown") ? ` failed-unknown=${count("failed-unknown")}` : "";
  io.out(
    `\nsummary: created=${count("created")} would-create=${count("would-create")} skipped=${count("skipped")} failed=${count("failed")}${unknown}`,
  );
  return failed ? 1 : 0;
}

const isEntry = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) main(process.argv.slice(2)).then((c) => process.exit(c));
