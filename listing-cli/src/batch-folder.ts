// A batch folder (tokens.csv + settings.yaml + logos/) becomes the same manifest the
// currency, market and logo steps already run. Field rules are the manifest zod schemas.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { alphaNetworkForDesk, loadAlphaConfig, type AlphaConfig } from "./alpha-config.js";
import {
  currencySymbolSchema,
  FaTranslationSchema,
  INT32,
  linkDecimalsSchema,
  ManifestError,
  networkRef,
  parseManifest,
  requiredText,
  SMALLINT,
  slippageSchema,
  SYMBOL_RE,
  text255,
  type LoadedManifest,
  type Manifest,
} from "./manifest.js";
import { PNG_MAX_BYTES, PNG_SIZE } from "./steps/logo.js";
import { readPng } from "./png.js";
import { checkSvg } from "./svg.js";

/** Desk export settings.yaml: currency defaults and optional market slippage / prelaunch only. */
export const SettingsSchema = z.strictObject({
  currency: z.strictObject({
    display_precision: SMALLINT,
    scale: SMALLINT,
  }),
  market: z
    .strictObject({
      status: z.enum(["available", "unavailable", "delisted"]).optional(),
      side: z.enum(["both", "buy_only", "sell_only", "closed"]).optional(),
      is_prelaunch: z.boolean().optional(),
      default_slippage_pct: slippageSchema.optional(),
    })
    .optional(),
});
export type BatchSettings = z.infer<typeof SettingsSchema>;

const REQUIRED_COLUMNS = ["symbol", "name", "network", "contract_address", "decimals", "ucid", "fa_name", "fa_symbol", "quote"] as const;

/** CSV columns that override currency defaults on the row. */
const CURRENCY_COLUMNS = ["display_precision", "scale", "binance_symbol"] as const;
const OPTIONAL_COLUMNS = new Set<string>([...CURRENCY_COLUMNS]);

const CURRENCY_AGREE = ["name", "ucid", "display_precision", "scale", "fa_name", "fa_symbol", "binance_symbol", "symbol"] as const;

type ParsedRow = {
  line: number;
  raw: Record<string, string>;
  symbol?: string;
  name?: string;
  network?: string;
  contract?: string;
  decimals?: number;
  ucid?: number;
  faName?: string;
  faSymbol?: string;
  quote?: string;
  currency: Record<string, unknown>;
};

function issueText(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");
}

function checkSchema(schema: z.ZodType, value: unknown): string | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? undefined : issueText(parsed.error);
}

/** CSV cells are strings. Integers must be written as integers; the numeric rule is the zod schema. */
function parseInteger(raw: string, schema: z.ZodType<number>): { value?: number; error?: string } {
  if (!/^-?\d+$/.test(raw)) {
    const probe = schema.safeParse(1.5);
    return { error: probe.success ? "must be an integer" : issueText(probe.error) };
  }
  const parsed = schema.safeParse(Number(raw));
  return parsed.success ? { value: parsed.data } : { error: issueText(parsed.error) };
}

function cell(raw: Record<string, string>, column: string): string | undefined {
  if (!Object.hasOwn(raw, column)) return undefined;
  const value = raw[column] ?? "";
  return value === "" ? undefined : value;
}

export type LoadBatchFolderOptions = {
  /** Load config/alpha.yaml and build markets[] (market step only). Currency and logo omit this. */
  requireAlphaConfig?: boolean;
};

export function loadBatchFolder(folder: string, options: LoadBatchFolderOptions = {}): LoadedManifest {
  const requireAlpha = options.requireAlphaConfig ?? false;
  const abs = path.resolve(folder);
  const errors: string[] = [];
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new ManifestError([`batch folder ${abs} is not a directory`]);
  }
  let alphaConfig: AlphaConfig | undefined;
  if (requireAlpha) {
    const alpha = loadAlphaConfig();
    if (alpha.errors.length) throw new ManifestError(alpha.errors);
    alphaConfig = alpha.config;
  }
  const settingsPath = path.join(abs, "settings.yaml");
  const csvPath = path.join(abs, "tokens.csv");
  const settings = readSettings(settingsPath, errors);
  const rows = readCsv(csvPath, errors);
  if (!settings || !rows) throw new ManifestError(errors);

  const parsed = rows.map((row) => parseRow(row, errors));
  const groups = groupRows(parsed, errors);
  checkLogos(abs, groups, errors);
  if (errors.length) throw new ManifestError(errors);

  const manifest = buildManifest(abs, path.basename(abs), settings, alphaConfig, groups, errors, requireAlpha);
  if (errors.length || !manifest) throw new ManifestError(errors);
  return { file: abs, dir: abs, manifest };
}

