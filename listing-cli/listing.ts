#!/usr/bin/env node
/** Desk batch folder -> currency, logo, market. Dry-run by default; --apply to write. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseCsv } from "csv-parse/sync";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { parse as parseYaml } from "yaml";
import {
  readAdminEnv,
  redact,
  runCurrencyStep,
  runMarketStep,
  type BatchCurrency,
  type BatchMarket,
  type Row,
  StepAbort,
} from "./http.js";
import { readPng } from "./png.js";
import { checkSvg } from "./svg.js";

export const PNG_SIZE = 256;
export const PNG_MAX_BYTES = 150 * 1024;
const SYMBOL_RE = /^[a-z0-9_]+$/;
const REQUIRED_COLUMNS = ["symbol", "name", "network", "contract_address", "decimals", "ucid", "fa_name", "fa_symbol", "quote"] as const;
const EVM_CHAINS = new Set(["ethereum", "base", "arbitrum", "optimism", "bsc", "polygon", "avalanche", "linea", "sonic", "hyperevm"]);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OUT_CRYPTO = path.join("out", "crypto");
const CDN_DIR = "crypto";

type CsvRow = Record<(typeof REQUIRED_COLUMNS)[number], string> & Record<string, string>;

export type DeskRow = {
  line: number;
  symbol: string;
  name: string;
  network: string;
  contract_address: string;
  decimals: number;
  ucid: number;
  fa_name: string;
  fa_symbol: string;
  quote: string;
};

export type BatchSettings = {
  currency: { display_precision: number; scale: number };
  market: { status: "available" | "unavailable" | "delisted"; side: "both" | "buy_only" | "sell_only" | "closed"; is_prelaunch?: boolean; default_slippage_pct: number };
};

export type LoadedBatch = { dir: string; rows: DeskRow[]; settings: BatchSettings; currencies: BatchCurrency[]; markets: BatchMarket[] };

function toChecksumAddress(address: string): string {
  const hex = address.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) return address.trim();
  const hash = Buffer.from(keccak_256(new TextEncoder().encode(hex))).toString("hex");
  let out = "0x";
  for (let i = 0; i < hex.length; i++) {
    const c = hex[i] ?? "";
    out += Number.parseInt(hash[i] ?? "0", 16) >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

function decodeBase58(s: string): Uint8Array | null {
  if (!s.length) return null;
  const bytes: number[] = [0];
  for (const ch of s) {
    const val = BASE58.indexOf(ch);
    if (val < 0) return null;
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] ?? 0) * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  for (const ch of s) {
    if (ch === "1") zeros++;
    else break;
  }
  const decoded = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) decoded[decoded.length - 1 - i] = bytes[i] ?? 0;
  return decoded;
}

function validateContract(network: string, address: string): string | undefined {
  const net = network.trim().toLowerCase();
  if (address.startsWith("0x") || EVM_CHAINS.has(net)) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return "EVM address must be 0x followed by 40 hex digits";
    if (address !== toChecksumAddress(address)) return "EVM address must be EIP-55 checksummed";
    return undefined;
  }
  if (net === "tron" || address.startsWith("T")) {
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return "TRON address must be 34 chars starting with T";
    const raw = decodeBase58(address);
    if (!raw || raw.length !== 25 || raw[0] !== 0x41) return "invalid TRON base58check address";
    return undefined;
  }
  if (net === "solana") {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return "Solana address must be base58 (32–44 chars)";
    if (!decodeBase58(address)) return "invalid base58 encoding";
    return undefined;
  }
  return undefined;
}

function parseInteger(raw: string, min: number, max: number, label: string): { value?: number; error?: string } {
  if (!/^-?\d+$/.test(raw.trim())) return { error: `${label} must be an integer` };
  const n = Number(raw);
  if (n < min || n > max) return { error: `${label} must be ${min}..${max}` };
  return { value: n };
}

/** Validate batch folder contents. Returns all errors; no network I/O. */
export function validateBatchFolder(folder: string): { batch?: LoadedBatch; errors: string[] } {
  const errors: string[] = [];
  const abs = path.resolve(folder);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return { errors: [`batch folder ${abs} is not a directory`] };

  let settingsRaw: unknown;
  try {
    settingsRaw = parseYaml(readFileSync(path.join(abs, "settings.yaml"), "utf8"));
  } catch (e) {
    return { errors: [`settings.yaml: ${(e as Error).message}`] };
  }
  const cur = (settingsRaw as { currency?: { display_precision?: unknown; scale?: unknown } })?.currency;
  const mkt = (settingsRaw as { market?: BatchSettings["market"] })?.market;
  if (!cur || typeof cur.display_precision !== "number" || typeof cur.scale !== "number") {
    errors.push("settings.yaml: currency.display_precision and currency.scale are required integers");
  }
  if (!mkt?.status || !mkt.side || mkt.default_slippage_pct === undefined) {
    errors.push("settings.yaml: market.status, market.side and market.default_slippage_pct are required");
  }

  let csvText: string;
  try {
    csvText = readFileSync(path.join(abs, "tokens.csv"), "utf8");
  } catch (e) {
    return { errors: [`tokens.csv: ${(e as Error).message}`] };
  }
  let header: string[] = [];
  const lineNums: number[] = [];
  let records: Record<string, string>[];
  try {
    records = parseCsv(csvText, {
      bom: true,
      columns: (names: string[]) => {
        header = names;
        return names;
      },
      skip_empty_lines: true,
      relax_column_count: false,
      trim: false,
      cast: false,
      on_record: (record: Record<string, string>, context: { lines: number }) => {
        lineNums.push(context.lines);
        return record;
      },
    }) as Record<string, string>[];
  } catch (e) {
    return { errors: [`tokens.csv: ${(e as Error).message}`] };
  }
  const seenCol = new Set<string>();
  for (const name of header) {
    if (seenCol.has(name)) errors.push(`tokens.csv: duplicate column ${name}`);
    seenCol.add(name);
    if (!REQUIRED_COLUMNS.includes(name as (typeof REQUIRED_COLUMNS)[number]) && name !== "display_precision" && name !== "scale" && name !== "binance_symbol") {
      errors.push(`tokens.csv: unknown column ${name}`);
    }
  }
  for (const name of REQUIRED_COLUMNS) {
    if (!seenCol.has(name)) errors.push(`tokens.csv: missing column ${name}`);
  }
  if (!records.length) errors.push("tokens.csv: no data rows");
  if (errors.length) return { errors };

  const deskRows: DeskRow[] = [];
  const pairSeen = new Map<string, number>();
  const rowSig = new Set<string>();
  const symGroups = new Map<string, DeskRow[]>();

  for (let i = 0; i < records.length; i++) {
    const raw = records[i]! as CsvRow;
    const line = lineNums[i] ?? i + 2;
    const at = (col: string, msg: string) => errors.push(`tokens.csv row ${line} column ${col}: ${msg}`);

    const symRaw = raw.symbol ?? "";
    const stem = symRaw.trim().toLowerCase();
    if (!symRaw.trim()) at("symbol", "must not be empty");
    else if (!SYMBOL_RE.test(stem)) at("symbol", "symbol must match ^[a-z0-9_]+$ after lowercasing");

    const name = raw.name ?? "";
    if (!name.trim() || name.length > 255 || /[\r\n]/.test(name) || name !== name.trim()) at("name", "must be one trimmed line of at most 255 characters");

    const network = raw.network ?? "";
    if (!network.trim()) at("network", "must not be empty");

    const contract = raw.contract_address ?? "";
    if (!contract.trim()) at("contract_address", "blank contract_address is not allowed");
    else if (network.trim()) {
      const ce = validateContract(network, contract.trim());
      if (ce) at("contract_address", ce);
    }

    const dec = parseInteger(raw.decimals ?? "", 0, 36, "decimals");
    if (dec.error) at("decimals", dec.error);

    const ucid = parseInteger(raw.ucid ?? "", 1, 2147483647, "ucid");
    if (ucid.error) at("ucid", ucid.error);

    if (!(raw.fa_name ?? "").trim()) at("fa_name", "must not be empty");
    if (!(raw.fa_symbol ?? "").trim()) at("fa_symbol", "must not be empty");

    const quote = raw.quote ?? "";
    if (!quote.trim() || quote.length > 255 || /^\d+$/.test(quote.trim())) at("quote", "must be a non-empty currency symbol");

    if (stem && network.trim()) {
      const pair = `${stem}\n${network.trim()}`;
      const prev = pairSeen.get(pair);
      if (prev !== undefined) at("network", `duplicate symbol ${symRaw} and network ${network} (also row ${prev})`);
      else pairSeen.set(pair, line);
    }
    const sig = REQUIRED_COLUMNS.map((c) => raw[c] ?? "").join("\t");
    if (rowSig.has(sig)) at("symbol", "duplicate row (identical to an earlier row)");
    else rowSig.add(sig);

    if (stem && !errors.some((e) => e.includes(`row ${line}`))) {
      const row: DeskRow = {
        line,
        symbol: symRaw.trim(),
        name: name.trim(),
        network: network.trim(),
        contract_address: contract.trim(),
        decimals: dec.value!,
        ucid: ucid.value!,
        fa_name: raw.fa_name.trim(),
        fa_symbol: raw.fa_symbol.trim(),
        quote: quote.trim(),
      };
      deskRows.push(row);
      const g = symGroups.get(stem) ?? [];
      g.push(row);
      symGroups.set(stem, g);
    }
  }

  for (const [stem, group] of symGroups) {
    const first = group[0];
    if (!first) continue;
    for (const row of group.slice(1)) {
      for (const [field, a, b] of [
        ["name", first.name, row.name],
        ["ucid", first.ucid, row.ucid],
        ["fa_name", first.fa_name, row.fa_name],
        ["fa_symbol", first.fa_symbol, row.fa_symbol],
      ] as const) {
        if (a !== b) errors.push(`tokens.csv row ${row.line} column ${field}: conflicts with row ${first.line} for symbol ${first.symbol}`);
      }
    }
    const pngPath = path.join(abs, "logos", `${stem}.png`);
    if (!existsSync(pngPath) || !statSync(pngPath).isFile()) {
      errors.push(`logos/${stem}.png: missing for symbol ${first.symbol} (tokens.csv row ${first.line})`);
      continue;
    }
    const pngBytes = readFileSync(pngPath);
    try {
      const info = readPng(pngBytes);
      if (info.width !== PNG_SIZE || info.height !== PNG_SIZE) errors.push(`logos/${stem}.png: ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE} (row ${first.line})`);
    } catch (e) {
      errors.push(`logos/${stem}.png: ${(e as Error).message} (row ${first.line})`);
    }
    if (pngBytes.length >= PNG_MAX_BYTES) errors.push(`logos/${stem}.png: ${pngBytes.length} bytes, must be under ${PNG_MAX_BYTES} (row ${first.line})`);
    const svgPath = path.join(abs, "logos", `${stem}.svg`);
    if (existsSync(svgPath) && statSync(svgPath).isFile()) {
      for (const msg of checkSvg(readFileSync(svgPath, "utf8")).errors) errors.push(`logos/${stem}.svg: ${msg} (row ${first.line})`);
    }
  }

  if (errors.length || !cur || !mkt?.status) return { errors };

  const settings: BatchSettings = {
    currency: { display_precision: cur.display_precision as number, scale: cur.scale as number },
    market: {
      status: mkt.status,
      side: mkt.side,
      is_prelaunch: mkt.is_prelaunch ?? false,
      default_slippage_pct: mkt.default_slippage_pct,
    },
  };

  const currencies: BatchCurrency[] = [];
  const markets: BatchMarket[] = [];
  for (const group of symGroups.values()) {
    const first = group[0]!;
    currencies.push({
      symbol: first.symbol,
      name: first.name,
      ucid: first.ucid,
      display_precision: settings.currency.display_precision,
      scale: settings.currency.scale,
    });
    for (const row of group) {
      markets.push({
        base_currency: first.symbol,
        quote_currency: row.quote,
        contract_address: row.contract_address,
        status: settings.market.status,
        side: settings.market.side,
        is_prelaunch: settings.market.is_prelaunch ?? false,
        default_slippage_pct: settings.market.default_slippage_pct,
      });
    }
  }

  return { batch: { dir: abs, rows: deskRows, settings, currencies, markets }, errors: [] };
}

