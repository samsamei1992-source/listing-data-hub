// A batch folder (tokens.csv + settings.yaml + logos/) becomes the same manifest the
// currency, market and logo steps already run. Field rules are the manifest zod schemas.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  compareDecimal,
  currencySymbolSchema,
  decimalString,
  FaTranslationSchema,
  INT32,
  linkDecimalsSchema,
  MARKET_SIDE,
  MARKET_STATUS,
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

const statusSchema = z.enum(Object.keys(MARKET_STATUS) as [keyof typeof MARKET_STATUS]);
const sideSchema = z.enum(Object.keys(MARKET_SIDE) as [keyof typeof MARKET_SIDE]);

/** Batch-wide defaults. Unknown keys fail. Optional link/market fields may be omitted. */
export const SettingsSchema = z.strictObject({
  quote: currencySymbolSchema,
  currency: z.strictObject({
    display_precision: SMALLINT,
    scale: SMALLINT,
  }),
  network_link: z.strictObject({
    withdraw_fee: decimalString,
    withdraw_min: decimalString,
    withdraw_max: decimalString,
    deposit_enabled: z.boolean(),
    withdraw_enabled: z.boolean(),
    high_volume_withdraw_enabled: z.boolean(),
    withdraw_gateway_enabled: z.boolean(),
    high_volume_withdraw_threshold: decimalString.optional(),
    confirmation_deposit_min: decimalString.optional(),
    detection_deposit_min: decimalString.optional(),
    deposit_fee: decimalString.optional(),
    deposit_max: decimalString.optional(),
  }),
  market: z.strictObject({
    status: statusSchema,
    side: sideSchema,
    is_prelaunch: z.boolean(),
    default_slippage_pct: slippageSchema,
    quote_contract_address: z.string().trim().min(1).optional(),
  }),
});
export type BatchSettings = z.infer<typeof SettingsSchema>;

const REQUIRED_COLUMNS = ["symbol", "name", "network", "contract_address", "decimals", "ucid", "fa_name", "fa_symbol"] as const;

/** CSV columns that override a settings leaf, or a per-row field the settings file does not carry. */
const CURRENCY_COLUMNS = ["display_precision", "scale", "binance_symbol", "default_network"] as const;
const LINK_COLUMNS = [
  "withdraw_fee",
  "withdraw_min",
  "withdraw_max",
  "deposit_enabled",
  "withdraw_enabled",
  "high_volume_withdraw_enabled",
  "withdraw_gateway_enabled",
  "alias",
  "high_volume_withdraw_threshold",
  "confirmation_deposit_min",
  "detection_deposit_min",
  "deposit_fee",
  "deposit_max",
] as const;
const MARKET_COLUMNS = ["status", "side", "is_prelaunch", "default_slippage_pct", "quote_contract_address"] as const;
const OPTIONAL_COLUMNS = new Set<string>(["quote", ...CURRENCY_COLUMNS, ...LINK_COLUMNS, ...MARKET_COLUMNS]);

const CURRENCY_AGREE = ["name", "ucid", "display_precision", "scale", "fa_name", "fa_symbol", "binance_symbol", "default_network", "symbol"] as const;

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
  link: Record<string, unknown>;
  market: Record<string, unknown>;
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

function parseBoolean(raw: string): { value?: boolean; error?: string } {
  if (raw === "true" || raw === "false") return { value: raw === "true" };
  const probe = z.boolean().safeParse(raw);
  return { error: probe.success ? "expected boolean" : issueText(probe.error) };
}

function parseNumber(raw: string, schema: z.ZodType<number>): { value?: number; error?: string } {
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    const probe = schema.safeParse(Number.NaN);
    return { error: probe.success ? "must be a number" : issueText(probe.error) };
  }
  const parsed = schema.safeParse(Number(raw));
  return parsed.success ? { value: parsed.data } : { error: issueText(parsed.error) };
}

function cell(raw: Record<string, string>, column: string): string | undefined {
  if (!Object.hasOwn(raw, column)) return undefined;
  const value = raw[column] ?? "";
  return value === "" ? undefined : value;
}

