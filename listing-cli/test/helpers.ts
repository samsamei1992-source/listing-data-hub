import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { runListing } from "../listing.js";
import { makePng } from "../scripts/pnggen.js";

const root = path.dirname(fileURLToPath(import.meta.url));

export async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runListing(args, env, { out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

export const exampleBatch = path.join(root, "..", "examples", "batch-folder");
export const cdnSample = path.join(root, "fixtures", "cdn-sample");

const deskSettings = {
  currency: { display_precision: -2, scale: 0 },
  market: { status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 2.5 },
};

const header = "symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,quote";

/** DemoCoin market row matching mock-admin token 11 (native_currency 10 = Ether). */
export function writeDemoBatch(dir: string) {
  writeFileSync(path.join(dir, "settings.yaml"), stringify(deskSettings));
  writeFileSync(
    path.join(dir, "tokens.csv"),
    `${header}\nDemoCoin,Demo Coin,Ethereum,0xaBCdEf0000000000000000000000000000000001,18,500,نمونه,نم,Ether\n`,
  );
  mkdirSync(path.join(dir, "logos"), { recursive: true });
  writeFileSync(path.join(dir, "logos", "democoin.png"), makePng(256, 256));
}

export function writeInvalidBatch(dir: string) {
  writeFileSync(path.join(dir, "settings.yaml"), stringify(deskSettings));
  writeFileSync(path.join(dir, "tokens.csv"), `${header}\nbad!,Bad,Ethereum,0xAbCdEf0000000000000000000000000000000001,18,1,ن,ن,ETH\n`);
  mkdirSync(path.join(dir, "logos"));
  writeFileSync(path.join(dir, "logos", "bad!.png"), makePng(128, 128));
}

export function mkBatchDir(name: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), name));
  return dir;
}
