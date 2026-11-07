#!/usr/bin/env node
/** Desk batch folder -> currency, logo, market. Dry-run by default; --apply to write. */
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  canonicalNetwork,
  EVM_NETWORKS,
  supportedNetwork,
} from "./networks.js";
import { validateSettings, type BatchSettings } from "./settings.js";
export type { BatchSettings } from "./settings.js";
import { fileURLToPath } from "node:url";
import { parse as parseCsv } from "csv-parse/sync";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { parse as parseYaml } from "yaml";
import {
  readAdminEnv,
  redact,
  runCurrencyStep,
  runLaunchStep,
  runMarketStep,
  type BatchCurrency,
  type BatchMarket,
  type Row,
} from "./http.js";
import { readPng } from "./png.js";
import { checkSvg } from "./svg.js";

export const PNG_SIZE = 256;
export const PNG_MAX_BYTES = 150 * 1024;
const SYMBOL_RE = /^[a-z0-9_]+$/;
const REQUIRED_COLUMNS = [
  "symbol",
  "name",
  "network",
  "contract_address",
  "decimals",
  "ucid",
  "fa_name",
  "fa_symbol",
  "quote",
] as const;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OUT_CRYPTO = path.join("out", "crypto");
const CDN_DIR = "crypto";

type CsvRow = Record<(typeof REQUIRED_COLUMNS)[number], string> &
  Record<string, string>;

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
  display_precision?: number;
  scale?: number;
  binance_symbol?: string;
};

export type LoadedBatch = {
  dir: string;
  rows: DeskRow[];
  settings: BatchSettings;
  currencies: BatchCurrency[];
  markets: BatchMarket[];
  logos: Map<string, { png: Buffer; svg?: Buffer }>;
};

function toChecksumAddress(address: string): string {
  const hex = address.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) return address.trim();
  const hash = Buffer.from(keccak_256(new TextEncoder().encode(hex))).toString(
    "hex",
  );
  let out = "0x";
  for (let i = 0; i < hex.length; i++) {
    const c = hex[i] ?? "";
    out += Number.parseInt(hash[i] ?? "0", 16) >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

/** EIP-55: all-lower or all-upper hex is unchecksummed and valid; mixed case must match the checksum. */
export function evmAddressError(address: string): string | undefined {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address))
    return "EVM address must be 0x followed by 40 hex digits";
  const hex = address.slice(2);
  if (hex === hex.toLowerCase() || hex === hex.toUpperCase()) return undefined;
  if (address !== toChecksumAddress(address))
    return "EVM address has an invalid EIP-55 checksum";
  return undefined;
}

function isEvm(network: string, _address: string): boolean {
  return EVM_NETWORKS.has(canonicalNetwork(network));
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
  if (zeros === s.length) return new Uint8Array(zeros);
  const decoded = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++)
    decoded[decoded.length - 1 - i] = bytes[i] ?? 0;
  return decoded;
}

export function validateContract(
  network: string,
  address: string,
): string | undefined {
  const net = canonicalNetwork(network);
  if (isEvm(network, address)) return evmAddressError(address);
  if (net === "tron") {
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address))
      return "TRON address must be 34 chars starting with T";
    const raw = decodeBase58(address);
    if (!raw || raw.length !== 25 || raw[0] !== 0x41)
      return "invalid TRON base58check address";
    const data = Buffer.from(raw);
    const hash = createHash("sha256")
      .update(createHash("sha256").update(data.subarray(0, 21)).digest())
      .digest();
    if (!data.subarray(21).equals(hash.subarray(0, 4)))
      return "invalid TRON Base58Check checksum";
    return undefined;
  }
  if (net === "solana") {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))
      return "Solana address must be base58 (32–44 chars)";
    if (decodeBase58(address)?.length !== 32)
      return "Solana address must decode to exactly 32 bytes";
    return undefined;
  }
  return `unsupported network ${network}; configure an explicit validator first`;
}

