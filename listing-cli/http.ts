// Combined admin HTTP client for listing.ts
import { inflateSync } from "node:zlib";
import { canonicalNetwork } from "./networks.js";
import { parse, type HTMLElement } from "node-html-parser";

export const REDACTED = "[REDACTED]";

export function requireEnv(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const v = env[name];
  if (!v) throw new Error(`missing required env var ${name}`);
  return v;
}

/** Replace every occurrence of each secret in `text` with [REDACTED]. Longest secrets first. */
export function redact(
  text: string,
  secrets: Array<string | undefined>,
): string {
  let out = text;
  const list = [
    ...new Set(
      secrets
        .filter((s): s is string => !!s)
        .flatMap((s) => [
          s,
          encodeURIComponent(s),
          new URLSearchParams({ v: s }).toString().slice(2),
        ]),
    ),
  ].sort((a, b) => b.length - a.length);
  for (const s of list) out = out.split(s).join(REDACTED);
  return out;
}

export function mask(_secret: string): string {
  return REDACTED;
}

export const PATHS = {
  list: "/alpha/alpha-market/",
  create: "/alpha/alpha-market/create/",
  autocomplete: "/alpha/alpha-token/autocomplete/",
  tokenDetail: "/alpha/alpha/token-detail/",
} as const;

export const SESSION_ERROR =
  "session expired or not staff: refresh ADMIN_COOKIE";

