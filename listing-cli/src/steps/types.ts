import type { LoadedManifest } from "../manifest.js";
import type { Row } from "../report.js";

/**
 * secrets: the live list of values scrubbed from all output. Steps push values they learn at run time
 * (CSRF tokens from forms, rotated cookies) so they are redacted too.
 */
export type StepOptions = { apply: boolean; cdnRepo?: string; out: string; env: NodeJS.ProcessEnv; secrets: string[] };
export type StepResult = { rows: Row[]; log: string[] };

/** Every step validates the whole batch first and only writes when apply=true and validation passed. */
export interface Step {
  name: "token" | "currency" | "market" | "logo" | "translation";
  implemented: boolean;
  /** Runs before the manifest is read: env checks. Returns errors and the secret values to scrub from all output. */
  preflight?(env: NodeJS.ProcessEnv): { errors: string[]; secrets: string[] };
  run(m: LoadedManifest, opts: StepOptions): Promise<StepResult>;
}

/** Aborts the whole step (bad session, unrecognised page). Reported as "nothing sent" / "stopped". */
export class StepAbort extends Error {}