function parseInteger(
  raw: string,
  min: number,
  max: number,
  label: string,
): { value?: number; error?: string } {
  if (!/^-?\d+$/.test(raw.trim()))
    return { error: `${label} must be an integer` };
  const n = Number(raw);
  if (n < min || n > max) return { error: `${label} must be ${min}..${max}` };
  return { value: n };
}

/** Validate batch folder contents. Returns all errors; no network I/O. */
function loadBatchFolder(folder: string): {
  batch?: LoadedBatch;
  errors: string[];
} {
  const errors: string[] = [];
  const abs = path.resolve(folder);
  if (!existsSync(abs) || !statSync(abs).isDirectory())
    return { errors: [`batch folder ${abs} is not a directory`] };

  let settingsRaw: unknown;
  try {
    settingsRaw = parseYaml(
      readFileSync(path.join(abs, "settings.yaml"), "utf8"),
    );
  } catch (e) {
    return { errors: [`settings.yaml: ${(e as Error).message}`] };
  }
  const checkedSettings = validateSettings(settingsRaw);
  errors.push(...checkedSettings.errors);

  let csvText: string;
  try {
    csvText = readFileSync(path.join(abs, "tokens.csv"), "utf8");
  } catch (e) {
    return { errors: [...errors, `tokens.csv: ${(e as Error).message}`] };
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
      on_record: (
        record: Record<string, string>,
        context: { lines: number },
      ) => {
        lineNums.push(context.lines);
        return record;
      },
    }) as Record<string, string>[];
  } catch (e) {
    return { errors: [...errors, `tokens.csv: ${(e as Error).message}`] };
  }
  const seenCol = new Set<string>();
  for (const name of header) {
    if (seenCol.has(name)) errors.push(`tokens.csv: duplicate column ${name}`);
    seenCol.add(name);
    if (
      !REQUIRED_COLUMNS.includes(name as (typeof REQUIRED_COLUMNS)[number]) &&
      name !== "display_precision" &&
      name !== "scale" &&
      name !== "binance_symbol"
    ) {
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
  const logos = new Map<string, { png: Buffer; svg?: Buffer }>();

  for (let i = 0; i < records.length; i++) {
    const errorsBeforeRow = errors.length;
    const raw = records[i]! as CsvRow;
    const line = lineNums[i] ?? i + 2;
    const at = (col: string, msg: string) =>
      errors.push(`tokens.csv row ${line} column ${col}: ${msg}`);

    const symRaw = raw.symbol ?? "";
    const stem = symRaw.trim().toLowerCase();
    if (!symRaw.trim()) at("symbol", "must not be empty");
    else if (stem.length > 255 || !SYMBOL_RE.test(stem))
      at("symbol", "symbol must match ^[a-z0-9_]+$ after lowercasing");

    const name = raw.name ?? "";
    if (
      !name.trim() ||
      name.length > 255 ||
      /[\r\n]/.test(name) ||
      name !== name.trim()
    )
      at("name", "must be one trimmed line of at most 255 characters");

    const network = raw.network ?? "";
    if (!network.trim()) at("network", "must not be empty");
    else if (!supportedNetwork(network))
      at(
        "network",
        "unsupported network; configure an explicit validator first",
      );

    const contract = raw.contract_address ?? "";
    if (!contract.trim())
      at("contract_address", "blank contract_address is not allowed");
    else if (network.trim()) {
      const ce = validateContract(network, contract.trim());
      if (ce) at("contract_address", ce);
    }

    const dec = parseInteger(raw.decimals ?? "", 0, 36, "decimals");
    if (dec.error) at("decimals", dec.error);

    const ucid = parseInteger(raw.ucid ?? "", 1, 2147483647, "ucid");
    if (ucid.error) at("ucid", ucid.error);

    for (const field of ["fa_name", "fa_symbol"] as const) {
      const value = raw[field] ?? "";
      if (!value.trim() || value.length > 255 || /[\r\n]/.test(value))
        at(field, "must be one non-empty line of at most 255 characters");
    }

    const quote = raw.quote ?? "";
    if (
      !quote.trim() ||
      quote.length > 255 ||
      !SYMBOL_RE.test(quote.trim().toLowerCase()) ||
      /^\d+$/.test(quote.trim())
    )
      at("quote", "must be a non-empty currency symbol");

    const overrides: {
      display_precision?: number;
      scale?: number;
      binance_symbol?: string;
    } = {};
    for (const key of ["display_precision", "scale"] as const) {
      if (raw[key]?.trim()) {
        const parsed = parseInteger(raw[key], -2147483648, 2147483647, key);
        if (parsed.error) at(key, parsed.error);
        else overrides[key] = parsed.value;
      }
    }
    if (raw.binance_symbol?.trim()) {
      if (!/^[A-Za-z0-9_]{1,255}$/.test(raw.binance_symbol.trim()))
        at("binance_symbol", "invalid symbol");
      else overrides.binance_symbol = raw.binance_symbol.trim();
    }

    if (stem && network.trim()) {
      const pair = `${stem}\n${canonicalNetwork(network)}`;
      const prev = pairSeen.get(pair);
      if (prev !== undefined)
        at(
          "network",
          `duplicate symbol ${symRaw} and network ${network} (also row ${prev})`,
        );
      else pairSeen.set(pair, line);
    }
    // EVM contracts compare case-insensitively; Solana/TRON stay case-sensitive.
    const evmRow = isEvm(network, contract.trim());
    const sig = REQUIRED_COLUMNS.map((c) =>
      c === "contract_address" && evmRow
        ? contract.trim().toLowerCase()
        : (raw[c] ?? ""),
    ).join("\t");
    if (rowSig.has(sig))
      at("symbol", "duplicate row (identical to an earlier row)");
    else rowSig.add(sig);

    if (stem && errors.length === errorsBeforeRow) {
      const row: DeskRow = {
        line,
        symbol: symRaw.trim(),
        name: name.trim(),
        network: canonicalNetwork(network),
        contract_address: contract.trim(),
        decimals: dec.value!,
        ucid: ucid.value!,
        fa_name: raw.fa_name.trim(),
        fa_symbol: raw.fa_symbol.trim(),
        quote: quote.trim(),
        ...overrides,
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
        [
          "display_precision",
          first.display_precision ??
            checkedSettings.settings!.currency.display_precision,
          row.display_precision ??
            checkedSettings.settings!.currency.display_precision,
        ],
        [
          "scale",
          first.scale ?? checkedSettings.settings!.currency.scale,
          row.scale ?? checkedSettings.settings!.currency.scale,
        ],
        [
          "binance_symbol",
          first.binance_symbol ?? "",
          row.binance_symbol ?? "",
        ],
      ] as const) {
        if (a !== b)
          errors.push(
            `tokens.csv row ${row.line} column ${field}: conflicts with row ${first.line} for symbol ${first.symbol}`,
          );
      }
    }
    const pngPath = path.join(abs, "logos", `${stem}.png`);
    if (!existsSync(pngPath) || !statSync(pngPath).isFile()) {
      errors.push(
        `logos/${stem}.png: missing for symbol ${first.symbol} (tokens.csv row ${first.line})`,
      );
      continue;
    }
    const pngBytes = readFileSync(pngPath);
    const asset: { png: Buffer; svg?: Buffer } = { png: pngBytes };
    logos.set(stem, asset);
    try {
      const info = readPng(pngBytes);
      if (info.width !== PNG_SIZE || info.height !== PNG_SIZE)
        errors.push(
          `logos/${stem}.png: ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE} (row ${first.line})`,
        );
    } catch (e) {
      errors.push(
        `logos/${stem}.png: ${(e as Error).message} (row ${first.line})`,
      );
    }
    if (pngBytes.length >= PNG_MAX_BYTES)
      errors.push(
        `logos/${stem}.png: ${pngBytes.length} bytes, must be under ${PNG_MAX_BYTES} (row ${first.line})`,
      );
    const svgPath = path.join(abs, "logos", `${stem}.svg`);
    if (existsSync(svgPath) && statSync(svgPath).isFile()) {
      asset.svg = readFileSync(svgPath);
      for (const msg of checkSvg(asset.svg.toString("utf8")).errors)
        errors.push(`logos/${stem}.svg: ${msg} (row ${first.line})`);
    }
  }

  if (errors.length || !checkedSettings.settings) return { errors };
  const settings = checkedSettings.settings;

  const currencies: BatchCurrency[] = [];
  const markets: BatchMarket[] = [];
  for (const group of symGroups.values()) {
    const first = group[0]!;
    currencies.push({
      symbol: first.symbol,
      name: first.name,
      ucid: first.ucid,
      display_precision:
        first.display_precision ?? settings.currency.display_precision,
      scale: first.scale ?? settings.currency.scale,
      binance_symbol: first.binance_symbol ?? "",
    });
    for (const row of group) {
      markets.push({
        base_currency: first.symbol,
        quote_currency: row.quote,
        contract_address: row.contract_address,
        network: row.network,
        decimals: row.decimals,
        status: settings.market.status,
        side: settings.market.side,
        is_prelaunch: settings.market.is_prelaunch ?? true,
        default_slippage_pct: settings.market.default_slippage_pct,
      });
    }
  }

  return {
    batch: { dir: abs, rows: deskRows, settings, currencies, markets, logos },
    errors: [],
  };
}