// Test-only escape hatch: plain http is accepted only for loopback hosts and only with this flag.
const ALLOW_HTTP_FLAG = "ADMIN_ALLOW_HTTP_LOCALHOST";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type AdminEnv = {
  base: string; // origin, no trailing slash
  cookie: string; // Cookie header to send (browser "messages" cookie removed)
  csrf: string; // value of the csrftoken cookie, "" when absent (the currency step reads tokens from forms)
  cookieNames: string[];
  secrets: string[];
  cookieJar?: Map<string, string>;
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
      return eq < 0
        ? { name: p, value: "" }
        : { name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() };
    });
  const secrets = [rawCookie, ...pairs.map((p) => p.value)].filter(Boolean);

  let base = "";
  const rawBase = env.ADMIN_BASE_URL?.trim() ?? "";
  if (!rawBase)
    errors.push("ADMIN_BASE_URL is not set (e.g. https://admin.example.com)");
  else {
    let u: URL | undefined;
    try {
      u = new URL(rawBase);
    } catch {
      errors.push(`ADMIN_BASE_URL is not a valid URL: ${rawBase}`);
    }
    if (u) {
      const httpOk =
        u.protocol === "http:" &&
        env[ALLOW_HTTP_FLAG] === "1" &&
        LOOPBACK.has(u.hostname);
      if (u.protocol !== "https:" && !httpOk)
        errors.push(`ADMIN_BASE_URL must use https:// (got ${u.protocol}//)`);
      if (u.username || u.password)
        errors.push("ADMIN_BASE_URL must not contain credentials");
      if (u.pathname !== "/" || u.search || u.hash)
        errors.push(
          `ADMIN_BASE_URL must be scheme://host only, no path/query (got ${rawBase})`,
        );
      base = u.origin;
    }
  }

  if (!rawCookie)
    errors.push(
      "ADMIN_COOKIE is not set (copy the full Cookie request header from devtools)",
    );
  else {
    if (/[\r\n]/.test(rawCookie))
      errors.push("ADMIN_COOKIE must be a single line");
    if (!pairs.some((p) => p.name && p.value))
      errors.push("ADMIN_COOKIE has no name=value pair");
    for (const name of requireCookies) {
      if (!pairs.some((p) => p.name === name && p.value))
        errors.push(`ADMIN_COOKIE has no ${name}=... cookie`);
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

export type HttpResult = {
  status: number;
  location: string | null;
  text: string;
  setCookies: string[];
};

export class AdminClient {
  readonly requests: string[] = [];
  private session: NcClient;
  constructor(
    readonly env: AdminEnv,
    private log: (s: string) => void,
  ) {
    this.session = new NcClient(env, log, env.secrets);
  }

  url(p: string, q?: Record<string, string | number>): string {
    const u = new URL(p, this.env.base);
    if (u.origin !== this.env.base)
      throw new Error("cross-origin admin requests are not allowed");
    for (const [k, v] of Object.entries(q ?? {}))
      u.searchParams.set(k, String(v));
    return u.toString();
  }

  async get(
    p: string,
    q?: Record<string, string | number>,
  ): Promise<HttpResult> {
    return this.session.get(p, q);
  }

  postHeaders(): Record<string, string> {
    return {
      Cookie: this.session.cookieHeader(),
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: this.url(PATHS.list),
      Origin: this.env.base,
      "User-Agent": "listing-cli",
    };
  }

  /** The exact create request, with secrets replaced. Used for dry-run output. */
  describePost(body: URLSearchParams): string {
    const h = this.postHeaders();
    h.Cookie = this.session
      .cookieHeader()
      .split(";")
      .map((p) => `${p.trim().split("=")[0]}=${REDACTED}`)
      .join("; ");
    const b = new URLSearchParams(body);
    b.set("csrfmiddlewaretoken", REDACTED);
    return [
      `POST ${this.url(PATHS.create)}`,
      ...Object.entries(h).map(([k, v]) => `  ${k}: ${v}`),
      `  body: ${b.toString().replace(encodeURIComponent(REDACTED), REDACTED)}`,
    ].join("\n");
  }

  async postCreate(body: URLSearchParams): Promise<HttpResult> {
    const token = this.session.getCookie("csrftoken") ?? this.env.csrf;
    if (token) body.set("csrfmiddlewaretoken", token);
    return this.session.post(PATHS.create, body, PATHS.list);
  }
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
export type ListPage = {
  markets: ListedMarket[];
  currencies: Map<number, string>;
  canCreate: boolean;
};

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
  const root = parse(html);
  const currencySelects = root.querySelectorAll(
    'select[name="base_currency"], select[name="quote_currency"]',
  );
  if (!currencySelects.length) return null;
  const currencies = new Map<number, string>();
  for (const sel of currencySelects) {
    for (const o of sel.querySelectorAll("option")) {
      const v = Number(o.getAttribute("value"));
      if (Number.isInteger(v) && v > 0) currencies.set(v, o.text.trim());
    }
  }
  const mainTables = root.querySelectorAll("table").filter((table) => {
    // Do not introduce assumptions about translated column headings. Only the
    // page's outer table is eligible; nested/modal tables contain detail fields.
    for (let parent = table.parentNode; parent; parent = parent.parentNode) {
      if (parent.tagName === "TABLE" || parent.classList.contains("modal"))
        return false;
    }
    return true;
  });
  if (mainTables.length !== 1) return null;
  const mainTable = mainTables[0]!;
  for (const tr of mainTable.querySelectorAll("tbody tr")) {
    let parent = tr.parentNode;
    while (parent && parent.tagName !== "TABLE") parent = parent.parentNode;
    if (parent !== mainTable) continue; // nested detail-modal tables are not market rows
    const tds = tr.querySelectorAll("td");
    if (!tds.length || (tds.length === 1 && tds[0]!.hasAttribute("colspan")))
      continue;
    if (tr.querySelectorAll("td.copy-onclick.highlighted").length !== 1)
      return null;
  }
  const byName = new Map([...currencies].map(([k, v]) => [v, k]));
  const markets: ListedMarket[] = [];
  for (const td of mainTable.querySelectorAll("td.copy-onclick.highlighted")) {
    const id = Number(td.text.trim());
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const edit = root.getElementById(`marketEditModal${id}`);
    const detail = detailRows(root.getElementById(`marketDetailModal${id}`));
    const selected = (name: string) => {
      const v = edit
        ?.querySelector(`select[name="${name}"] option[selected]`)
        ?.getAttribute("value");
      return v ? Number(v) : undefined;
    };
    const base_currency =
      selected("base_currency") ??
      byName.get(detail.get("Base Currency") ?? "");
    const quote_currency =
      selected("quote_currency") ??
      byName.get(detail.get("Quote Currency") ?? "");
    const base_token =
      selected("base_token") ??
      (Number(detail.get("Base Token ID")) || undefined);
    if (
      ![base_currency, quote_currency, base_token].every(
        (value) => Number.isSafeInteger(value) && value! > 0,
      )
    )
      return null;
    markets.push({
      id,
      base_currency,
      quote_currency,
      base_token,
      status: detail.get("Status"),
      side: detail.get("Trade Side"),
      network: detail.get("Network"),
    });
  }
  // node-html-parser's default cleanup deletes form/modal wrappers when the
  // server has mismatched closing tags, but leaves their controls in the tree.
  // Preserve those wrappers for form discovery; keep the proven market-row
  // parser above unchanged. This does not invent a form or bypass permissions.
  const creationRoot = parse(html, { parseNoneClosedTags: true });
  return {
    markets,
    currencies,
    // Identify the operation, not a presentation-specific modal ID.
    canCreate: creationRoot.querySelectorAll("form").some((form) => {
      if ((form.getAttribute("method") ?? "").toLowerCase() !== "post")
        return false;
      const action = form.getAttribute("action");
      if (!action) return false;
      try {
        if (new URL(action, "https://admin.invalid").pathname !== PATHS.create)
          return false;
      } catch {
        return false;
      }
      const names = new Set(
        form
          .querySelectorAll("input, select, textarea")
          .filter((control) => {
            // A malformed outer form must not borrow controls from a nested
            // edit/login form that happens to contain the same field names.
            for (
              let parent = control.parentNode;
              parent;
              parent = parent.parentNode
            ) {
              if (parent.tagName === "FORM") return parent === form;
            }
            return false;
          })
          .map((control) => control.getAttribute("name")),
      );
      return [
        "csrfmiddlewaretoken",
        "base_token",
        "base_currency",
        "quote_currency",
      ].every((name) => names.has(name));
    }),
  };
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

export const MESSAGE_LEVELS: Record<number, string> = {
  10: "debug",
  20: "info",
  25: "success",
  30: "warning",
  40: "error",
};
export type FlashMessage = { level: number; message: string };

/**
 * Reads the messages=... Set-Cookie. Format (django.core.signing.sign_object, compress=True):
 * [ "." if zlib-compressed ] base64url(json) ":" timestamp ":" signature. The signature is NOT verified
 * (we do not have the server's SECRET_KEY); the value is only shown to the operator.
 * JSON items: ["__json_message", is_safedata, level, message, extra_tags?].
 * Returns null when there is no messages cookie, [] when it is being deleted.
 */
export function decodeMessagesCookie(
  setCookies: string[],
): FlashMessage[] | null {
  const header = setCookies.find((c) => c.trimStart().startsWith("messages="));
  if (!header) return null;
  let value = header
    .trimStart()
    .slice("messages=".length)
    .split(";")[0]!
    .trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    value = value
      .slice(1, -1)
      .replace(/\\([0-7]{3})/g, (_, o: string) =>
        String.fromCharCode(parseInt(o, 8)),
      )
      .replace(/\\(.)/g, "$1");
  }
  if (!value) return [];
  let payload = value.split(":")[0]!;
  const compressed = payload.startsWith(".");
  if (compressed) payload = payload.slice(1);
  let buf = Buffer.from(payload, "base64url");
  if (compressed) buf = inflateSync(buf, { maxOutputLength: 1_048_576 });
  const data: unknown = JSON.parse(buf.toString("utf8"));
  if (!Array.isArray(data)) throw new Error("messages cookie is not a list");
  return data
    .filter(
      (m): m is unknown[] => Array.isArray(m) && m[0] === "__json_message",
    )
    .map((m) => ({ level: Number(m[2]), message: String(m[3]) }));
}

export function formatFlash(msgs: FlashMessage[]): string {
  return msgs
    .map((m) => `[${MESSAGE_LEVELS[m.level] ?? m.level}] ${m.message}`)
    .join(" ");
}

export class NcClient {
  private jar: Map<string, string>;
  constructor(
    readonly env: AdminEnv,
    private log: (s: string) => void,
    private secrets: string[],
  ) {
    if (env.cookieJar) {
      this.jar = env.cookieJar;
      return;
    }
    this.jar = env.cookieJar = new Map<string, string>();
    for (const part of env.cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq > 0)
        this.jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
  }

  url(p: string, q?: Record<string, string | number>): string {
    const u = new URL(p, this.env.base);
    if (u.origin !== this.env.base)
      throw new Error("cross-origin admin requests are not allowed");
    for (const [k, v] of Object.entries(q ?? {}))
      u.searchParams.set(k, String(v));
    return u.toString();
  }

  addSecret(v: string) {
    if (v) this.secrets.push(v);
  }

  getCookie(name: string): string | undefined {
    return this.jar.get(name);
  }

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  /** Applies Set-Cookie headers like a browser would (only name/value and deletion matter here). */
  private absorb(setCookies: string[]) {
    for (const sc of setCookies) {
      const [pair = "", ...attrs] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      let value = pair.slice(eq + 1).trim();
      if (value.startsWith('"') && value.endsWith('"'))
        value = value.slice(1, -1);
      const a = attrs.map((x) => x.trim().toLowerCase());
      const expired = a.some(
        (x) =>
          x === "max-age=0" ||
          (x.startsWith("expires=") && Date.parse(x.slice(8)) < Date.now()),
      );
      if (!value || expired) this.jar.delete(name);
      else {
        this.jar.set(name, value);
        if (name !== "messages") this.addSecret(value); // the flash cookie is decoded for the report, not secret
      }
    }
  }

  private headers(referer?: string): Record<string, string> {
    const h: Record<string, string> = {
      Cookie: this.cookieHeader(),
      Accept: "text/html",
      "User-Agent": "listing-cli",
    };
    if (referer)
      Object.assign(h, {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: this.env.base,
        Referer: referer,
      });
    return h;
  }

  async get(
    p: string,
    q?: Record<string, string | number>,
  ): Promise<HttpResult> {
    const url = this.url(p, q);
    const res = await fetch(url, {
      redirect: "manual",
      headers: this.headers(),
      signal: AbortSignal.timeout(30_000),
    });
    const r = await read(res);
    this.absorb(r.setCookies);
    this.log(
      `GET ${url} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`,
    );
    return r;
  }

  /** One POST, never retried, never redirected. Network errors and timeouts are thrown to the caller. */
  async post(
    p: string,
    body: URLSearchParams,
    formPage: string = p,
  ): Promise<HttpResult> {
    const url = this.url(p);
    const referer = this.url(formPage);
    let r: HttpResult;
    try {
      const res = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: this.headers(referer),
        body: body.toString(),
        signal: AbortSignal.timeout(30_000),
      });
      r = await read(res);
    } catch (e) {
      this.log(
        `POST ${url} -> no response (${(e as Error).name}: ${(e as Error).message})`,
      );
      throw e;
    }
    this.absorb(r.setCookies);
    this.log(
      `POST ${url} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`,
    );
    return r;
  }

  /** The exact POST (URL, headers, body) with every cookie value and the CSRF token replaced. */
  describePost(p: string, body: URLSearchParams, formPage: string = p): string {
    const url = this.url(p);
    const h = this.headers(this.url(formPage));
    h.Cookie = [...this.jar.keys()].map((k) => `${k}=${REDACTED}`).join("; ");
    const b = new URLSearchParams(body);
    if (b.has("csrfmiddlewaretoken")) b.set("csrfmiddlewaretoken", REDACTED);
    const bodyText = b
      .toString()
      .split(encodeURIComponent(REDACTED))
      .join(REDACTED);
    return [
      `POST ${url}`,
      ...Object.entries(h).map(([k, v]) => `  ${k}: ${v}`),
      `  body: ${bodyText}`,
    ].join("\n");
  }
}

async function read(res: Response): Promise<HttpResult> {
  return {
    status: res.status,
    location: res.headers.get("location"),
    text: await res.text(),
    setCookies: res.headers.getSetCookie(),
  };
}

// Grounded in that source:
//  - list tables are django-tables2 tables with Persian column headers (tables.py:8-31 NetworkTable,
//    :43-70 CurrencyTable, :83-114 NetworkCurrencyTable), empty text "موردی یافت نشد." (tables.py:70);
//  - the row's detail link is the "مشاهده" button to currencies/<pk>/ or networks/<pk>/
//    (templates/network_currency/currency_table_actions.html:3, network_table_actions.html:3);
//  - the link table's only link is the update button to networkcurrencies/<pk>/update/, shown only with
//    change_networkcurrency (networkcurrency_table_actions.html:3-5); it has NO contract/alias column;
//  - Currency / Network / FK cells render str(obj) = "<symbol> - (<name>)" (models/currency.py:30-31,
//    models/network.py:35-36);
//  - detail fields render as <strong>{verbose_name}:</strong> <span>{value}</span>
//    (currency_detail.html:13-18); the page also carries launch/delete POST forms (:25-38) and the
//    network-link modal POST form to networkcurrencies/create/ (:146-154).
// Still assumed (the shared code is not in the source: exchange.base.back_office tables/templates/
// templatetags): the exact <table> markup of SmallResponsiveTableMeta, that get_verbose_name returns
// Django's default verbose names ("symbol", "ucid", "currency id"), how get_field_value prints None,
// the pager markup (only its <a href="?page=N"> links are read), and the error markup of a re-rendered form. Every
// function below throws HtmlShapeError instead of guessing when the page does not match.
export class HtmlShapeError extends Error {}

