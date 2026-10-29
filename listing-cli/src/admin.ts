// Client for the Django back office (alpha/back_office). Everything here is derived from
// alpha/back_office/{urls,views,filters,tables}.py and its templates; see README "Market step".
import { inflateSync } from "node:zlib";
import { parse as parseHtml, type HTMLElement } from "node-html-parser";
import { REDACTED } from "./redact.js";

export const PATHS = {
  list: "/alpha/alpha-market/",
  create: "/alpha/alpha-market/create/",
  autocomplete: "/alpha/alpha-token/autocomplete/",
  tokenDetail: "/alpha/alpha/token-detail/",
} as const;

export const SESSION_ERROR = "session expired or not staff: refresh ADMIN_COOKIE";

// Test-only escape hatch: plain http is accepted only for loopback hosts and only with this flag.
const ALLOW_HTTP_FLAG = "ADMIN_ALLOW_HTTP_LOCALHOST";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type AdminEnv = {
  base: string; // origin, no trailing slash
  cookie: string; // Cookie header to send (browser "messages" cookie removed)
  csrf: string; // value of the csrftoken cookie, "" when absent (the currency step reads tokens from forms)
  cookieNames: string[];
  secrets: string[];
};

/**
 * Validates ADMIN_BASE_URL and ADMIN_COOKIE. Error messages never contain the cookie.
 * requireCookies: cookie names that must be present. The market step needs Django's default
 * sessionid/csrftoken (it sends the csrftoken cookie as the CSRF token). The currency step passes []
 * because the guide says this deployment's cookie names are not verified.
 */
export function readAdminEnv(
  env: NodeJS.ProcessEnv,
  requireCookies: readonly string[] = ["sessionid", "csrftoken"],
): { admin?: AdminEnv; errors: string[]; secrets: string[] } {
  const errors: string[] = [];
  const rawCookie = env.ADMIN_COOKIE?.trim() ?? "";
  const pairs = rawCookie
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const eq = p.indexOf("=");
      return eq < 0 ? { name: p, value: "" } : { name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() };
    });
  const secrets = [rawCookie, ...pairs.map((p) => p.value)].filter(Boolean);

  let base = "";
  const rawBase = env.ADMIN_BASE_URL?.trim() ?? "";
  if (!rawBase) errors.push("ADMIN_BASE_URL is not set (e.g. https://admin.example.com)");
  else {
    let u: URL | undefined;
    try {
      u = new URL(rawBase);
    } catch {
      errors.push(`ADMIN_BASE_URL is not a valid URL: ${rawBase}`);
    }
    if (u) {
      const httpOk = u.protocol === "http:" && env[ALLOW_HTTP_FLAG] === "1" && LOOPBACK.has(u.hostname);
      if (u.protocol !== "https:" && !httpOk) errors.push(`ADMIN_BASE_URL must use https:// (got ${u.protocol}//)`);
      if (u.username || u.password) errors.push("ADMIN_BASE_URL must not contain credentials");
      if (u.pathname !== "/" || u.search || u.hash) errors.push(`ADMIN_BASE_URL must be scheme://host only, no path/query (got ${rawBase})`);
      base = u.origin;
    }
  }

  if (!rawCookie) errors.push("ADMIN_COOKIE is not set (copy the full Cookie request header from devtools)");
  else {
    if (/[\r\n]/.test(rawCookie)) errors.push("ADMIN_COOKIE must be a single line");
    if (!pairs.some((p) => p.name && p.value)) errors.push("ADMIN_COOKIE has no name=value pair");
    for (const name of requireCookies) {
      if (!pairs.some((p) => p.name === name && p.value)) errors.push(`ADMIN_COOKIE has no ${name}=... cookie`);
    }
  }
  if (errors.length) return { errors, secrets };
  const kept = pairs.filter((p) => p.name !== "messages"); // keep our flash messages separate from the browser's
  return {
    errors,
    secrets,
    admin: {
      base,
      cookie: kept.map((p) => `${p.name}=${p.value}`).join("; "),
      csrf: pairs.find((p) => p.name === "csrftoken")?.value ?? "",
      cookieNames: kept.map((p) => p.name),
      secrets,
    },
  };
}

