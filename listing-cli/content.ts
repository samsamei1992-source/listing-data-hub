#!/usr/bin/env node
/** Desk tokens.csv -> Strapi content-manager currencies. Preview unless --apply. */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import { redact } from "./http.js";

const ENDPOINT = "/content-manager/collection-types/api::currency.currency";
const OPTIONAL = ["altSymbol", "listingDate", "keywords", "toBeListed", "category", "altName"] as const;
const USAGE = `Usage: npx tsx content.ts <batch-folder> [--overrides file.json] [--exclude SYMBOL,...] [--update-existing] [--apply]
       npx tsx content.ts --diagnose-auth
Reads tokens.csv; optional content.json supplies defaults and per-token overrides.
Default: authenticated read-only preview. Existing differing entries block writes unless --update-existing.
Credentials: CONTENT_ADMIN_TOKEN (browser admin Bearer token). Optional CONTENT_BASE_URL.`;

export type ContentPayload = {
  name: string;
  symbol: string;
  faName: string;
  altSymbol?: string | null;
  listingDate?: string | null;
  keywords?: string | null;
  toBeListed?: boolean | null;
  category?: string[] | null;
  altName?: string | null;
};
type Entry = ContentPayload & { documentId: string; updatedAt?: string };
type JsonObject = Record<string, unknown>;