// urls.py:9,18,19,22,30-34,35-37 under the "/network-currency/" mount (the mount comes from the guide's
// admin URL; the project's root urls.py is not in the source).
export const NC = {
  networks: "/network-currency/networks/",
  list: "/network-currency/currencies/",
  detail: (pk: number) => `/network-currency/currencies/${pk}/`,
  launch: (pk: number) => `/network-currency/currencies/${pk}/launch/`,
  create: "/network-currency/currencies/create/",
  linkCreate: (pk: number) =>
    `/network-currency/currencies/${pk}/networkcurrencies/create/`,
  linkUpdate: (pk: number) =>
    `/network-currency/networkcurrencies/${pk}/update/`,
} as const;
const CURRENCY_DETAIL_RE = /^\/network-currency\/currencies\/(\d+)\/$/;
// urls.py: currencies/<int:pk>/launch/ (CurrencyLaunchView, POST only, redirects to HTTP_REFERER).
const NETWORK_DETAIL_RE = /^\/network-currency\/networks\/(\d+)\/$/;
const LINK_UPDATE_RE =
  /^\/network-currency\/networkcurrencies\/(\d+)\/update\/$/;

/** Column headers (verbose_name in tables.py) and detail labels (model field names, default verbose_name). */
export const H = {
  symbol: "نماد", // tables.py:12,47
  name: "نام", // tables.py:13,48
  status: "وضعیت", // tables.py:14,49,86
  currencyId: "شناسه ارز", // tables.py:46
  actions: "عملیات", // tables.py:17,52,93
  network: "شبکه", // tables.py:85
  depositEnabled: "واریز فعال", // tables.py:87
} as const;

const norm = (s: string) =>
  s
    .replace(/[\s_]+/g, " ")
    .replace(/:$/, "")
    .trim()
    .toLowerCase();
const EMPTY_CELL = new Set(["", "—", "-", "None"]);
const text = (el: HTMLElement) => el.text.replace(/\s+/g, " ").trim();
const cellValue = (el: HTMLElement) =>
  EMPTY_CELL.has(text(el)) ? "" : text(el);
const pathOf = (href: string) => new URL(href, "http://x").pathname;

export function isLoginPage(html: string): boolean {
  return !!parse(html).querySelector(
    'input[type="password"], input[name="password"]',
  );
}

type Table = {
  el: HTMLElement;
  cols: Map<string, number>;
  rows: HTMLElement[][];
};

/** The single <table> whose header row has all `labels`. Body rows must have one cell per column. */
function findTable(root: HTMLElement, labels: string[], what: string): Table {
  const found: Table[] = [];
  for (const el of root.querySelectorAll("table")) {
    const head = el.querySelector("thead tr") ?? el.querySelector("tr");
    const ths = head?.querySelectorAll("th") ?? [];
    const cols = new Map<string, number>();
    ths.forEach((th, i) => cols.set(norm(th.text), i));
    if (!labels.every((l) => cols.has(norm(l)))) continue;
    const rows: HTMLElement[][] = [];
    for (const tr of el
      .querySelectorAll("tbody tr")
      .filter((tr) => tr !== head)) {
      const tds = tr.querySelectorAll("td");
      if (tds.length === 1 && tds[0]!.getAttribute("colspan")) continue; // empty_text row
      if (tds.length !== ths.length)
        throw new HtmlShapeError(
          `${what}: a row has ${tds.length} cells but the header has ${ths.length}`,
        );
      rows.push(tds);
    }
    found.push({ el, cols, rows });
  }
  if (!found.length)
    throw new HtmlShapeError(
      `${what}: no <table> with header columns ${labels.map((l) => `"${l}"`).join(", ")}`,
    );
  if (found.length > 1)
    throw new HtmlShapeError(
      `${what}: ${found.length} tables have header columns ${labels.join(", ")}`,
    );
  return found[0]!;
}
const cell = (t: Table, tds: HTMLElement[], label: string) =>
  tds[t.cols.get(norm(label))!]!;

/**
 * Pagination. Both list views are AdminListViews with a django-tables2 table (views/network.py:21-27,
 * views/currency.py:29-37) and the detail page configures its link table with RequestConfig
 * (views/currency.py:129-130); none sets per_page/paginate_by/table_pagination in the app source, so
 * django-tables2's defaults apply: ?page=N (the trade-info table on the detail page shares that name).
 * The pager is looked for in the largest ancestor of the table that holds no other <table>. Returns
 * N+1 when the pager links to ?page=N+1, else null; a non-integer page link or a pager that links past
 * N+1 without linking to N+1 is an error.
 */
function nextPage(t: Table, current: number, what: string): number | null {
  let scope = t.el;
  while (
    scope.parentNode &&
    scope.parentNode.querySelectorAll("table").length === 1
  )
    scope = scope.parentNode;
  const pages = new Set<number>();
  for (const a of scope.querySelectorAll("a[href]")) {
    const p = new URL(a.getAttribute("href")!, "http://x").searchParams.get(
      "page",
    );
    if (p === null) continue;
    if (!/^[1-9]\d*$/.test(p))
      throw new HtmlShapeError(
        `${what}: pager link has page="${p}", expected a page number`,
      );
    pages.add(Number(p));
  }
  if (pages.has(current + 1)) return current + 1;
  const ahead = [...pages].filter((p) => p > current + 1);
  if (ahead.length)
    throw new HtmlShapeError(
      `${what}: page ${current} links to page ${Math.min(...ahead)} but not to page ${current + 1}`,
    );
  return null;
}

/** One page of a paginated table: its rows and the next page number (null on the last page). */
export type Paged<T> = { rows: T[]; next: number | null };

/** The pks a row links to via `re` (any cell). Exactly one distinct pk is required. */
function rowPk(tds: HTMLElement[], re: RegExp, what: string): number {
  const pks = new Set<number>();
  for (const td of tds)
    for (const a of td.querySelectorAll("a[href]")) {
      const m = re.exec(pathOf(a.getAttribute("href")!));
      if (m) pks.add(Number(m[1]));
    }
  if (pks.size !== 1)
    throw new HtmlShapeError(
      `${what}: expected one detail link, found ${pks.size}`,
    );
  return [...pks][0]!;
}

export type ListedNetwork = {
  pk: number;
  symbol: string;
  name: string;
  status: string;
};

/** networks/[?page=N] (NetworkTable, tables.py:8-31): pk from the networks/<pk>/ button, symbol and name cells. */
export function parseNetworkList(html: string, page = 1): Paged<ListedNetwork> {
  const what = page === 1 ? "network list" : `network list page ${page}`;
  const t = findTable(
    parse(html),
    [H.symbol, H.name, H.status, H.actions],
    what,
  );
  const rows = t.rows.map((tds, i) => ({
    pk: rowPk(tds, NETWORK_DETAIL_RE, `${what} row ${i + 1}`),
    symbol: text(cell(t, tds, H.symbol)),
    name: text(cell(t, tds, H.name)),
    status: text(cell(t, tds, H.status)),
  }));
  return { rows, next: nextPage(t, page, what) };
}

export type ListedCurrency = {
  pk: number;
  symbol: string;
  currencyId: string;
  status: string;
};

/** currencies/?search=[&page=N] (CurrencyTable, tables.py:43-70): pk from the currencies/<pk>/ button. */
export function parseCurrencyList(
  html: string,
  page = 1,
): Paged<ListedCurrency> {
  const what = page === 1 ? "currency list" : `currency list page ${page}`;
  const t = findTable(
    parse(html),
    [H.currencyId, H.symbol, H.status, H.actions],
    what,
  );
  const rows = t.rows.map((tds, i) => ({
    pk: rowPk(tds, CURRENCY_DETAIL_RE, `${what} row ${i + 1}`),
    symbol: text(cell(t, tds, H.symbol)),
    currencyId: cellValue(cell(t, tds, H.currencyId)),
    status: text(cell(t, tds, H.status)),
  }));
  return { rows, next: nextPage(t, page, what) };
}

/** A row of the detail page's NetworkCurrencyTable: str(network) and, if shown, its update-page pk. */
export type ListedLink = { network: string; status: string; updatePk?: number };
export type CurrencyDetail = {
  symbol: string;
  ucid: string;
  currencyId: string;
  links: ListedLink[];
};