function runLogoStep(
  batch: LoadedBatch,
  apply: boolean,
  cdnRepo: string | undefined,
  log: string[],
): { rows: Row[]; failed: boolean } {
  const rows: Row[] = [];
  let failed = false;
  const repoIndex = new Map<string, string>();
  if (cdnRepo) {
    const repoDir = path.join(path.resolve(cdnRepo), CDN_DIR);
    if (existsSync(repoDir) && statSync(repoDir).isDirectory()) {
      for (const f of readdirSync(repoDir)) repoIndex.set(f.toLowerCase(), f);
    }
  }
  const outDir = path.resolve(OUT_CRYPTO);
  const symbols = [...new Set(batch.rows.map((r) => r.symbol.toLowerCase()))];
  if (apply && !failed) mkdirSync(outDir, { recursive: true });

  for (const stem of symbols) {
    const symbol = batch.rows.find((r) => r.symbol.toLowerCase() === stem)!.symbol;
    const pngSrc = path.join(batch.dir, "logos", `${stem}.png`);
    const svgSrc = path.join(batch.dir, "logos", `${stem}.svg`);
    const hasSvg = existsSync(svgSrc) && statSync(svgSrc).isFile();
    const names = [`${symbol}.png`, ...(hasSvg ? [`${symbol}.svg`] : [])];
    const inRepo = names.filter((n) => repoIndex.has(n.toLowerCase()));
    if (cdnRepo && inRepo.length === names.length) {
      rows.push({ token: symbol, step: "logo", status: "skipped", detail: `already exists in CDN repo: ${inRepo.map((n) => `${CDN_DIR}/${repoIndex.get(n.toLowerCase())}`).join(", ")}` });
      continue;
    }
    if (cdnRepo && inRepo.length > 0) {
      failed = true;
      rows.push({ token: symbol, step: "logo", status: "failed", detail: `conflict: CDN repo has partial files for ${symbol}; fix manually` });
      continue;
    }
    const destPng = path.join(outDir, `${symbol}.png`);
    const destSvg = path.join(outDir, `${symbol}.svg`);
    const pngData = readFileSync(pngSrc);
    const plans: Array<{ dest: string; data: Buffer; label: string }> = [{ dest: destPng, data: pngData, label: "png" }];
    if (hasSvg) plans.push({ dest: destSvg, data: readFileSync(svgSrc), label: "svg" });

    const toWrite: typeof plans = [];
    for (const p of plans) {
      if (existsSync(p.dest) && !readFileSync(p.dest).equals(p.data)) {
        failed = true;
        rows.push({ token: symbol, step: "logo", status: "failed", detail: `${p.dest} exists with different content; not overwriting` });
        toWrite.length = 0;
        break;
      }
      if (!existsSync(p.dest)) toWrite.push(p);
    }
    if (rows.some((r) => r.token === symbol && r.step === "logo")) continue;

    if (!toWrite.length) {
      rows.push({ token: symbol, step: "logo", status: "skipped", detail: `identical files already in ${outDir}` });
      continue;
    }
    const paths = toWrite.map((p) => p.dest).join(", ");
    if (!apply) {
      log.push(`[dry-run] logo ${symbol}: would write ${paths}`);
      rows.push({ token: symbol, step: "logo", status: "would-create", detail: paths });
      continue;
    }
    if (failed) {
      rows.push({ token: symbol, step: "logo", status: "would-create", detail: `${paths} [not written: batch has failures]` });
      continue;
    }
    for (const p of toWrite) {
      writeFileSync(p.dest, p.data, { flag: "wx" });
      log.push(`wrote ${p.dest}`);
    }
    rows.push({ token: symbol, step: "logo", status: "created", detail: paths });
  }
  return { rows, failed };
}

