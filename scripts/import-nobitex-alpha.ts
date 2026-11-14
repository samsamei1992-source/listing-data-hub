import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname, basename } from "node:path";
import { loadEnv } from "../lib/collector/env";
import { parseNobitexAlpha } from "../lib/collector/nobitex-alpha";
import { PriceBook } from "../lib/collector/pricing";
import { closePool } from "../lib/db";
import { ensureV3 } from "../lib/v3/ensure";
import { storeListings } from "../lib/v3/listings";

loadEnv();

async function main() {
  const args = process.argv.slice(2);
  const file = args[0];
  const timeIndex = args.indexOf("--captured-at");
  const timestamp = timeIndex < 0 ? undefined : args[timeIndex + 1];
  if (!file || !timestamp || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) {
    throw new Error("Usage: npm run import:nobitex-alpha -- <response.json|response.rtf> --captured-at <ISO time with timezone> [--dry-run]");
  }
  const capturedAt = new Date(timestamp);
  if (capturedAt.getTime() > Date.now() + 300_000) throw new Error("Snapshot time is in the future");
  const raw = extname(file).toLowerCase() === ".rtf"
    ? execFileSync("textutil", ["-convert", "txt", "-stdout", file], { encoding: "utf8", maxBuffer: 10_000_000 })
    : readFileSync(file, "utf8");
  const payload: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
  const snapshot = parseNobitexAlpha(payload, capturedAt);
  const tokens = new Set(snapshot.rows.map((row) => row.base)).size;
  console.log(`${tokens} tokens, ${snapshot.rows.length} markets; networks: ${snapshot.networks.join(", ")}; snapshot: ${capturedAt.toISOString()}`);
  if (args.includes("--dry-run")) return;
  await ensureV3();
  const stored = await storeListings(snapshot.rows, new PriceBook(), [{
    source: "Nobitex Alpha options", status: "ok", rowCount: snapshot.rows.length,
    detail: `Manual file: ${basename(file)}; captured_at=${capturedAt.toISOString()}`,
  }], { capturedAt, payload, contracts: snapshot.contracts });
  console.log(`Imported ${stored} Nobitex Alpha markets and saved the source response.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(closePool);