/**
 * currencies/<pk>/[?page=N]: <strong>label:</strong><span>value</span> fields and one page of the
 * network link table; `next` is the link table's next page (null on its last page).
 */
export function parseCurrencyDetail(
  html: string,
  page = 1,
): CurrencyDetail & { next: number | null } {
  const root = parse(html);
  const values = new Map<string, string[]>();
  for (const strong of root.querySelectorAll("strong")) {
    const span = strong.nextElementSibling;
    if (span?.tagName !== "SPAN" || !/:\s*$/.test(strong.text)) continue;
    const k = norm(strong.text);
    values.set(k, [...(values.get(k) ?? []), cellValue(span)]);
  }
  const one = (label: string) => {
    const v = values.get(label) ?? [];
    if (v.length !== 1)
      throw new HtmlShapeError(
        `currency detail: expected one "${label}:" field, found ${v.length}`,
      );
    return v[0]!;
  };
  const what =
    page === 1
      ? "currency detail network table"
      : `currency detail network table page ${page}`;
  const t = findTable(root, [H.network, H.status, H.depositEnabled], what);
  return {
    symbol: one("symbol"),
    ucid: one("ucid"),
    currencyId: one("currency id"),
    links: t.rows.map((tds) => {
      const pks = tds
        .flatMap((td) => td.querySelectorAll("a[href]"))
        .map((a) => LINK_UPDATE_RE.exec(pathOf(a.getAttribute("href")!)))
        .filter((m) => m);
      if (pks.length > 1)
        throw new HtmlShapeError(
          `${what}: a row has more than one update link`,
        );
      return {
        network: text(cell(t, tds, H.network)),
        status: text(cell(t, tds, H.status)),
        updatePk: pks[0] ? Number(pks[0][1]) : undefined,
      };
    }),
    next: nextPage(t, page, what),
  };
}

export type Option = { value: string; text: string; selected: boolean };
export type FormInfo = {
  action: string;
  csrf: string;
  names: Set<string>;
  values: Map<string, string>;
  options: Map<string, Option[]>;
};

/**
 * The single POST form that has a csrfmiddlewaretoken and every name in `required` (and, if given, posts
 * to `action`). Pages with several POST forms (the currency detail page) are handled this way.
 */
export function parseForm(
  html: string,
  required: string[],
  what: string,
  action?: string,
): FormInfo {
  const root = parse(html);
  const forms = root
    .querySelectorAll("form")
    .filter((f) => (f.getAttribute("method") ?? "").toLowerCase() === "post");
  const infos = forms.map((f): FormInfo => {
    const names = new Set<string>();
    const values = new Map<string, string>();
    const options = new Map<string, Option[]>();
    for (const el of f.querySelectorAll("input, select, textarea")) {
      const n = el.getAttribute("name");
      if (!n) continue;
      names.add(n);
      if (el.tagName === "INPUT") values.set(n, el.getAttribute("value") ?? "");
      if (el.tagName === "TEXTAREA") values.set(n, el.text);
      if (el.tagName === "SELECT") {
        options.set(
          n,
          el.querySelectorAll("option").map((o) => ({
            value: o.getAttribute("value") ?? "",
            text: text(o),
            selected: o.hasAttribute("selected"),
          })),
        );
      }
    }
    return {
      action: f.getAttribute("action") ?? "",
      csrf: values.get("csrfmiddlewaretoken") ?? "",
      names,
      values,
      options,
    };
  });
  const ok = infos.filter(
    (i) =>
      i.csrf &&
      required.every((n) => i.names.has(n)) &&
      (action === undefined || pathOf(i.action || "/") === action),
  );
  if (ok.length === 1) return ok[0]!;
  if (ok.length > 1)
    throw new HtmlShapeError(`${what}: ${ok.length} POST forms match`);
  const best = infos.find(
    (i) =>
      i.csrf && (action === undefined || pathOf(i.action || "/") === action),
  );
  const missing = best
    ? required.filter((n) => !best.names.has(n))
    : [action ? `a POST form with action ${action}` : "csrfmiddlewaretoken"];
  throw new HtmlShapeError(
    `${what}: no POST form with csrfmiddlewaretoken and fields ${required.join(", ")} (missing: ${missing.join(", ")})`,
  );
}

/** Network pks offered by a plain <select> (CurrencyForm.default_network is forms.Select, forms.py:42-44). */
export function selectValues(
  form: FormInfo,
  field: string,
  what: string,
): Set<number> {
  const opts = form.options.get(field);
  if (!opts) throw new HtmlShapeError(`${what}: "${field}" is not a <select>`);
  return new Set(
    opts.filter((o) => /^\d+$/.test(o.value)).map((o) => Number(o.value)),
  );
}

export type LinkEdit = {
  network: number;
  contract_address: string;
  alias: string;
};

/**
 * networkcurrencies/<pk>/update/ (NetworkCurrencyUpdateView, views/network_currency.py:54-76, form
 * NetworkCurrencyEditForm, forms.py:126-130): the instance's network (the disabled select's selected
 * option), contract_address and alias. A null CharField renders as an empty value.
 */
export function parseLinkEdit(html: string, pk: number): LinkEdit {
  const what = `network link ${pk} edit form`;
  const f = parseForm(html, ["network", "contract_address", "alias"], what);
  const sel = (f.options.get("network") ?? []).filter(
    (o) => o.selected && /^\d+$/.test(o.value),
  );
  if (sel.length !== 1)
    throw new HtmlShapeError(
      `${what}: expected one selected network option, found ${sel.length}`,
    );
  return {
    network: Number(sel[0]!.value),
    contract_address: f.values.get("contract_address") ?? "",
    alias: f.values.get("alias") ?? "",
  };
}

/**
 * Form errors from a 200 re-render. The templates use django-bootstrap4 (currency_detail.html:152
 * bootstrap_form), whose field errors are div.invalid-feedback next to an .is-invalid control and whose
 * non-field errors are .alert-danger; Django's plain ul.errorlist is also read. Unverified against the
 * generic create template (not in the source).
 */
export function parseFormErrors(html: string): string[] {
  const root = parse(html);
  const out: string[] = [];
  const nameNear = (el: HTMLElement): string | undefined => {
    for (
      let scope: HTMLElement | null = el.parentNode;
      scope;
      scope = scope.parentNode
    ) {
      const named = scope
        .querySelectorAll("input[name], select[name], textarea[name]")
        .filter((e) => e.getAttribute("type") !== "hidden");
      if (named.length === 1) return named[0]!.getAttribute("name")!;
      if (named.length > 1) return undefined;
    }
    return undefined;
  };
  for (const ul of root.querySelectorAll("ul.errorlist")) {
    const field = ul.classList.contains("nonfield")
      ? "(form)"
      : (/^id_(.+)_error$/.exec(ul.id ?? "")?.[1] ?? nameNear(ul));
    for (const m of ul.querySelectorAll("li").map(text).filter(Boolean))
      out.push(`${field ?? "(unknown field)"}: ${m}`);
  }
  for (const div of root.querySelectorAll(".invalid-feedback")) {
    const m = text(div);
    if (m) out.push(`${nameNear(div) ?? "(unknown field)"}: ${m}`);
  }
  for (const div of root.querySelectorAll("form .alert-danger")) {
    const m = text(div);
    if (m) out.push(`(form): ${m}`);
  }
  return out;
}

export function titleOf(html: string): string {
  return parse(html).querySelector("title")?.text.trim() ?? "";
}

// ---- listing batch writes -----------------------------------------------------

export const MARKET_STATUS = {
  available: 1,
  unavailable: 2,
  delisted: 3,
} as const;
export const MARKET_SIDE = {
  both: 1,
  buy_only: 2,
  sell_only: 3,
  closed: 4,
} as const;
export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export type Status =
  | "created"
  | "skipped"
  | "failed"
  | "failed-unknown"
  | "would-create";
export type Row = {
  token: string;
  step: string;
  status: Status;
  detail: string;
};

export class StepAbort extends Error {}

const CURRENCY_FIELDS = [
  "symbol",
  "name",
  "display_precision",
  "ucid",
  "binance_symbol",
  "scale",
  "default_network",
];
const MAX_PAGES = 50;
const UNKNOWN =
  "outcome UNKNOWN: the row may or may not exist. Check the admin before re-running (a re-run checks first); not retried";

type Result = { status: Status; detail: string };
const fail = (detail: string): Result => ({ status: "failed", detail });
const skip = (detail: string): Result => ({ status: "skipped", detail });