function object(value: unknown, where: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} must be an object`);
  return value as JsonObject;
}

function text(value: unknown, where: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\r\n\x00-\x1f\x7f]/.test(value))
    throw new Error(`${where} must be nonempty, single-line text of at most ${max} characters`);
  return value.trim();
}

/** Categories are Strapi option strings, not executable object literals. */
function patch(value: unknown, where: string, names = false): JsonObject {
  const raw = object(value, where);
  const result: JsonObject = {};
  for (const [key, input] of Object.entries(raw)) {
    if (!(OPTIONAL as readonly string[]).includes(key) && !(names && ["name", "faName"].includes(key)))
      throw new Error(`${where}: unsupported field ${key}`);
    if (["name", "faName"].includes(key)) result[key] = text(input, `${where}.${key}`, 64);
    else if (input === null) result[key] = null;
    else if (key === "toBeListed") {
      if (typeof input !== "boolean") throw new Error(`${where}.toBeListed must be true, false or null`);
      result[key] = input;
    } else if (key === "category") {
      let values = input;
      if (typeof values === "string") {
        try { values = JSON.parse(values); }
        catch { throw new Error(`${where}.category must be an array of option strings or a JSON-encoded array`); }
      }
      if (!Array.isArray(values) || values.length > 100 || values.some(item => typeof item !== "string" || !item.trim() || item.length > 2000))
        throw new Error(`${where}.category must be an array of option strings`);
      result[key] = [...new Set(values)];
    } else if (key === "listingDate") {
      const date = typeof input === "string" ? Date.parse(input) : NaN;
      if (!Number.isFinite(date) || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(String(input)))
        throw new Error(`${where}.listingDate requires an ISO datetime with a timezone, or null`);
      result[key] = new Date(date).toISOString();
    } else {
      const max = key === "keywords" ? 255 : key === "altSymbol" ? 32 : 64;
      if (input === "") result[key] = "";
      else result[key] = text(input, `${where}.${key}`, max);
    }
  }
  return result;
}

function readSmallFile(filename: string): string {
  if (statSync(filename).size > 5 * 1024 * 1024) throw new Error(`input file exceeds 5 MiB: ${path.basename(filename)}`);
  return readFileSync(filename, "utf8");
}

export function loadContentBatch(folder: string, overridesFile?: string): ContentPayload[] {
  const csv = parse(readSmallFile(path.join(folder, "tokens.csv")), {
    bom: true, skip_empty_lines: true, trim: true,
  }) as string[][];
  const header = csv.shift();
  if (!header || new Set(header).size !== header.length) throw new Error("tokens.csv has missing or duplicate headers");
  for (const key of ["symbol", "name", "fa_name"]) if (!header.includes(key)) throw new Error(`tokens.csv is missing ${key}`);
  if (!csv.length || csv.length > 5000) throw new Error("tokens.csv must contain 1–5000 data rows");
  const bySymbol = new Map<string, { payload: ContentPayload; ucid: string }>();
  for (let i = 0; i < csv.length; i++) {
    const record = Object.fromEntries(header.map((key, index) => [key, csv[i]![index] ?? ""]));
    const where = `tokens.csv line ${i + 2}`;
    // Content catalog symbols are lowercase; desk/admin market symbols may be uppercase.
    const symbol = text(record.symbol, `${where}.symbol`, 32).toLowerCase();
    if (!/^[a-z0-9_]+$/i.test(symbol)) throw new Error(`${where}: invalid symbol`);
    const payload = { symbol, name: text(record.name, `${where}.name`, 255), faName: text(record.fa_name, `${where}.fa_name`, 255) };
    const key = symbol.toLowerCase();
    const previous = bySymbol.get(key);
    if (previous && (previous.payload.name !== payload.name || previous.payload.faName !== payload.faName || previous.ucid !== (record.ucid ?? "")))
      throw new Error(`${where}: conflicting content or UCIDs for ${symbol}`);
    if (!previous) bySymbol.set(key, { payload, ucid: record.ucid ?? "" });
  }
  const file = overridesFile ?? path.join(folder, "content.json");
  let defaults: JsonObject = {};
  const overrides = new Map<string, JsonObject>();
  if (overridesFile || existsSync(file)) {
    let parsed: unknown;
    try { parsed = JSON.parse(readSmallFile(file)); }
    catch { throw new Error(`cannot read valid JSON from ${path.basename(file)}`); }
    const config = object(parsed, "content overrides");
    for (const key of Object.keys(config)) if (!["defaults", "tokens"].includes(key)) throw new Error(`unknown content override section: ${key}`);
    defaults = patch(config.defaults ?? {}, "defaults");
    for (const [symbol, input] of Object.entries(object(config.tokens ?? {}, "tokens"))) {
      const key = symbol.toLowerCase();
      if (!bySymbol.has(key)) throw new Error(`override symbol not in tokens.csv: ${symbol}`);
      if (overrides.has(key)) throw new Error(`duplicate override symbol: ${symbol}`);
      overrides.set(key, patch(input, `tokens.${symbol}`, true));
    }
  }
  return [...bySymbol].map(([key, { payload }]) => {
    const result = { ...payload, ...defaults, ...overrides.get(key) } as ContentPayload;
    result.name = text(result.name, `${result.symbol}.name`, 64);
    result.faName = text(result.faName, `${result.symbol}.faName`, 64);
    return result;
  });
}

function changedFields(payload: ContentPayload, entry: Entry): string[] {
  return Object.keys(payload).filter(key => {
    const field = key as keyof ContentPayload;
    if (field === "symbol") return payload.symbol.toLowerCase() !== entry.symbol.toLowerCase();
    if (field === "listingDate" && payload[field] && entry[field]) return Date.parse(payload[field]) !== Date.parse(entry[field]);
    if (field === "category" && Array.isArray(payload[field]) && Array.isArray(entry[field]))
      return !isDeepStrictEqual([...payload[field]].sort(), [...entry[field]].sort());
    return !isDeepStrictEqual(payload[field], entry[field]);
  });
}

class UncertainWrite extends Error {}

class ContentHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function readResponseText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  let length = 0;
  const parts: Uint8Array[] = [];
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > limit) throw new Error("content API response exceeds size limit");
      parts.push(part.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(parts).toString("utf8");
}

/** Extract validation messages only, never full responses, headers or details.value. */
async function validationDetail(response: Response, token: string): Promise<string> {
  try {
    const body = object(JSON.parse(await readResponseText(response, 64 * 1024)), "error response");
    const error = body.error;
    if (!error || typeof error !== "object" || Array.isArray(error)) return "";
    const messages: string[] = [];
    const clean = (value: unknown): string => typeof value === "string" ? redact(value, [token])
      .replace(/\b(?:authorization|set-cookie|cookie)\s*[:=][^\r\n]*/gi, "[REDACTED HEADER]")
      .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]")
      .replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 500) : "";
    const main = error as JsonObject;
    if (main.message) messages.push(clean(main.message));
    const details = main.details;
    const errors = details && typeof details === "object" && !Array.isArray(details) ? (details as JsonObject).errors : null;
    if (Array.isArray(errors)) for (const item of errors.slice(0, 20)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const issue = item as JsonObject;
      const field = Array.isArray(issue.path) ? issue.path.map(clean).filter(Boolean).join(".") : clean(issue.path);
      const message = clean(issue.message);
      if (message) messages.push(`${field ? `${field}: ` : ""}${message}`);
    }
    const result = [...new Set(messages.filter(Boolean))].join("; ").slice(0, 2000);
    return result ? ` — ${result}` : "";
  } catch { return ""; } // Preserve HTTP status even for non-JSON or unreadable errors.
}

function credentials(env: NodeJS.ProcessEnv) {
  const token = env.CONTENT_ADMIN_TOKEN?.trim().replace(/^Bearer\s+/i, "") ?? "";
  if (!token || /\s/.test(token)) throw new Error("set CONTENT_ADMIN_TOKEN to your content-panel admin Bearer token");
  const base = new URL(env.CONTENT_BASE_URL || "https://content.nobitex.ir");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
      (base.protocol !== "https:" && !(base.protocol === "http:" && local && env.CONTENT_ALLOW_HTTP_LOCALHOST === "1")))
    throw new Error("CONTENT_BASE_URL must be an HTTPS origin (loopback HTTP requires CONTENT_ALLOW_HTTP_LOCALHOST=1)");
  return { token, base: base.origin };
}

class ContentClient {
  constructor(private base: string, private token: string) {}

  async request(url: URL, method = "GET", payload?: ContentPayload): Promise<JsonObject> {
    const write = method !== "GET";
    try {
      const response = await fetch(url, {
        method, redirect: "manual", signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json", "Content-Type": "application/json",
          Origin: this.base, Referer: `${this.base}/admin${ENDPOINT}/create` },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!response.ok) {
        const detail = await validationDetail(response, this.token);
        const message = `content API HTTP ${response.status}${payload ? ` (${payload.symbol})` : ""}${[401, 403].includes(response.status) ? "; check token expiry and admin permissions" : ""}${detail}`;
        if (write && (response.status >= 500 || response.status < 400 || response.status === 408)) throw new UncertainWrite(message);
        throw new ContentHttpError(response.status, message);
      }
      return object(JSON.parse(await readResponseText(response, 2 * 1024 * 1024)), "content API response");
    } catch (error) {
      if (error instanceof UncertainWrite) throw error;
      // A rejected HTTP request is definite; network/parse failures after writes aren't.
      if (write && !(error instanceof ContentHttpError && error.status >= 400 && error.status < 500))
        throw new UncertainWrite("write response was lost or unreadable; check the content panel before rerunning");
      if (error instanceof SyntaxError) throw new Error("content API returned invalid JSON");
      throw error;
    }
  }

  async find(symbol: string): Promise<Entry | null> {
    const url = new URL(ENDPOINT, this.base);
    url.searchParams.set("filters[symbol][$eqi]", symbol);
    url.searchParams.set("page", "1");
    url.searchParams.set("pageSize", "100");
    const body = await this.request(url);
    const pagination = object(body.pagination, "content list pagination");
    if (!Array.isArray(body.results) || ![pagination.total, pagination.page, pagination.pageSize, pagination.pageCount].every(Number.isInteger) ||
        pagination.page !== 1 || Number(pagination.total) < 0 || Number(pagination.pageSize) < 1 || Number(pagination.pageCount) < 0)
      throw new Error("unsupported content list response; expected Strapi results and pagination");
    if (Number(pagination.total) > 1 || body.results.length > 1) throw new Error(`${symbol}: multiple content entries match; resolve duplicates in the panel`);
    if (pagination.total !== body.results.length || Number(pagination.pageCount) > 1)
      throw new Error(`${symbol}: incomplete content list; refusing to assume this entry is missing`);
    if (!body.results.length) return null;
    const entry = object(body.results[0], "content entry") as Entry;
    if (typeof entry.symbol !== "string" || entry.symbol.toLowerCase() !== symbol.toLowerCase() ||
        typeof entry.name !== "string" || typeof entry.faName !== "string" ||
        typeof entry.documentId !== "string" || !/^[a-z0-9_-]+$/i.test(entry.documentId))
      throw new Error(`${symbol}: unexpected content identity or list filter was not honored`);
    return entry;
  }

  async write(payload: ContentPayload, entry: Entry | null): Promise<void> {
    const url = new URL(entry ? `${ENDPOINT}/${encodeURIComponent(entry.documentId)}` : ENDPOINT, this.base);
    const body = await this.request(url, entry ? "PUT" : "POST", payload);
    const saved = body.data;
    if (!saved || typeof saved !== "object" || Array.isArray(saved) || typeof (saved as Entry).documentId !== "string" ||
        typeof (saved as Entry).symbol !== "string" || (entry && (saved as Entry).documentId !== entry.documentId) ||
        changedFields(payload, saved as Entry).length)
      throw new UncertainWrite("write returned an unexpected entry; verify it in the content panel before rerunning");
  }
}

export async function runContent(argv: string[], env: NodeJS.ProcessEnv, io = { out: console.log, err: console.error }): Promise<number> {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) { io.out(USAGE); return 0; }
  const secrets = [env.CONTENT_ADMIN_TOKEN, env.CONTENT_ADMIN_TOKEN?.trim().replace(/^Bearer\s+/i, "")];
  const log = (message: string) => io.out(redact(message, secrets));
  const error = (message: string) => io.err(redact(message, secrets));
  if (argv.length === 1 && argv[0] === "--diagnose-auth") {
    try {
      const auth = credentials(env);
      log(`auth origin: ${auth.base}`);
      log("auth source: CONTENT_ADMIN_TOKEN; outgoing format: Bearer <token> (one prefix)");
      log(`token fingerprint (SHA-256): ${createHash("sha256").update(auth.token).digest("hex").slice(0, 16)}`);
      let exp: unknown;
      try { exp = object(JSON.parse(Buffer.from(auth.token.split(".")[1] ?? "", "base64url").toString("utf8")), "JWT payload").exp; }
      catch { /* Tokens need not be JWTs. Never print the decoded payload. */ }
      if (typeof exp === "number" && Number.isFinite(exp) && Math.abs(exp * 1000) <= 8.64e15) {
        log(`JWT expiry claim (not signature-verified): ${new Date(exp * 1000).toISOString()}${exp * 1000 <= Date.now() ? " (in the past)" : " (in the future)"}`);
      } else log("JWT expiry claim: unavailable; cannot determine expiry locally");
      log("checking one authenticated GET for symbol=4; no writes");
      await new ContentClient(auth.base, auth.token).find("4");
      log("authenticated content lookup succeeded; no writes performed");
      return 0;
    } catch (reason) { error((reason as Error).message); return 1; }
  }
  let folder: string | undefined, overrides: string | undefined;
  let apply = false, update = false;
  const excluded = new Set<string>();
  let payloads: ContentPayload[];
  try {
    const seen = new Set<string>();
    for (let index = 0; index < argv.length; index++) {
      const arg = argv[index]!;
      if (arg.startsWith("--")) {
        if (seen.has(arg)) throw new Error(`repeated flag: ${arg}`);
        seen.add(arg);
      }
      if (arg === "--apply") apply = true;
      else if (arg === "--update-existing") update = true;
      else if (arg === "--overrides" || arg === "--exclude") {
        const value = argv[++index];
        if (!value || value.startsWith("-")) throw new Error(`${arg} requires a value`);
        if (arg === "--overrides") overrides = path.resolve(value);
        else for (const symbol of value.split(",")) {
          if (!/^[a-z0-9_]+$/i.test(symbol.trim())) throw new Error("invalid exclusion symbol");
          excluded.add(symbol.trim().toLowerCase());
        }
      } else if (arg.startsWith("-") || folder) throw new Error(`unexpected argument: ${arg}`);
      else folder = arg;
    }
    if (!folder) throw new Error("batch folder is required");
    payloads = loadContentBatch(path.resolve(folder), overrides);
    for (const symbol of excluded) if (!payloads.some(row => row.symbol.toLowerCase() === symbol)) throw new Error(`excluded symbol not in batch: ${symbol}`);
    payloads = payloads.filter(row => !excluded.has(row.symbol.toLowerCase()));
    if (!payloads.length) throw new Error("no tokens remain after exclusions");
  } catch (reason) { error(`${(reason as Error).message}\n${USAGE}`); return 2; }

  let created = 0, updated = 0, skipped = 0;
  try {
    const auth = credentials(env);
    const client = new ContentClient(auth.base, auth.token);
    log(`content mode: ${apply ? "APPLY" : "PREVIEW"}; tokens: ${payloads.length}; endpoint: ${auth.base}${ENDPOINT}`);
    let blocked = false;
    for (const payload of payloads) {
      const entry = await client.find(payload.symbol);
      const fields = entry ? changedFields(payload, entry) : [];
      if (entry && fields.length && !update) {
        error(`${payload.symbol}: conflict in ${fields.join(", ")}; use --update-existing to preview explicit edits`);
        blocked = true;
      } else {
        log(`${payload.symbol}: ${entry ? fields.length ? "would-update" : "skipped (matches)" : "would-create"}${fields.length ? ` [${fields.join(", ")}]` : ""}`);
        if (!entry || fields.length) log(`  ${JSON.stringify(payload)}`);
      }
    }
    if (blocked) throw new Error("preflight has conflicts; no writes performed");
    if (!apply) { log("preview complete; no writes performed"); return 0; }
    for (const payload of payloads) {
      // Re-read immediately before writes so a rerun or completed concurrent create can skip.
      const entry = await client.find(payload.symbol);
      const fields = entry ? changedFields(payload, entry) : [];
      if (entry && !fields.length) { skipped++; log(`${payload.symbol}: skipped (matches)`); continue; }
      if (entry && !update) throw new Error(`${payload.symbol}: content changed after preflight; stopped before writing this entry`);
      log(`${payload.symbol}: ${entry ? "updating" : "creating"}...`);
      await client.write(payload, entry);
      if (entry) updated++; else created++;
      log(`${payload.symbol}: ${entry ? "updated" : "created"}`);
    }
    log(`complete: created=${created} updated=${updated} skipped=${skipped}`);
    return 0;
  } catch (reason) {
    error(`${reason instanceof UncertainWrite ? "UNKNOWN OUTCOME: " : ""}${(reason as Error).message}`);
    error(`stopped: created=${created} updated=${updated} skipped=${skipped}; earlier successful writes remain applied. No write is automatically retried.`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await runContent(process.argv.slice(2), process.env);