function readSettings(file: string, errors: string[]): BatchSettings | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    errors.push(`settings.yaml: cannot read ${file}: ${(e as Error).message}`);
    return undefined;
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    errors.push(`settings.yaml: cannot parse: ${(e as Error).message}`);
    return undefined;
  }
  const parsed = SettingsSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) errors.push(`settings.yaml: ${issue.path.length ? issue.path.join(".") + ": " : ""}${issue.message}`);
    return undefined;
  }
  return parsed.data;
}

type CsvRow = { line: number; raw: Record<string, string> };

function readCsv(file: string, errors: string[]): CsvRow[] | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    errors.push(`tokens.csv: cannot read ${file}: ${(e as Error).message}`);
    return undefined;
  }
  let header: string[] = [];
  const lines: number[] = [];
  let records: Record<string, string>[];
  try {
    records = parseCsv(text, {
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
        lines.push(context.lines);
        return record;
      },
    }) as Record<string, string>[];
  } catch (e) {
    errors.push(`tokens.csv: ${(e as Error).message}`);
    return undefined;
  }
  if (!header.length) {
    errors.push("tokens.csv: header row is required");
    return undefined;
  }
  const seen = new Set<string>();
  for (const name of header) {
    if (seen.has(name)) errors.push(`tokens.csv: duplicate column ${name}`);
    seen.add(name);
    if (!REQUIRED_COLUMNS.includes(name as (typeof REQUIRED_COLUMNS)[number]) && !OPTIONAL_COLUMNS.has(name)) {
      errors.push(`tokens.csv: unknown column ${name}`);
    }
  }
  for (const name of REQUIRED_COLUMNS) {
    if (!seen.has(name)) errors.push(`tokens.csv: missing column ${name}`);
  }
  if (!records.length) errors.push("tokens.csv: no data rows");
  if (errors.some((e) => e.startsWith("tokens.csv: missing column") || e.startsWith("tokens.csv: duplicate column") || e.startsWith("tokens.csv: unknown column") || e === "tokens.csv: header row is required")) {
    return undefined;
  }
  return records.map((raw, i) => ({ line: lines[i] ?? i + 2, raw }));
}

function parseRow(row: CsvRow, errors: string[]): ParsedRow {
  const at = (column: string, message: string) => errors.push(`tokens.csv row ${row.line} column ${column}: ${message}`);
  const out: ParsedRow = { line: row.line, raw: row.raw, currency: {} };
  const rawSymbol = row.raw.symbol ?? "";
  const symbolError = checkSchema(requiredText, rawSymbol);
  if (symbolError) at("symbol", symbolError);
  else if (!SYMBOL_RE.test(rawSymbol.trim().toLowerCase())) at("symbol", "symbol must match ^[a-z0-9_]+$ after lowercasing");
  else out.symbol = rawSymbol;

  const nameError = checkSchema(requiredText, row.raw.name ?? "");
  if (nameError) at("name", nameError);
  else out.name = row.raw.name;

  const networkError = checkSchema(networkRef, row.raw.network ?? "");
  if (networkError) at("network", networkError);
  else out.network = row.raw.network;

  const contractRaw = row.raw.contract_address ?? "";
  if (/^\s*$/.test(contractRaw)) at("contract_address", "blank contract_address is not allowed (native coins are out of scope)");
  else {
    const contractError = checkSchema(text255, contractRaw);
    if (contractError) at("contract_address", contractError);
    else out.contract = contractRaw;
  }

  const decimals = parseInteger(row.raw.decimals ?? "", linkDecimalsSchema);
  if (decimals.error) at("decimals", decimals.error);
  else out.decimals = decimals.value;

  const ucid = parseInteger(row.raw.ucid ?? "", INT32);
  if (ucid.error) at("ucid", ucid.error);
  else out.ucid = ucid.value;

  const faNameError = checkSchema(FaTranslationSchema.shape.fa_name, row.raw.fa_name ?? "");
  if (faNameError) at("fa_name", faNameError);
  else out.faName = row.raw.fa_name;
  const faSymbolError = checkSchema(FaTranslationSchema.shape.fa_symbol, row.raw.fa_symbol ?? "");
  if (faSymbolError) at("fa_symbol", faSymbolError);
  else out.faSymbol = row.raw.fa_symbol;

  const quoteRaw = row.raw.quote ?? "";
  const quoteError = checkSchema(currencySymbolSchema, quoteRaw);
  if (quoteError) at("quote", quoteError);
  else out.quote = quoteRaw;

  readOverrides(row, out, at);
  return out;
}