async function ncPage(
  client: NcClient,
  p: string,
  q?: Record<string, string>,
  perm?: string,
): Promise<string> {
  const r = await client.get(p, q);
  const where = `GET ${client.url(p, q)}`;
  if (r.status === 200 && !isLoginPage(r.text)) return r.text;
  if (r.status === 200)
    throw new StepAbort(`${SESSION_ERROR} (${where} showed a login form)`);
  const loc = r.location ? ` -> ${r.location}` : "";
  if (r.location && /login/i.test(r.location))
    throw new StepAbort(
      `${SESSION_ERROR} (${where} returned ${r.status}${loc})`,
    );
  throw new StepAbort(
    `${where} returned ${r.status}${loc}: ${SESSION_ERROR}, or the account lacks ${perm ?? "the view permission"}, or the id/route is wrong`,
  );
}

function shape<T>(fn: () => T, url: string): T {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof HtmlShapeError)) throw e;
    throw new StepAbort(
      `page not recognised (${url}): ${(e as Error).message}`,
    );
  }
}

async function allPages<T>(
  client: NcClient,
  p: string,
  q: Record<string, string>,
  perm: string,
  what: string,
  parsePage: (html: string, page: number) => Paged<T>,
  key: (row: T) => string | undefined,
  log: (s: string) => void,
): Promise<{ rows: T[] }> {
  const rows: T[] = [];
  const keys = new Set<string>();
  const seenPages = new Map<string, number>();
  for (let n = 1; ; ) {
    const query = n === 1 ? q : { ...q, page: String(n) };
    const html = await ncPage(client, p, query, perm);
    const url = client.url(p, query);
    const r = shape(() => parsePage(html, n), url);
    const sig = JSON.stringify(r.rows);
    const same = seenPages.get(sig);
    if (same !== undefined)
      throw new StepAbort(
        `page not recognised (${url}): ${what} page ${n} has the same rows as page ${same} (page loop); not guessing`,
      );
    seenPages.set(sig, n);
    for (const row of r.rows) {
      const k = key(row);
      if (k !== undefined && keys.has(k))
        throw new StepAbort(
          `page not recognised (${url}): ${what} page ${n} repeats ${k} from an earlier page; re-run`,
        );
      if (k !== undefined) keys.add(k);
      rows.push(row);
    }
    if (r.next === null) return { rows };
    if (n >= MAX_PAGES)
      throw new StepAbort(
        `${what} has more than ${MAX_PAGES} pages; refusing to read further, nothing sent`,
      );
    n = r.next;
  }
}

export type BatchCurrency = {
  symbol: string;
  name: string;
  ucid: number;
  display_precision: number;
  scale: number;
  binance_symbol?: string;
};

async function findCurrency(
  client: NcClient,
  c: BatchCurrency,
  log: (s: string) => void,
): Promise<{ pk?: number; note?: string; error?: string }> {
  const { rows } = await allPages(
    client,
    NC.list,
    { search: c.symbol },
    "network_currency.view_currency",
    `currency search "${c.symbol}"`,
    parseCurrencyList,
    (r) => `currency pk=${r.pk}`,
    log,
  );
  const pks = [
    ...new Set(
      rows
        .filter((r) => r.symbol.toLowerCase() === c.symbol.toLowerCase())
        .map((r) => r.pk),
    ),
  ];
  if (pks.length > 1)
    return {
      error: `${pks.length} currencies have symbol "${c.symbol}" (case-insensitive): pks ${pks.join(", ")}; resolve by hand`,
    };
  if (!pks.length) return {};
  const pk = pks[0]!;
  const html = await ncPage(
    client,
    NC.detail(pk),
    undefined,
    "network_currency.view_currency_detail",
  );
  const d = shape(
    () => parseCurrencyDetail(html, 1),
    client.url(NC.detail(pk)),
  );
  if (d.symbol.toLowerCase() !== c.symbol.toLowerCase())
    return {
      error: `currency pk=${pk}: list shows symbol "${c.symbol}" but the detail page shows "${d.symbol}"; check by hand`,
    };
  if (d.ucid !== String(c.ucid))
    return {
      error: `conflict: currency pk=${pk} "${d.symbol}" already exists with ucid ${d.ucid || "(blank)"}, batch has ucid ${c.ucid}; not creating a duplicate`,
    };
  const caseNote =
    d.symbol !== c.symbol ? ` (admin spells the symbol "${d.symbol}")` : "";
  return {
    pk,
    note: `exists: pk=${pk} ucid=${d.ucid} currency_id=${d.currencyId || "none (not launched)"}${caseNote}`,
  };
}

function currencyBody(csrf: string, c: BatchCurrency): URLSearchParams {
  const b = new URLSearchParams();
  b.set("csrfmiddlewaretoken", csrf);
  b.set("symbol", c.symbol);
  b.set("name", c.name);
  b.set("display_precision", String(c.display_precision));
  b.set("ucid", String(c.ucid));
  b.set("binance_symbol", c.binance_symbol ?? "");
  b.set("scale", String(c.scale));
  return b;
}

async function ncSubmit(
  client: NcClient,
  p: string,
  body: URLSearchParams,
  formPage: string,
  expected: string,
  perm: string,
): Promise<{ result?: Result; flash: string; msgs: FlashMessage[] }> {
  let r: HttpResult;
  try {
    r = await client.post(p, body, formPage);
  } catch (e) {
    return {
      result: {
        status: "failed-unknown",
        detail: `no response (${(e as Error).message}); ${UNKNOWN}`,
      },
      flash: "",
      msgs: [],
    };
  }
  let flash = "";
  let msgs: FlashMessage[] = [];
  try {
    msgs = decodeMessagesCookie(r.setCookies) ?? [];
    if (msgs.length) flash = ` ${formatFlash(msgs)}`;
  } catch {
    /* flash is informational */
  }
  const out = (result?: Result) => ({ result, flash, msgs });
  if (r.status >= 500)
    return out({
      status: "failed-unknown",
      detail: `HTTP ${r.status}; ${UNKNOWN}${flash}`,
    });
  if (r.status === 302 || r.status === 303) {
    const to = r.location ? new URL(r.location, client.env.base) : undefined;
    if (to && /login/i.test(to.pathname))
      return out(fail(`${SESSION_ERROR} (POST redirected to ${r.location})`));
    if (to && to.origin === client.env.base && to.pathname === expected)
      return out();
    return out(
      fail(
        `POST redirected to ${r.location ?? "(no Location)"}, expected ${expected}; not treated as success${flash}`,
      ),
    );
  }
  if (r.status === 200) {
    if (isLoginPage(r.text))
      return out(fail(`${SESSION_ERROR} (POST answered with a login form)`));
    const errs = parseFormErrors(r.text);
    if (errs.length)
      return out(
        fail(`form rejected (nothing created):\n${errs.join("\n")}${flash}`),
      );
    return out(
      fail(
        `POST answered 200 with no recognisable form errors (title "${titleOf(r.text)}"); not treated as success${flash}`,
      ),
    );
  }
  if (r.status === 403 || r.status === 404 || r.status === 405) {
    return out(
      fail(
        `HTTP ${r.status}${titleOf(r.text) ? ` (${titleOf(r.text)})` : ""}: check CSRF, the session, the ${perm} permission${flash}`,
      ),
    );
  }
  return out(fail(`unexpected HTTP ${r.status}${flash}`));
}

