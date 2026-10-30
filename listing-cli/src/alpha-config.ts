// Maps desk batch export rows to alpha market create fields. Filled in by the owner; not sent with the zip.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { MARKET_SIDE, MARKET_STATUS, slippageSchema } from "./manifest.js";

const statusSchema = z.enum(Object.keys(MARKET_STATUS) as [keyof typeof MARKET_STATUS]);
const sideSchema = z.enum(Object.keys(MARKET_SIDE) as [keyof typeof MARKET_SIDE]);

/** Owner-maintained mapping: desk chain id (tokens.csv `network`) -> AlphaToken.network string. */
export const AlphaConfigSchema = z.strictObject({
  networks: z
    .record(z.string(), z.string().trim().min(1, "Alpha network string must not be empty"))
    .refine((m) => Object.keys(m).length > 0, "networks map must not be empty"),
  market_defaults: z.strictObject({
    status: statusSchema,
    side: sideSchema,
    is_prelaunch: z.boolean().optional(),
    default_slippage_pct: slippageSchema.optional(),
  }),
});
export type AlphaConfig = z.infer<typeof AlphaConfigSchema>;

/** Directory containing listing-cli's package.json (works from src/ or dist/src/). */
export function listingCliPackageRoot(fromModuleDir = path.dirname(fileURLToPath(import.meta.url))): string {
  let cur = fromModuleDir;
  for (let depth = 0; depth < 6; depth++) {
    const pkgPath = path.join(cur, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const name = (JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string }).name;
        if (name === "listing-cli") return cur;
      } catch {
        /* try parent */
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(fromModuleDir, "..");
}

export function defaultAlphaConfigPath(): string {
  return process.env.LISTING_CLI_ALPHA_CONFIG ?? path.join(listingCliPackageRoot(), "config", "alpha.yaml");
}

export function loadAlphaConfig(file = defaultAlphaConfigPath()): { config?: AlphaConfig; errors: string[] } {
  const abs = path.resolve(file);
  if (!existsSync(abs)) {
    return { errors: [`alpha config ${abs} not found (copy config/alpha.yaml.example to config/alpha.yaml and fill in networks)`] };
  }
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch (e) {
    return { errors: [`alpha config: cannot read ${abs}: ${(e as Error).message}`] };
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    return { errors: [`alpha config: cannot parse ${abs}: ${(e as Error).message}`] };
  }
  const parsed = AlphaConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      errors: parsed.error.issues.map((issue) => {
        const where = issue.path.length ? issue.path.join(".") + ": " : "";
        return `alpha config ${abs}: ${where}${issue.message}`;
      }),
    };
  }
  return { config: parsed.data, errors: [] };
}

/** Case-insensitive desk chain name -> configured AlphaToken.network value. */
export function alphaNetworkForDesk(deskChain: string, networks: Record<string, string>): string | undefined {
  const want = deskChain.toLowerCase();
  for (const [desk, alpha] of Object.entries(networks)) {
    if (desk.toLowerCase() === want) return alpha;
  }
  return undefined;
}