function readOverrides(row: CsvRow, out: ParsedRow, at: (column: string, message: string) => void) {
  const take = (column: string) => cell(row.raw, column);
  for (const column of CURRENCY_COLUMNS) {
    const value = take(column);
    if (value === undefined) continue;
    if (column === "display_precision" || column === "scale") {
      const parsed = parseInteger(value, SMALLINT);
      if (parsed.error) at(column, parsed.error);
      else out.currency[column] = parsed.value;
    } else if (column === "binance_symbol") {
      const message = checkSchema(text255, value);
      if (message) at(column, message);
      else out.currency[column] = value;
    }
  }
}

type Group = { symbol: string; rows: ParsedRow[] };

function groupRows(rows: ParsedRow[], errors: string[]): Group[] {
  const groups = new Map<string, Group>();
  const pairSeen = new Map<string, number>();
  for (const row of rows) {
    if (!row.symbol) continue;
    const key = row.symbol.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { symbol: row.symbol, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
    if (row.network) {
      const pair = `${key}\n${row.network}`;
      const prev = pairSeen.get(pair);
      if (prev !== undefined) errors.push(`tokens.csv row ${row.line} column network: duplicate symbol ${row.symbol} and network ${row.network} (also row ${prev})`);
      else pairSeen.set(pair, row.line);
    }
  }
  for (const group of groups.values()) agree(group, errors);
  return [...groups.values()];
}

function agree(group: Group, errors: string[]) {
  const first = group.rows[0];
  if (!first) return;
  const same = (column: (typeof CURRENCY_AGREE)[number], left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  for (const row of group.rows.slice(1)) {
    if (row.symbol !== undefined && first.symbol !== undefined && row.symbol !== first.symbol) {
      errors.push(`tokens.csv row ${row.line} column symbol: conflicts with row ${first.line} for symbol ${group.symbol} (currency fields must agree)`);
    }
    for (const column of ["name", "ucid", "fa_name", "fa_symbol"] as const) {
      const a = column === "name" ? first.name : column === "ucid" ? first.ucid : column === "fa_name" ? first.faName : first.faSymbol;
      const b = column === "name" ? row.name : column === "ucid" ? row.ucid : column === "fa_name" ? row.faName : row.faSymbol;
      if (a !== undefined && b !== undefined && !same(column, a, b)) {
        errors.push(`tokens.csv row ${row.line} column ${column}: conflicts with row ${first.line} for symbol ${group.symbol} (currency fields must agree)`);
      }
    }
    for (const column of ["display_precision", "scale", "binance_symbol"] as const) {
      const a = first.currency[column];
      const b = row.currency[column];
      const aSet = Object.hasOwn(first.currency, column);
      const bSet = Object.hasOwn(row.currency, column);
      if (aSet !== bSet || (aSet && bSet && !same(column, a, b))) {
        errors.push(`tokens.csv row ${row.line} column ${column}: conflicts with row ${first.line} for symbol ${group.symbol} (currency fields must agree)`);
      }
    }
  }
}

function checkLogos(folder: string, groups: Group[], errors: string[]) {
  for (const group of groups) {
    const stem = group.symbol.toLowerCase();
    if (!SYMBOL_RE.test(stem)) continue;
    const line = group.rows[0]?.line ?? 0;
    const png = path.join(folder, "logos", `${stem}.png`);
    if (!existsSync(png) || !statSync(png).isFile()) {
      errors.push(`logos/${stem}.png: missing for symbol ${group.symbol} (tokens.csv row ${line})`);
      continue;
    }
    const bytes = readFileSync(png);
    try {
      const info = readPng(bytes);
      if (info.width !== info.height) errors.push(`logos/${stem}.png: not square (${info.width}x${info.height}), must be ${PNG_SIZE}x${PNG_SIZE} (tokens.csv row ${line})`);
      else if (info.width !== PNG_SIZE) errors.push(`logos/${stem}.png: wrong size ${info.width}x${info.height}, must be ${PNG_SIZE}x${PNG_SIZE} (tokens.csv row ${line})`);
    } catch (e) {
      errors.push(`logos/${stem}.png: ${(e as Error).message} (tokens.csv row ${line})`);
    }
    if (bytes.length >= PNG_MAX_BYTES) errors.push(`logos/${stem}.png: ${bytes.length} bytes is not < ${PNG_MAX_BYTES} (tokens.csv row ${line})`);
    const svg = path.join(folder, "logos", `${stem}.svg`);
    if (existsSync(svg) && statSync(svg).isFile()) {
      for (const message of checkSvg(readFileSync(svg, "utf8")).errors) errors.push(`logos/${stem}.svg: ${message} (tokens.csv row ${line})`);
    }
  }
}

function buildManifest(
  folder: string,
  batchName: string,
  settings: BatchSettings,
  alpha: AlphaConfig | undefined,
  groups: Group[],
  errors: string[],
  requireAlpha: boolean,
): Manifest | undefined {
  const currencies: Record<string, unknown>[] = [];
  const markets: Record<string, unknown>[] = [];
  const listingRows: Record<string, unknown>[] = [];
  const tokens: Record<string, unknown>[] = [];
  const fa: Record<string, { fa_name: string; fa_symbol: string }> = {};
  const marketFromSettings = settings.market ?? {};
  const marketBase = alpha
    ? {
        ...alpha.market_defaults,
        ...marketFromSettings,
        is_prelaunch: marketFromSettings.is_prelaunch ?? alpha.market_defaults.is_prelaunch ?? false,
        default_slippage_pct: marketFromSettings.default_slippage_pct ?? alpha.market_defaults.default_slippage_pct ?? 2.5,
      }
    : undefined;

  for (const group of groups) {
    const first = group.rows[0];
    if (!first?.symbol || !first.name || first.ucid === undefined || !first.faName || !first.faSymbol) {
      return undefined;
    }
    currencies.push({
      symbol: first.symbol,
      name: first.name,
      ucid: first.ucid,
      display_precision: first.currency.display_precision ?? settings.currency.display_precision,
      scale: first.currency.scale ?? settings.currency.scale,
      binance_symbol: first.currency.binance_symbol ?? "",
      network_links: [],
    });
    fa[first.symbol] = { fa_name: first.faName, fa_symbol: first.faSymbol };
    const stem = first.symbol.toLowerCase();
    const logo: { png: string; svg?: string } = { png: `logos/${stem}.png` };
    if (existsSync(path.join(folder, "logos", `${stem}.svg`))) logo.svg = `logos/${stem}.svg`;
    const baseRow = group.rows[0];
    if (baseRow?.network && baseRow.contract && baseRow.decimals !== undefined) {
      tokens.push({
        symbol: first.symbol,
        name: first.name,
        chain: baseRow.network,
        contractAddress: baseRow.contract,
        decimals: baseRow.decimals,
        logo,
      });
    }

    for (const row of group.rows) {
      if (!row.network || !row.contract || row.decimals === undefined || !row.quote) continue;
      listingRows.push({
        symbol: first.symbol,
        desk_network: row.network,
        contract_address: row.contract,
        decimals: row.decimals,
        native_quote: row.quote,
      });
      if (!requireAlpha || !alpha || !marketBase) continue;
      const alphaNet = alphaNetworkForDesk(row.network, alpha.networks);
      if (!alphaNet) {
        errors.push(`tokens.csv row ${row.line} column network: desk chain "${row.network}" is not listed in config/alpha.yaml networks (add a mapping before running market)`);
        continue;
      }
      markets.push({
        base_currency: first.symbol,
        quote_currency: row.quote,
        base_token: { contract_address: row.contract, network: alphaNet },
        status: marketBase.status,
        side: marketBase.side,
        is_prelaunch: marketBase.is_prelaunch,
        default_slippage_pct: marketBase.default_slippage_pct,
      });
    }
  }
  if (errors.length) return undefined;
  const doc: Record<string, unknown> = {
    batch: batchName,
    currency_defaults: settings.currency,
    currencies,
    tokens,
    translations: { fa },
    listing_rows: listingRows,
  };
  if (markets.length) doc.markets = markets;
  const parsed = parseManifest(doc);
  if (!parsed.manifest) {
    errors.push(...parsed.errors);
    return undefined;
  }
  return parsed.manifest;
}