export async function runCurrencyStep(
  currencies: BatchCurrency[],
  admin: AdminEnv,
  apply: boolean,
  secrets: string[],
  log: (s: string) => void,
): Promise<{ rows: Row[]; failed: boolean }> {
  const client = new NcClient(admin, log, secrets);
  type Plan = {
    c: BatchCurrency;
    pk?: number;
    existing?: string;
    body?: URLSearchParams;
    error?: string;
    result?: Result;
  };
  const plans: Plan[] = [];
  for (const [i, c] of currencies.entries()) {
    log(`currency [${i + 1}/${currencies.length}] ${c.symbol} ...`);
    const p: Plan = { c };
    plans.push(p);
    const found = await findCurrency(client, c, log);
    if (found.error) p.error = found.error;
    else if (found.pk !== undefined) {
      p.pk = found.pk;
      p.existing = found.note;
    } else {
      const html = await ncPage(
        client,
        NC.create,
        undefined,
        "network_currency.add_currency",
      );
      const form = shape(
        () => parseForm(html, CURRENCY_FIELDS, "currency create form"),
        client.url(NC.create),
      );
      client.addSecret(form.csrf);
      p.body = currencyBody(form.csrf, c);
    }
  }
  const blocked = plans.some((p) => p.error);
  if (blocked || !apply) {
    const note = blocked ? "\n[not sent: batch has failures]" : "";
    for (const p of plans) {
      if (p.error) p.result = fail(p.error);
      else if (p.existing) p.result = skip(p.existing);
      else {
        p.result = {
          status: "would-create",
          detail: `name="${p.c.name}" ucid=${p.c.ucid} display_precision=${p.c.display_precision} scale=${p.c.scale}${note}`,
        };
        if (!blocked && p.body)
          log(
            `\n[dry-run] ${p.c.symbol}: would send\n${client.describePost(NC.create, p.body, NC.create)}`,
          );
      }
    }
    return {
      rows: plans.map((p) => ({
        token: p.c.symbol,
        step: "currency",
        status: p.result!.status,
        detail: p.result!.detail,
      })),
      failed: blocked,
    };
  }
  let stopped = false;
  for (const p of plans) {
    let submitted = false;
    try {
      if (p.existing) p.result = skip(p.existing);
      else if (stopped)
        p.result = {
          status: "would-create",
          detail: `[not sent: stopped after an earlier failure]`,
        };
      else {
        const html = await ncPage(
          client,
          NC.create,
          undefined,
          "network_currency.add_currency",
        );
        const form = shape(
          () => parseForm(html, CURRENCY_FIELDS, "currency create form"),
          client.url(NC.create),
        );
        client.addSecret(form.csrf);
        p.body!.set("csrfmiddlewaretoken", form.csrf);
        submitted = true;
        const out = await ncSubmit(
          client,
          NC.create,
          p.body!,
          NC.create,
          NC.list,
          "network_currency.add_currency",
        );
        if (out.result) {
          p.result = out.result;
          stopped = true;
          continue;
        }
        const found = await findCurrency(client, p.c, log);
        if (found.error || found.pk === undefined)
          p.result = {
            status: "failed-unknown",
            detail: `POST redirected but verification failed: ${found.error ?? "not listed"}; ${UNKNOWN}${out.flash}`,
          };
        else
          p.result = {
            status: "created",
            detail: `pk=${found.pk} (draft)${out.flash}`,
          };
        if (p.result.status !== "created") stopped = true;
      }
    } catch (e) {
      p.result = submitted
        ? {
            status: "failed-unknown",
            detail: `currency verification failed: ${(e as Error).message}; ${UNKNOWN}`,
          }
        : fail(`currency step stopped before POST: ${(e as Error).message}`);
      stopped = true;
    }
  }
  return {
    rows: plans.map((p) => ({
      token: p.c.symbol,
      step: "currency",
      status: p.result!.status,
      detail: p.result!.detail,
    })),
    failed: plans.some(
      (p) =>
        p.result!.status === "failed" || p.result!.status === "failed-unknown",
    ),
  };
}

export type BatchMarket = {
  base_currency: string;
  quote_currency: string;
  contract_address: string;
  network: string;
  decimals?: number;
  status: keyof typeof MARKET_STATUS;
  side: keyof typeof MARKET_SIDE;
  is_prelaunch: boolean;
  default_slippage_pct: number;
};

/** The one list row whose symbol equals `symbol` (case-insensitive); `row` is undefined when none is listed. */
async function findListedCurrency(
  client: NcClient,
  symbol: string,
  log: (s: string) => void,
): Promise<{ row?: ListedCurrency } | { error: string }> {
  const { rows } = await allPages(
    client,
    NC.list,
    { search: symbol },
    "network_currency.view_currency",
    `currency search "${symbol}"`,
    parseCurrencyList,
    (r) => `currency pk=${r.pk}`,
    log,
  );
  const hits = rows.filter(
    (r) => r.symbol.toLowerCase() === symbol.toLowerCase(),
  );
  const pks = [...new Set(hits.map((r) => r.pk))];
  if (pks.length > 1)
    return {
      error: `${pks.length} currencies have symbol "${symbol}" (case-insensitive): pks ${pks.join(", ")}; resolve by hand`,
    };
  return { row: hits.find((r) => r.pk === pks[0]) };
}

const launchedId = (row: ListedCurrency): number | undefined =>
  /^[1-9]\d*$/.test(row.currencyId) ? Number(row.currencyId) : undefined;

export async function resolveCurrencyIdBySymbol(
  client: NcClient,
  symbol: string,
  log: (s: string) => void,
): Promise<
  { currencyId: number; pk: number; adminSymbol: string } | { error: string }
> {
  const found = await findListedCurrency(client, symbol, log);
  if ("error" in found) return found;
  const row = found.row;
  if (!row)
    return {
      error: `currency ${symbol} was not found in the network_currency list`,
    };
  if (row.status.trim().toLowerCase() !== "active")
    return {
      error: `currency ${symbol} has status ${row.status}; an active quote/base currency is required`,
    };
  const id = launchedId(row);
  if (id === undefined)
    return {
      error: `currency ${symbol} not launched yet: launch it in the panel first`,
    };
  return { currencyId: id, pk: row.pk, adminSymbol: row.symbol };
}

/**
 * What the launch step learned about a batch currency, keyed by lower-cased symbol, for the market step:
 * the currency_id to use, a launch that would happen in this run (dry run), or why it is not launched.
 */
export type LaunchState =
  | { currencyId: number }
  | { pending: string }
  | { error: string };

/**
 * Launch step (CurrencyLaunchView, views/currency.py; repo.launch_currency, repositories/network_currency.py:484):
 * draft -> POST currencies/<pk>/launch/ (only with apply), then re-read the list and require status Active with a
 * numeric currency_id. Active with a currency_id -> skipped. Any other status -> failed, nothing sent.
 * `currencyRows` are this run's currency-step rows, so a currency that failed to be created is not launched and a
 * currency that would be created by this (dry) run reports would-create here too.
 */