/** Local validation never sends requests and converts filesystem errors to diagnostics. */
export function validateBatchFolder(folder: string): {
  batch?: LoadedBatch;
  errors: string[];
} {
  try {
    return loadBatchFolder(folder);
  } catch (e) {
    return { errors: [`batch filesystem error: ${(e as Error).message}`] };
  }
}

function runLogoStep(
  batch: LoadedBatch,
  apply: boolean,
  cdnRepo: string | undefined,
  log: (s: string) => void,
  blocked = false,
  outputDir = OUT_CRYPTO,
): { rows: Row[]; failed: boolean } {
  const rows: Row[] = [];
  let failed = blocked; // an earlier step failed: report what would be written, write nothing
  const repoIndex = new Map<string, string>();
  if (cdnRepo) {
    const repoDir = path.join(path.resolve(cdnRepo), CDN_DIR);
    if (!existsSync(repoDir) || !statSync(repoDir).isDirectory())
      return {
        rows: [
          {
            token: "*",
            step: "logo",
            status: "failed",
            detail: `CDN_REPO/crypto is not a directory: ${repoDir}`,
          },
        ],
        failed: true,
      };
    if (existsSync(repoDir) && statSync(repoDir).isDirectory()) {
      for (const f of readdirSync(repoDir)) {
        if (!statSync(path.join(repoDir, f)).isFile()) continue;
        if (repoIndex.has(f.toLowerCase()))
          return {
            rows: [
              {
                token: "*",
                step: "logo",
                status: "failed",
                detail: `ambiguous CDN filename: ${f}`,
              },
            ],
            failed: true,
          };
        repoIndex.set(f.toLowerCase(), f);
      }
    }
  }
  const outDir = path.resolve(outputDir);
  let ancestor = outDir;
  while (!existsSync(ancestor)) ancestor = path.dirname(ancestor);
  if (!statSync(ancestor).isDirectory())
    return {
      rows: [
        {
          token: "*",
          step: "logo",
          status: "failed",
          detail: `output path ancestor is not a directory: ${ancestor}`,
        },
      ],
      failed: true,
    };
  try {
    accessSync(ancestor, constants.W_OK);
  } catch {
    return {
      rows: [
        {
          token: "*",
          step: "logo",
          status: "failed",
          detail: `output directory is not writable: ${ancestor}`,
        },
      ],
      failed: true,
    };
  }
  const symbols = [...new Set(batch.rows.map((r) => r.symbol.toLowerCase()))];
  if (apply && !failed) mkdirSync(outDir, { recursive: true });

  for (const stem of symbols) {
    const symbol = batch.rows.find(
      (r) => r.symbol.toLowerCase() === stem,
    )!.symbol;
    const asset = batch.logos.get(stem)!;
    const hasSvg = asset.svg !== undefined;
    const names = [`${stem}.png`, ...(hasSvg ? [`${stem}.svg`] : [])];
    const inRepo = names.filter((n) => repoIndex.has(n));
    if (
      cdnRepo &&
      inRepo.some(
        (name) =>
          !readFileSync(
            path.join(path.resolve(cdnRepo), CDN_DIR, repoIndex.get(name)!),
          ).equals(name.endsWith(".png") ? asset.png : asset.svg!),
      )
    ) {
      failed = true;
      rows.push({
        token: symbol,
        step: "logo",
        status: "failed",
        detail: "CDN repo logo differs from batch; review manually",
      });
      continue;
    }
    if (cdnRepo && inRepo.length === names.length) {
      rows.push({
        token: symbol,
        step: "logo",
        status: "skipped",
        detail: `already exists in CDN repo: ${inRepo.map((n) => `${CDN_DIR}/${repoIndex.get(n)}`).join(", ")}`,
      });
      continue;
    }
    if (cdnRepo && inRepo.length > 0) {
      failed = true;
      rows.push({
        token: symbol,
        step: "logo",
        status: "failed",
        detail: `conflict: CDN repo has partial files for ${symbol}; fix manually`,
      });
      continue;
    }
    const destPng = path.join(outDir, `${stem}.png`);
    const destSvg = path.join(outDir, `${stem}.svg`);
    const pngData = asset.png;
    const plans: Array<{ dest: string; data: Buffer; label: string }> = [
      { dest: destPng, data: pngData, label: "png" },
    ];
    if (hasSvg) plans.push({ dest: destSvg, data: asset.svg!, label: "svg" });

    const toWrite: typeof plans = [];
    for (const p of plans) {
      if (existsSync(p.dest) && !readFileSync(p.dest).equals(p.data)) {
        failed = true;
        rows.push({
          token: symbol,
          step: "logo",
          status: "failed",
          detail: `${p.dest} exists with different content; not overwriting`,
        });
        toWrite.length = 0;
        break;
      }
      if (!existsSync(p.dest)) toWrite.push(p);
    }
    if (rows.some((r) => r.token === symbol && r.step === "logo")) continue;

    if (!toWrite.length) {
      rows.push({
        token: symbol,
        step: "logo",
        status: "skipped",
        detail: `identical files already in ${outDir}`,
      });
      continue;
    }
    const paths = toWrite.map((p) => p.dest).join(", ");
    if (!apply) {
      log(`[dry-run] logo ${symbol}: would write ${paths}`);
      rows.push({
        token: symbol,
        step: "logo",
        status: "would-create",
        detail: paths,
      });
      continue;
    }
    if (failed) {
      rows.push({
        token: symbol,
        step: "logo",
        status: "would-create",
        detail: `${paths} [not written: batch has failures]`,
      });
      continue;
    }
    const written: string[] = [];
    try {
      for (const p of toWrite) {
        writeFileSync(p.dest, p.data, { flag: "wx" });
        written.push(p.dest);
        log(`wrote ${p.dest}`);
      }
      rows.push({
        token: symbol,
        step: "logo",
        status: "created",
        detail: paths,
      });
    } catch (e) {
      failed = true;
      rows.push({
        token: symbol,
        step: "logo",
        status: "failed",
        detail: `file write failed: ${(e as Error).message}; completed files: ${written.join(", ") || "none"}`,
      });
    }
  }
  return { rows, failed };
}