export function formatTable(rows: Row[]): string {
  const head: Row = { token: "TOKEN", step: "STEP", status: "STATUS", detail: "DETAIL" };
  const all = [head, ...rows];
  const w = {
    token: Math.max(...all.map((r) => r.token.length)),
    step: Math.max(...all.map((r) => r.step.length)),
    status: Math.max(...all.map((r) => r.status.length)),
  };
  const pad = (s: string, n: number) => s.padEnd(n);
  const lines: string[] = [];
  for (const r of all) {
    const [first, ...rest] = r.detail.split("\n");
    const prefix = `${pad(r.token, w.token)}  ${pad(r.step, w.step)}  ${pad(r.status, w.status)}  `;
    lines.push(prefix + (first ?? ""));
    for (const l of rest) lines.push(" ".repeat(prefix.length) + l);
  }
  return lines.join("\n");
}

export async function runListing(argv: string[], env: NodeJS.ProcessEnv, io: { out: (s: string) => void; err: (s: string) => void }): Promise<number> {
  const apply = argv.includes("--apply");
  const folder = argv.find((a) => a !== "--apply");
  if (!folder) {
    io.err("usage: npx tsx listing.ts <batch-folder> [--apply]");
    return 2;
  }

  const { batch, errors } = validateBatchFolder(folder);
  if (errors.length) {
    io.err("batch validation failed; nothing sent:");
    for (const e of errors) io.err(`  - ${e}`);
    return 1;
  }
  if (!batch) return 1;

  const curEnv = readAdminEnv(env, []);
  const mktEnv = readAdminEnv(env);
  const envErrors = [...new Set([...curEnv.errors, ...mktEnv.errors])];
  const secrets = [...new Set([...(curEnv.secrets ?? []), ...(mktEnv.secrets ?? [])])];
  const write = (t: string) => io.out(redact(t, secrets));
  const writeErr = (t: string) => io.err(redact(t, secrets));
  if (envErrors.length) {
    writeErr("environment invalid; nothing sent:");
    for (const m of envErrors) writeErr(`  - ${m}`);
    return 1;
  }
  const admin = curEnv.admin!;
  const cdnRepo = env.CDN_REPO?.trim() || undefined;
  const log: string[] = [];

  write(`mode: ${apply ? "APPLY" : "dry-run"}  batch: ${batch.dir}  rows: ${batch.rows.length}  currencies: ${batch.currencies.length}  markets: ${batch.markets.length}`);

  const logo = runLogoStep(batch, apply, cdnRepo, log);
  for (const l of log) write(l);
  log.length = 0;

  let rows: Row[] = [...logo.rows];
  let failed = logo.failed;

  try {
    const cur = await runCurrencyStep(batch.currencies, admin, apply && !failed, secrets, (s) => log.push(s));
    for (const l of log) write(l);
    log.length = 0;
    rows.push(...cur.rows);
    failed = failed || cur.failed;
  } catch (e) {
    if (e instanceof StepAbort) {
      writeErr(`currency step aborted: ${(e as Error).message}`);
      return 1;
    }
    throw e;
  }

  try {
    const mkt = await runMarketStep(batch.markets, admin, apply && !failed, secrets, (s) => log.push(s));
    for (const l of log) write(l);
    rows.push(...mkt.rows);
    failed = failed || mkt.failed;
  } catch (e) {
    if (e instanceof StepAbort) {
      writeErr(`market step aborted: ${(e as Error).message}`);
      return 1;
    }
    throw e;
  }

  write("");
  write(formatTable(rows));
  const count = (s: Row["status"]) => rows.filter((r) => r.status === s).length;
  write(`\nsummary: created=${count("created")} would-create=${count("would-create")} skipped=${count("skipped")} failed=${count("failed")}`);
  return failed ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runListing(process.argv.slice(2), process.env, { out: console.log, err: console.error }).then((c) => process.exit(c));
}