export async function runLaunchStep(
  currencies: BatchCurrency[],
  currencyRows: Row[],
  admin: AdminEnv,
  apply: boolean,
  secrets: string[],
  log: (s: string) => void,
): Promise<{
  rows: Row[];
  failed: boolean;
  launched: Map<string, LaunchState>;
}> {
  const client = new NcClient(admin, log, secrets);
  const launched = new Map<string, LaunchState>();
  const rows: Row[] = [];
  const perm = "network_currency.launch_currency";
  let stopped = false;
  const done = (c: BatchCurrency, r: Result, state: LaunchState) => {
    rows.push({
      token: c.symbol,
      step: "launch",
      status: r.status,
      detail: r.detail,
    });
    launched.set(c.symbol.toLowerCase(), state);
    if (r.status === "failed" || r.status === "failed-unknown") stopped = true;
  };
  for (const [i, c] of currencies.entries()) {
    log(`launch [${i + 1}/${currencies.length}] ${c.symbol} ...`);
    let submitted = false;
    try {
      const curRow = currencyRows.find((r) => r.token === c.symbol);
      if (
        curRow &&
        (curRow.status === "failed" || curRow.status === "failed-unknown")
      ) {
        done(c, fail("currency step failed for this currency; not launching"), {
          error: "currency step failed",
        });
        continue;
      }
      const found = await findListedCurrency(client, c.symbol, log);
      if ("error" in found) {
        done(c, fail(found.error), { error: found.error });
        continue;
      }
      const row = found.row;
      if (!row) {
        if (!apply && curRow?.status === "would-create") {
          const req = client
            .describePost(
              NC.launch(0),
              new URLSearchParams({ csrfmiddlewaretoken: REDACTED }),
              NC.detail(0),
            )
            .split("/0/")
            .join("/<pk>/");
          log(
            `\n[dry-run] ${c.symbol}: would send (after the currency is created; <pk> is assigned then)\n${req}`,
          );
          done(
            c,
            {
              status: "would-create",
              detail: "would launch after the currency step creates it (draft)",
            },
            {
              pending: `${c.symbol} would be created and launched by this run`,
            },
          );
        } else
          done(
            c,
            fail(
              `currency ${c.symbol} is not in the network_currency list; nothing to launch`,
            ),
            { error: "not listed" },
          );
        continue;
      }
      const status = row.status.trim().toLowerCase();
      const id = launchedId(row);
      if (status === "active" && id !== undefined) {
        done(c, skip(`already active: pk=${row.pk} currency_id=${id}`), {
          currencyId: id,
        });
        continue;
      }
      if (status !== "draft") {
        const why = `currency pk=${row.pk} has status "${row.status || "(blank)"}"${id === undefined ? " and no currency_id" : ` currency_id=${id}`}; only drafts are launched, not touching it`;
        done(c, fail(why), { error: why });
        continue;
      }
      const html = await ncPage(
        client,
        NC.detail(row.pk),
        undefined,
        "network_currency.view_currency_detail",
      );
      let form: FormInfo;
      try {
        form = parseForm(html, [], "currency launch form", NC.launch(row.pk));
      } catch (e) {
        if (!(e instanceof HtmlShapeError)) throw e;
        const why = `currency pk=${row.pk} is a draft but its detail page has no launch form (the account may lack ${perm}): ${e.message}`;
        done(c, fail(why), { error: why });
        continue;
      }
      client.addSecret(form.csrf);
      const body = new URLSearchParams({ csrfmiddlewaretoken: form.csrf });
      if (!apply || stopped) {
        const note = stopped
          ? "\n[not sent: stopped after an earlier failure]"
          : "";
        if (!stopped)
          log(
            `\n[dry-run] ${c.symbol}: would send\n${client.describePost(NC.launch(row.pk), body, NC.detail(row.pk))}`,
          );
        done(
          c,
          {
            status: "would-create",
            detail: `would launch draft pk=${row.pk}${note}`,
          },
          { pending: `${c.symbol} would be launched by this run` },
        );
        continue;
      }
      // The view redirects to HTTP_REFERER, so the Referer (the detail page) is also the expected Location.
      submitted = true;
      const out = await ncSubmit(
        client,
        NC.launch(row.pk),
        body,
        NC.detail(row.pk),
        NC.detail(row.pk),
        perm,
      );
      if (out.result) {
        done(c, out.result, { error: out.result.detail });
        continue;
      }
      if (out.msgs.some((m) => m.level >= 40)) {
        const why = `launch rejected:${out.flash}`;
        done(c, fail(why), { error: why });
        continue;
      }
      const again = await findListedCurrency(client, c.symbol, log);
      const after = "error" in again ? undefined : again.row;
      const newId = after ? launchedId(after) : undefined;
      if (
        after &&
        after.status.trim().toLowerCase() === "active" &&
        newId !== undefined
      ) {
        done(
          c,
          {
            status: "created",
            detail: `launched: pk=${row.pk} currency_id=${newId}${out.flash}`,
          },
          { currencyId: newId },
        );
      } else {
        const seen =
          "error" in again
            ? again.error
            : after
              ? `status "${after.status}" currency_id=${after.currencyId || "(none)"}`
              : "not listed";
        const why = `launch POST redirected back (candidate success) but the re-check shows ${seen}${out.flash}`;
        done(c, fail(why), { error: why });
      }
    } catch (e) {
      const why = `launch ${submitted ? "verification" : "check"} failed: ${(e as Error).message}${submitted ? `; ${UNKNOWN}` : ""}`;
      done(
        c,
        { status: submitted ? "failed-unknown" : "failed", detail: why },
        { error: why },
      );
    }
  }
  return {
    rows,
    failed: rows.some(
      (r) => r.status === "failed" || r.status === "failed-unknown",
    ),
    launched,
  };
}

async function listPair(
  client: AdminClient,
  baseId: number,
  quoteId: number,
): Promise<ListPage> {
  const r = await client.get(PATHS.list, {
    base_currency: baseId,
    quote_currency: quoteId,
  });
  if (r.status !== 200)
    throw new StepAbort(
      `${SESSION_ERROR} (list returned ${r.status}${r.location ? ` -> ${r.location}` : ""})`,
    );
  const page = parseListPage(r.text);
  if (!page)
    throw new StepAbort(
      `${SESSION_ERROR} (list page did not contain the market filter form)`,
    );
  return page;
}

function buildMarketBody(
  csrf: string,
  m: BatchMarket,
  baseId: number,
  quoteId: number,
  tokenId: number,
  native: number,
): URLSearchParams {
  const needsQuote = native !== quoteId;
  if (needsQuote)
    throw new Error(
      `quote_contract_address is required: token native_currency ${native} != quote_currency ${quoteId}`,
    );
  const b = new URLSearchParams();
  b.set("csrfmiddlewaretoken", csrf);
  b.set("status", String(MARKET_STATUS[m.status]));
  if (m.is_prelaunch) b.set("is_prelaunch", "on");
  b.set("side", String(MARKET_SIDE[m.side]));
  b.set("base_token", String(tokenId));
  b.set("base_currency", String(baseId));
  b.set("quote_currency", String(quoteId));
  b.set("quote_contract_address", "");
  b.set("default_slippage_pct", String(m.default_slippage_pct));
  return b;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new StepAbort(`${SESSION_ERROR} (${what} did not return JSON)`);
  }
}

export async function resolveToken(
  client: AdminClient,
  contract: string,
  network: string,
  quoteCurrencyId: number,
  decimals?: number,
): Promise<{ id: number; native: number; note: string }> {
  const r = await client.get(PATHS.autocomplete, { q: contract });
  if (r.status !== 200)
    throw new StepAbort(`${SESSION_ERROR} (autocomplete returned ${r.status})`);
  const payload = parseJson(r.text, "autocomplete") as {
    results?: AutocompleteItem[];
  } | null;
  if (!payload || !Array.isArray(payload.results))
    throw new Error("autocomplete response must contain a results array");
  const results = payload.results;
  const evm = EVM_ADDRESS_RE.test(contract);
  const same = (a: string) =>
    evm ? a.toLowerCase() === contract.toLowerCase() : a === contract;
  const candidates = results.filter(
    (t) =>
      same(String(t.contract_address ?? "")) &&
      t.native_currency === quoteCurrencyId,
  );
  const net = canonicalNetwork(network);
  const hits = candidates.filter(
    (t) => canonicalNetwork(networkOf(t) ?? "") === net,
  );
  const want = `contract ${contract} native_currency ${quoteCurrencyId} network ${network.trim()}`;
  const seen = `networks seen: ${candidates.map((h) => networkOf(h) ?? "?").join(", ") || "none"}`;
  if (!hits.length) throw new Error(`no alpha token matches ${want} (${seen})`);
  if (hits.length > 1) {
    throw new Error(
      `${hits.length} alpha tokens match ${want}: ${hits.map((h) => `"${h.text}"`).join("; ")}`,
    );
  }
  const t = hits[0]!;
  if (!Number.isSafeInteger(t.id) || t.id <= 0)
    throw new Error("alpha token has an invalid id");
  if (
    decimals !== undefined &&
    (!/^\d+$/.test(String(t.precision)) || Number(t.precision) !== decimals)
  )
    throw new Error(
      `token ${t.id} precision ${t.precision} conflicts with CSV decimals ${decimals}`,
    );
  if (!Number.isInteger(t.native_currency))
    throw new Error(`token ${t.id} has no native_currency`);
  const tnet = networkOf(t);
  return {
    id: t.id,
    native: t.native_currency!,
    note: `base_token=${t.id} ("${t.text}"${tnet ? `, network=${tnet}` : ""}, native_currency=${t.native_currency})`,
  };
}