export function formatTable(rows: Row[]): string {
  const head = {
    token: "TOKEN",
    step: "STEP",
    status: "STATUS",
    detail: "DETAIL",
  };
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

type CliOptions = {
  folder: string;
  apply: boolean;
  exclude: Set<string>;
  outputDir: string;
  report?: string;
};
const USAGE =
  "usage: npx tsx listing.ts <batch-folder> [--apply] [--exclude BLESS,SKR] [--output-dir out/crypto] [--report report.json]";

function parseArgs(argv: string[]): CliOptions {
  let folder = "",
    apply = false,
    outputDir = OUT_CRYPTO,
    report: string | undefined;
  const exclude = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    const [flag, ...inline] = arg.split("=");
    if (["--exclude", "--output-dir", "--report"].includes(flag!)) {
      const value = inline.length ? inline.join("=") : argv[++i];
      if (!value || value.startsWith("--"))
        throw new Error(`${flag} requires a value`);
      if (flag === "--exclude") {
        for (const symbol of value.split(",")) {
          if (!SYMBOL_RE.test(symbol.trim().toLowerCase()))
            throw new Error(`invalid excluded symbol: ${symbol}`);
          exclude.add(symbol.trim().toLowerCase());
        }
      } else if (flag === "--output-dir") outputDir = value;
      else report = value;
    } else if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
    else if (folder) throw new Error("only one batch folder is allowed");
    else folder = arg;
  }
  if (!folder) throw new Error("batch folder is required");
  return { folder, apply, exclude, outputDir, report };
}