export type HttpResult = { status: number; location: string | null; text: string; setCookies: string[] };

export class AdminClient {
  readonly requests: string[] = [];
  constructor(
    readonly env: AdminEnv,
    private log: (s: string) => void,
  ) {}

  url(p: string, q?: Record<string, string | number>): string {
    const u = new URL(p, this.env.base);
    for (const [k, v] of Object.entries(q ?? {})) u.searchParams.set(k, String(v));
    return u.toString();
  }

  async get(p: string, q?: Record<string, string | number>): Promise<HttpResult> {
    const url = this.url(p, q);
    const res = await fetch(url, {
      redirect: "manual",
      headers: { Cookie: this.env.cookie, Accept: "text/html,application/json", "User-Agent": "listing-cli" },
      signal: AbortSignal.timeout(30_000),
    });
    const r = await toResult(res);
    this.log(`GET ${url} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`);
    return r;
  }

  postHeaders(): Record<string, string> {
    return {
      Cookie: this.env.cookie,
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": this.env.csrf,
      Referer: this.url(PATHS.list),
      Origin: this.env.base,
      "User-Agent": "listing-cli",
    };
  }

  /** The exact create request, with secrets replaced. Used for dry-run output. */
  describePost(body: URLSearchParams): string {
    const h = this.postHeaders();
    h.Cookie = this.env.cookieNames.map((n) => `${n}=${REDACTED}`).join("; ");
    h["X-CSRFToken"] = REDACTED;
    const b = new URLSearchParams(body);
    b.set("csrfmiddlewaretoken", REDACTED);
    return [`POST ${this.url(PATHS.create)}`, ...Object.entries(h).map(([k, v]) => `  ${k}: ${v}`), `  body: ${b.toString().replace(encodeURIComponent(REDACTED), REDACTED)}`].join("\n");
  }

  async postCreate(body: URLSearchParams): Promise<HttpResult> {
    const res = await fetch(this.url(PATHS.create), {
      method: "POST",
      redirect: "manual",
      headers: this.postHeaders(),
      body: body.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const r = await toResult(res);
    this.log(`POST ${this.url(PATHS.create)} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`);
    return r;
  }
}

async function toResult(res: Response): Promise<HttpResult> {
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), setCookies: res.headers.getSetCookie() };
}

// ---- list page -------------------------------------------------------------------

export type ListedMarket = {
  id: number;
  base_currency?: number;
  quote_currency?: number;
  base_token?: number;
  status?: string;
  side?: string;
  network?: string;
};
export type ListPage = { markets: ListedMarket[]; currencies: Map<number, string>; canCreate: boolean };

/**
 * Parses the alpha market list page.
 * - row id: <td class="copy-onclick highlighted"> (tables.py, AlphaMarketManagementTable.id)
 * - pair and base token: the per-row edit modal #marketEditModal<id>, <select name="base_currency|quote_currency|base_token">
 *   with the selected option (alpha_market_management_table_actions.html); falls back to the detail modal's
 *   currency display names if no option is selected.
 * - status / side / network: the detail modal #marketDetailModal<id> rows.
 * - currencies: every <select name="base_currency|quote_currency"> option (filter form, create form, edit modals).
 * Returns null if the page is not the list page (e.g. a login form served with 200).
 */