export async function runMarketStep(
  markets: BatchMarket[],
  admin: AdminEnv,
  apply: boolean,
  secrets: string[],
  log: (s: string) => void,
  launched: Map<string, LaunchState> = new Map(),
): Promise<{ rows: Row[]; failed: boolean }> {
  const client = new AdminClient(admin, log);
  const nc = new NcClient(admin, log, secrets);
  type Plan = {
    m: BatchMarket;
    label: string;
    baseId?: number;
    quoteId?: number;
    pending?: string;
    existing?: ListedMarket;
    body?: URLSearchParams;
    tokenNote?: string;
    error?: string;
    result?: Result;
  };
  const plans: Plan[] = [];
  // Launch-step outcomes first, so a currency launched in this run uses its fresh currency_id.
  const resolved = new Map<string, LaunchState>();
  for (const [k, v] of launched)
    resolved.set(
      k,
      "error" in v ? { error: `currency ${k} not launched (${v.error})` } : v,
    );
  for (const m of markets) {
    const plan: Plan = { m, label: `${m.base_currency}/${m.quote_currency}` };
    plans.push(plan);
    for (const [field, sym] of [
      ["base", m.base_currency],
      ["quote", m.quote_currency],
    ] as const) {
      const key = sym.toLowerCase();
      let hit = resolved.get(key);
      if (!hit) {
        const r = await resolveCurrencyIdBySymbol(nc, sym, log);
        hit = "error" in r ? { error: r.error } : { currencyId: r.currencyId };
        resolved.set(key, hit);
        if (!("error" in hit))
          log(`resolved currency "${sym}" -> ${hit.currencyId}`);
      }
      if ("error" in hit)
        plan.error = (plan.error ? `${plan.error}; ` : "") + hit.error;
      else if ("pending" in hit && field === "quote")
        plan.error = "quote currency must already be active before this batch";
      else if ("pending" in hit)
        plan.pending = (plan.pending ? `${plan.pending}; ` : "") + hit.pending;
      else if (field === "base") plan.baseId = hit.currencyId;
      else plan.quoteId = hit.currencyId;
    }
    if (
      plan.baseId !== undefined &&
      plan.quoteId !== undefined &&
      plan.baseId === plan.quoteId
    )
      plan.error = `base_currency and quote_currency both resolve to ${plan.baseId}`;
  }
  const pairPlans = new Map<string, Plan[]>();
  for (const plan of plans) {
    const key = `${plan.m.base_currency.toLowerCase()}\n${plan.m.quote_currency.toLowerCase()}`;
    const group = pairPlans.get(key) ?? [];
    group.push(plan);
    pairPlans.set(key, group);
  }
  for (const group of pairPlans.values())
    if (group.length > 1) {
      for (const plan of group)
        plan.error =
          "duplicate market pair across batch rows; choose one network/token per base/quote pair";
    }
  const idPairs = new Map<string, Plan[]>();
  for (const plan of plans)
    if (plan.baseId !== undefined && plan.quoteId !== undefined) {
      const key = `${plan.baseId}/${plan.quoteId}`,
        group = idPairs.get(key) ?? [];
      group.push(plan);
      idPairs.set(key, group);
    }
  for (const group of idPairs.values())
    if (group.length > 1) {
      for (const plan of group)
        plan.error =
          "duplicate market pair after resolving currency IDs; choose one network/token";
    }
  for (const [i, plan] of plans.entries()) {
    log(`market [${i + 1}/${plans.length}] ${plan.label} ...`);
    if (plan.pending && !plan.error) {
      // No currency_id yet, so no list check or body; only the token lookup can be checked now.
      if (plan.quoteId !== undefined) {
        try {
          plan.tokenNote = (
            await resolveToken(
              client,
              plan.m.contract_address,
              plan.m.network,
              plan.quoteId,
              plan.m.decimals,
            )
          ).note;
        } catch (e) {
          plan.error = (e as Error).message;
        }
      }
      continue;
    }
    if (plan.error || plan.baseId === undefined || plan.quoteId === undefined)
      continue;
    const page = await listPair(client, plan.baseId, plan.quoteId);
    plan.label = `${page.currencies.get(plan.baseId) ?? plan.baseId}/${page.currencies.get(plan.quoteId) ?? plan.quoteId} (${plan.baseId}/${plan.quoteId})`;
    const exact = page.markets.filter(
      (r) =>
        r.base_currency === plan.baseId && r.quote_currency === plan.quoteId,
    );
    if (exact.length > 1) {
      plan.error = "multiple existing markets have this pair; inspect admin";
      continue;
    }
    if (exact.length) {
      try {
        const token = await resolveToken(
          client,
          plan.m.contract_address,
          plan.m.network,
          plan.quoteId,
          plan.m.decimals,
        );
        if (exact[0]!.base_token !== token.id)
          plan.error = `existing market id=${exact[0]!.id} uses base_token=${exact[0]!.base_token}; requested token=${token.id}; not editing`;
        else plan.existing = exact[0];
      } catch (e) {
        plan.error = (e as Error).message;
      }
      continue;
    }
    if (!page.canCreate) {
      plan.error =
        "no POST market-create form with CSRF/base_token/base_currency/quote_currency controls was found in server HTML; check create permission or whether the form is loaded by JavaScript";
      continue;
    }
    try {
      const tok = await resolveToken(
        client,
        plan.m.contract_address,
        plan.m.network,
        plan.quoteId,
        plan.m.decimals,
      );
      plan.tokenNote = tok.note;
      plan.body = buildMarketBody(
        admin.csrf,
        plan.m,
        plan.baseId,
        plan.quoteId,
        tok.id,
        tok.native,
      );
    } catch (e) {
      plan.error = (e as Error).message;
    }
  }
  const blocked = plans.some((p) => p.error);
  const rows: Row[] = [];
  const row = (p: Plan, status: Status, detail: string) =>
    rows.push({ token: p.label, step: "market", status, detail });
  for (const p of plans) {
    if (p.error) row(p, "failed", p.error);
    else if (p.pending && apply)
      row(p, "failed", `currency not launched: ${p.pending}`);
    else if (p.pending)
      row(
        p,
        "would-create",
        `depends on the launch in this run (${p.pending}); currency_id is assigned at launch, so the market POST is not shown ${p.tokenNote ?? ""} status=${p.m.status} side=${p.m.side} slippage=${p.m.default_slippage_pct}`.trim(),
      );
    else if (p.existing)
      row(
        p,
        "skipped",
        `exists: id=${p.existing.id} status=${p.existing.status ?? "?"} side=${p.existing.side ?? "?"} base_token=${p.existing.base_token ?? "?"}${p.existing.network ? ` network=${p.existing.network}` : ""}`,
      );
  }
  if (blocked || !apply) {
    for (const p of plans.filter((x) => x.body)) {
      if (!blocked)
        log(
          `\n[dry-run] ${p.label}: would send\n${client.describePost(p.body!)}`,
        );
      row(
        p,
        "would-create",
        `${p.tokenNote ?? ""} status=${p.m.status} side=${p.m.side} slippage=${p.m.default_slippage_pct}${blocked ? "\n[not sent: batch has failures]" : ""}`.trim(),
      );
    }
    return { rows, failed: blocked };
  }
  let aborted = false;
  for (const p of plans.filter((x) => x.body)) {
    if (aborted) {
      row(
        p,
        "would-create",
        `${p.tokenNote ?? ""}\n[not sent: stopped after an earlier failure]`,
      );
      continue;
    }
    try {
      const latest = await listPair(client, p.baseId!, p.quoteId!);
      const matching = latest.markets.filter(
        (m) => m.base_currency === p.baseId && m.quote_currency === p.quoteId,
      );
      if (matching.length) {
        const expectedToken = Number(p.body!.get("base_token"));
        if (matching.length === 1 && matching[0]!.base_token === expectedToken)
          row(
            p,
            "skipped",
            `created concurrently: id=${matching[0]!.id}; no POST sent`,
          );
        else {
          row(
            p,
            "failed",
            "market pair changed during apply; no POST sent; inspect admin",
          );
          aborted = true;
        }
        continue;
      }
    } catch (e) {
      row(
        p,
        "failed",
        `pre-POST market recheck failed: ${(e as Error).message}`,
      );
      aborted = true;
      continue;
    }
    let res: HttpResult;
    try {
      res = await client.postCreate(p.body!);
    } catch (e) {
      row(
        p,
        "failed-unknown",
        `market POST response unavailable: ${(e as Error).message}; ${UNKNOWN}`,
      );
      aborted = true;
      continue;
    }
    if (res.status >= 500) {
      row(
        p,
        "failed-unknown",
        `market POST returned HTTP ${res.status}; ${UNKNOWN}`,
      );
      aborted = true;
      continue;
    }
    let flash: FlashMessage[] | null = null;
    try {
      flash = decodeMessagesCookie(res.setCookies);
    } catch {
      /* ignore */
    }
    const flashText = flash?.length ? formatFlash(flash) : "(no flash message)";
    if (res.status !== 302 || (res.location && /login/i.test(res.location))) {
      row(
        p,
        "failed",
        `create POST returned ${res.status}${titleOf(res.text)}`,
      );
      aborted = true;
      continue;
    }
    let after: ListPage;
    try {
      after = await listPair(client, p.baseId!, p.quoteId!);
    } catch (e) {
      row(
        p,
        "failed-unknown",
        `${flashText}\nPOST answered 302 but the list re-check failed: ${(e as Error).message}`,
      );
      aborted = true;
      continue;
    }
    const found = after.markets.find(
      (r) => r.base_currency === p.baseId && r.quote_currency === p.quoteId,
    );
    const ok =
      flash?.some((f) => f.level === 25) && !flash?.some((f) => f.level >= 40);
    if (found && found.base_token === Number(p.body!.get("base_token")) && ok)
      row(p, "created", `id=${found.id} ${flashText}`);
    else {
      row(
        p,
        "failed",
        `${flashText}${found ? `\nmarket id=${found.id} is listed now; check it by hand` : "\nnot in list after POST"}`,
      );
      aborted = true;
    }
  }
  return {
    rows,
    failed: rows.some(
      (r) => r.status === "failed" || r.status === "failed-unknown",
    ),
  };
}