export async function runListing(
  argv: string[],
  env: NodeJS.ProcessEnv,
  io: { out: (s: string) => void; err: (s: string) => void },
): Promise<number> {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) {
    io.out(USAGE);
    return 0;
  }
  // Register secrets before any diagnostic, including argument/filesystem errors.
  const credentials = readAdminEnv(env);
  const secrets = credentials.secrets;
  const write = (s: string) => io.out(redact(s, secrets));
  const writeErr = (s: string) => io.err(redact(s, secrets));
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (e) {
    writeErr(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }

  const loaded = validateBatchFolder(options.folder);
  if (loaded.errors.length || !loaded.batch) {
    writeErr("batch validation failed; nothing sent:");
    for (const error of loaded.errors) writeErr(`  - ${error}`);
    return 1;
  }
  const batch = loaded.batch;
  const known = new Set(batch.rows.map((r) => r.symbol.toLowerCase()));
  for (const symbol of options.exclude) {
    if (!known.has(symbol)) {
      writeErr(`excluded symbol not found in batch: ${symbol}`);
      return 2;
    }
  }
  if (options.exclude.size) {
    batch.rows = batch.rows.filter(
      (r) => !options.exclude.has(r.symbol.toLowerCase()),
    );
    batch.currencies = batch.currencies.filter(
      (c) => !options.exclude.has(c.symbol.toLowerCase()),
    );
    batch.markets = batch.markets.filter(
      (m) => !options.exclude.has(m.base_currency.toLowerCase()),
    );
    write(`explicitly excluded: ${[...options.exclude].join(", ")}`);
  }
  if (!batch.rows.length) {
    writeErr("no rows remain after exclusions");
    return 2;
  }
  if (credentials.errors.length || !credentials.admin) {
    writeErr("environment invalid; nothing sent:");
    for (const error of credentials.errors) writeErr(`  - ${error}`);
    return 1;
  }
  if (options.report) {
    const reportPath = path.resolve(options.report);
    if (
      existsSync(reportPath) ||
      !existsSync(path.dirname(reportPath)) ||
      !statSync(path.dirname(reportPath)).isDirectory()
    ) {
      writeErr(
        "report must be a new file in an existing directory; nothing sent",
      );
      return 2;
    }
  }
  const admin = credentials.admin;
  const cdnRepo = env.CDN_REPO?.trim() || undefined;
  write(
    `mode: ${options.apply ? "APPLY" : "dry-run"}  batch: ${batch.dir}  rows: ${batch.rows.length}  currencies: ${batch.currencies.length}  markets: ${batch.markets.length}`,
  );
  write("preflight: checking every step with writes disabled");

  const pass = async (
    apply: boolean,
  ): Promise<{ rows: Row[]; failed: boolean }> => {
    const rows: Row[] = [];
    let failed = false;
    let currentStep = "currency";
    try {
      const cur = await runCurrencyStep(
        batch.currencies,
        admin,
        apply,
        secrets,
        write,
      );
      rows.push(...cur.rows);
      failed ||= cur.failed;
      currentStep = "launch";
      const launch = await runLaunchStep(
        batch.currencies,
        cur.rows,
        admin,
        apply && !failed,
        secrets,
        write,
      );
      rows.push(...launch.rows);
      failed ||= launch.failed;
      currentStep = "logo";
      const logo = runLogoStep(
        batch,
        apply,
        cdnRepo,
        write,
        failed,
        options.outputDir,
      );
      rows.push(...logo.rows);
      failed ||= logo.failed;
      currentStep = "market";
      const market = await runMarketStep(
        batch.markets,
        admin,
        apply && !failed,
        secrets,
        write,
        launch.launched,
      );
      rows.push(...market.rows);
      failed ||= market.failed;
    } catch (e) {
      failed = true;
      const detail = `${currentStep} step aborted: ${(e as Error).message}`;
      writeErr(detail);
      rows.push({ token: "*", step: currentStep, status: "failed", detail });
    }
    return { rows, failed };
  };

  let result = await pass(false);
  let phase = "preflight";
  if (options.apply && !result.failed) {
    write(
      "preflight passed; applying changes (completed writes are not rolled back on a later failure)",
    );
    phase = "apply";
    result = await pass(true);
  } else if (options.apply)
    writeErr(
      "preflight failed; no POST requests or logo writes were performed",
    );
  write("");
  write(formatTable(result.rows));
  const count = (status: Row["status"]) =>
    result.rows.filter((r) => r.status === status).length;
  const counts = {
    created: count("created"),
    wouldCreate: count("would-create"),
    skipped: count("skipped"),
    failed: count("failed"),
    unknown: count("failed-unknown"),
  };
  write(
    `\nsummary: created=${counts.created} would-create=${counts.wouldCreate} skipped=${counts.skipped} failed=${counts.failed} unknown=${counts.unknown}`,
  );
  if (options.report) {
    try {
      const reportPath = path.resolve(options.report);
      // Exclusive creation prevents an accidental report path from overwriting input or an earlier audit.
      writeFileSync(
        reportPath,
        redact(
          JSON.stringify(
            {
              version: 1,
              timestamp: new Date().toISOString(),
              phase,
              mode: options.apply ? "apply" : "dry-run",
              batch: batch.dir,
              excluded: [...options.exclude],
              failed: result.failed,
              counts,
              rows: result.rows,
              referenceMetadata: batch.rows.map(
                ({ symbol, network, decimals, fa_name, fa_symbol }) => ({
                  symbol,
                  network,
                  decimals,
                  fa_name,
                  fa_symbol,
                }),
              ),
            },
            null,
            2,
          ),
          secrets,
        ) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      write(`report: ${reportPath}`);
    } catch (e) {
      writeErr(`could not save report: ${(e as Error).message}`);
      return 1;
    }
  }
  return result.failed ? 1 : 0;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runListing(process.argv.slice(2), process.env, {
    out: console.log,
    err: console.error,
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      console.error(
        "unexpected CLI failure; inspect the admin before retrying",
      );
      process.exitCode = 1;
    });
}