export function loadBatchFolder(folder: string): LoadedManifest {
  const abs = path.resolve(folder);
  const errors: string[] = [];
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new ManifestError([`batch folder ${abs} is not a directory`]);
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

  const manifest = buildManifest(abs, path.basename(abs), settings, groups, errors);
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
  const link = parsed.data.network_link;
  if (compareDecimal(link.withdraw_min, link.withdraw_max) > 0) {
    errors.push(`settings.yaml: network_link: withdraw_min ${link.withdraw_min} is greater than withdraw_max ${link.withdraw_max}`);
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
  const out: ParsedRow = { line: row.line, raw: row.raw, currency: {}, link: {}, market: {} };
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

  const quote = cell(row.raw, "quote");
  if (quote !== undefined) {
    const quoteError = checkSchema(currencySymbolSchema, quote);
    if (quoteError) at("quote", quoteError);
    else out.quote = quote;
  }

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
    } else {
      const message = checkSchema(networkRef, value);
      if (message) at(column, message);
      else out.currency[column] = value;
    }
  }
  for (const column of LINK_COLUMNS) {
    const value = take(column);
    if (value === undefined) continue;
    if (column.endsWith("_enabled")) {
      const parsed = parseBoolean(value);
      if (parsed.error) at(column, parsed.error);
      else out.link[column] = parsed.value;
    } else if (column === "alias") {
      const message = checkSchema(text255, value);
      if (message) at(column, message);
      else out.link[column] = value;
    } else {
      const message = checkSchema(decimalString, value);
      if (message) at(column, message);
      else out.link[column] = value;
    }
  }
  for (const column of MARKET_COLUMNS) {
    const value = take(column);
    if (value === undefined) continue;
    if (column === "is_prelaunch") {
      const parsed = parseBoolean(value);
      if (parsed.error) at(column, parsed.error);
      else out.market[column] = parsed.value;
    } else if (column === "default_slippage_pct") {
      const parsed = parseNumber(value, slippageSchema);
      if (parsed.error) at(column, parsed.error);
      else out.market[column] = parsed.value;
    } else if (column === "quote_contract_address") {
      const message = checkSchema(z.string().trim().min(1), value);
      if (message) at(column, message);
      else out.market[column] = value;
    } else if (column === "status") {
      const message = checkSchema(statusSchema, value);
      if (message) at(column, message);
      else out.market[column] = value;
    } else {
      const message = checkSchema(sideSchema, value);
      if (message) at(column, message);
      else out.market[column] = value;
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
    for (const column of ["display_precision", "scale", "binance_symbol", "default_network"] as const) {
      const a = first.currency[column];
      const b = row.currency[column];
      const aSet = Object.hasOwn(first.currency, column);
      const bSet = Object.hasOwn(row.currency, column);
      if (aSet !== bSet || (aSet && bSet && !same(column, a, b))) {
        errors.push(`tokens.csv row ${row.line} column ${column}: conflicts with row ${first.line} for symbol ${group.symbol} (currency fields must agree)`);
      }
    }
  }
  const byQuote = new Map<string, ParsedRow[]>();
  for (const row of group.rows) {
    const quote = (row.quote ?? "").toLowerCase();
    const list = byQuote.get(quote) ?? [];
    list.push(row);
    byQuote.set(quote, list);
  }
  for (const list of byQuote.values()) {
    const head = list[0];
    if (!head) continue;
    for (const row of list.slice(1)) {
      if (row.quote !== undefined && head.quote !== undefined && row.quote !== head.quote) {
        errors.push(`tokens.csv row ${row.line} column quote: conflicts with row ${head.line} for symbol ${group.symbol} (currency fields must agree)`);
      }
      for (const column of MARKET_COLUMNS) {
        const aSet = Object.hasOwn(head.market, column);
        const bSet = Object.hasOwn(row.market, column);
        if (aSet !== bSet || (aSet && bSet && JSON.stringify(head.market[column]) !== JSON.stringify(row.market[column]))) {
          errors.push(`tokens.csv row ${row.line} column ${column}: conflicts with row ${head.line} for symbol ${group.symbol} (market fields for one quote must agree)`);
        }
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

function buildManifest(folder: string, batchName: string, settings: BatchSettings, groups: Group[], errors: string[]): Manifest | undefined {
  const currencies: Record<string, unknown>[] = [];
  const markets: Record<string, unknown>[] = [];
  const tokens: Record<string, unknown>[] = [];
  const fa: Record<string, { fa_name: string; fa_symbol: string }> = {};
  for (const group of groups) {
    const first = group.rows[0];
    if (!first?.symbol || !first.name || first.ucid === undefined || !first.faName || !first.faSymbol || !first.network || !first.contract || first.decimals === undefined) {
      return undefined;
    }
    for (const row of group.rows) {
      const min = typeof row.link.withdraw_min === "string" ? row.link.withdraw_min : settings.network_link.withdraw_min;
      const max = typeof row.link.withdraw_max === "string" ? row.link.withdraw_max : settings.network_link.withdraw_max;
      if ((row.link.withdraw_min !== undefined || row.link.withdraw_max !== undefined) && compareDecimal(min, max) > 0) {
        errors.push(`tokens.csv row ${row.line} column withdraw_min: withdraw_min ${min} is greater than withdraw_max ${max}`);
      }
    }
    currencies.push({
      symbol: first.symbol,
      name: first.name,
      ucid: first.ucid,
      ...first.currency,
      network_links: group.rows.map((row) => ({
        network: row.network,
        contract_address: row.contract,
        decimals: row.decimals,
        ...row.link,
      })),
    });
    fa[first.symbol] = { fa_name: first.faName, fa_symbol: first.faSymbol };
    const stem = first.symbol.toLowerCase();
    const logo: { png: string; svg?: string } = { png: `logos/${stem}.png` };
    if (existsSync(path.join(folder, "logos", `${stem}.svg`))) logo.svg = `logos/${stem}.svg`;
    const preferred = first.currency.default_network;
    if (typeof preferred === "string" && !group.rows.some((row) => row.network === preferred)) {
      errors.push(`tokens.csv row ${first.line} column default_network: "${preferred}" is not one of this symbol's networks`);
    }
    const base = pickBase(group);
    tokens.push({
      symbol: first.symbol,
      name: first.name,
      chain: base.network,
      contractAddress: base.contract,
      decimals: base.decimals,
      logo,
    });
    const quotes = new Map<string, ParsedRow[]>();
    for (const row of group.rows) {
      const quote = row.quote ?? settings.quote;
      const list = quotes.get(quote.toLowerCase()) ?? [];
      list.push(row);
      quotes.set(quote.toLowerCase(), list);
    }
    for (const list of quotes.values()) {
      const head = list[0];
      if (!head?.network || !head.contract) return undefined;
      const picked = pickBase({ symbol: group.symbol, rows: list });
      markets.push({
        base_currency: first.symbol,
        quote_currency: head.quote ?? settings.quote,
        base_token: { contract_address: picked.contract, network: picked.network },
        ...head.market,
      });
    }
  }
  if (errors.length) return undefined;
  const parsed = parseManifest({
    batch: batchName,
    currency_defaults: settings.currency,
    network_link_defaults: settings.network_link,
    market_defaults: { quote_currency: settings.quote, ...settings.market },
    currencies,
    markets,
    tokens,
    translations: { fa },
  });
  if (!parsed.manifest) {
    errors.push(...parsed.errors);
    return undefined;
  }
  return parsed.manifest;
}

/** The market base token is the row whose network equals default_network, otherwise the first row. */
function pickBase(group: Group): ParsedRow {
  const preferred = group.rows[0]?.currency.default_network;
  if (typeof preferred === "string") {
    const match = group.rows.find((row) => row.network === preferred);
    if (match) return match;
  }
  return group.rows[0]!;
}