export function parseListPage(html: string): ListPage | null {
  const root = parseHtml(html);
  const currencySelects = root.querySelectorAll('select[name="base_currency"], select[name="quote_currency"]');
  if (!currencySelects.length) return null;
  const currencies = new Map<number, string>();
  for (const sel of currencySelects) {
    for (const o of sel.querySelectorAll("option")) {
      const v = Number(o.getAttribute("value"));
      if (Number.isInteger(v) && v > 0) currencies.set(v, o.text.trim());
    }
  }
  const byName = new Map([...currencies].map(([k, v]) => [v, k]));
  const markets: ListedMarket[] = [];
  for (const td of root.querySelectorAll("td.copy-onclick.highlighted")) {
    const id = Number(td.text.trim());
    if (!Number.isInteger(id)) continue;
    const edit = root.getElementById(`marketEditModal${id}`);
    const detail = detailRows(root.getElementById(`marketDetailModal${id}`));
    const selected = (name: string) => {
      const v = edit?.querySelector(`select[name="${name}"] option[selected]`)?.getAttribute("value");
      return v ? Number(v) : undefined;
    };
    markets.push({
      id,
      base_currency: selected("base_currency") ?? byName.get(detail.get("Base Currency") ?? ""),
      quote_currency: selected("quote_currency") ?? byName.get(detail.get("Quote Currency") ?? ""),
      base_token: selected("base_token") ?? (Number(detail.get("Base Token ID")) || undefined),
      status: detail.get("Status"),
      side: detail.get("Trade Side"),
      network: detail.get("Network"),
    });
  }
  return { markets, currencies, canCreate: !!root.getElementById("marketCreateModal") };
}

function detailRows(modal: HTMLElement | null): Map<string, string> {
  const m = new Map<string, string>();
  for (const tr of modal?.querySelectorAll("tr") ?? []) {
    const th = tr.querySelector("th")?.text.trim();
    const td = tr.querySelector("td")?.text.trim();
    if (th && td !== undefined) m.set(th, td.replace(/\s+/g, " "));
  }
  return m;
}

// ---- autocomplete ---------------------------------------------------------------

/** One entry of AlphaTokenAutocompleteView's {"results": [...]} (views.py). */
export type AutocompleteItem = {
  id: number;
  text: string; // f'{id} - {symbol} ({network})'
  native_currency: number | null;
  name: string;
  contract_address: string;
  usd_price: string;
  precision: string;
};

/** Network is only exposed inside `text`; take the last parenthesised group. */
export function networkOf(item: AutocompleteItem): string | undefined {
  return /\(([^()]*)\)\s*$/.exec(item.text)?.[1]?.trim();
}

// ---- django.contrib.messages CookieStorage -------------------------------------

export const MESSAGE_LEVELS: Record<number, string> = { 10: "debug", 20: "info", 25: "success", 30: "warning", 40: "error" };
export type FlashMessage = { level: number; message: string };

/**
 * Reads the messages=... Set-Cookie. Format (django.core.signing.sign_object, compress=True):
 * [ "." if zlib-compressed ] base64url(json) ":" timestamp ":" signature. The signature is NOT verified
 * (we do not have the server's SECRET_KEY); the value is only shown to the operator.
 * JSON items: ["__json_message", is_safedata, level, message, extra_tags?].
 * Returns null when there is no messages cookie, [] when it is being deleted.
 */
export function decodeMessagesCookie(setCookies: string[]): FlashMessage[] | null {
  const header = setCookies.find((c) => c.trimStart().startsWith("messages="));
  if (!header) return null;
  let value = header.trimStart().slice("messages=".length).split(";")[0]!.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8))).replace(/\\(.)/g, "$1");
  }
  if (!value) return [];
  let payload = value.split(":")[0]!;
  const compressed = payload.startsWith(".");
  if (compressed) payload = payload.slice(1);
  let buf = Buffer.from(payload, "base64url");
  if (compressed) buf = inflateSync(buf);
  const data: unknown = JSON.parse(buf.toString("utf8"));
  if (!Array.isArray(data)) throw new Error("messages cookie is not a list");
  return data
    .filter((m): m is unknown[] => Array.isArray(m) && m[0] === "__json_message")
    .map((m) => ({ level: Number(m[2]), message: String(m[3]) }));
}

export function formatFlash(msgs: FlashMessage[]): string {
  return msgs.map((m) => `[${MESSAGE_LEVELS[m.level] ?? m.level}] ${m.message}`).join(" ");
}
