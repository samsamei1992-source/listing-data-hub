// Local stand-in for the network_currency back office. Plain node:http on 127.0.0.1, never a real host.
// Markup follows the app's own source (/workspace/nc-src/network_currency/back_office): Persian
// django-tables2 headers (tables.py), the "مشاهده" detail buttons (currency_table_actions.html:3,
// network_table_actions.html:3), the link-table update button (networkcurrency_table_actions.html:3-5),
// <strong>label:</strong><span>value</span> detail fields and the extra launch/delete/trade-info POST
// forms on the detail page (currency_detail.html), the link create form as a modal on that page with a
// Select2 network <select> that has no options (forms.py:95-103), str(obj) = "SYM - (Name)".
// The shared base templates (dashboard/base.html, the generic create/update template, django-tables2's
// SmallResponsiveTableMeta) are not in the source, so their wrapper markup here is plain bootstrap4.
// Deliberately non-Django cookie names: nc_sess is the session, nc_csrf_rot rotates on every page that
// carries a form and must be echoed on POST (proves the in-memory jar). Tokens are per page render and
// the POST's Referer must be the page the token came from.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { djangoMessagesCookie } from "./mock-admin.js";

export const NC_SESSION = "ncSESSIONsecret0123456789abcdefXYZ";
export const NC_STALE_ROT = "staleROTATINGcookie0123456789abcd";
export const NC_COOKIE = `nc_sess=${NC_SESSION}; nc_lang=fa; nc_csrf_rot=${NC_STALE_ROT}; messages=.browserFlashOld:aa:bb`;

type CurStatus = "Draft" | "Active" | "Inactive";
export type MockCurrency = {
  pk: number;
  symbol: string;
  name: string;
  ucid: number;
  display_precision: number;
  scale: number;
  binance_symbol: string;
  default_network: number | null;
  currency_id: number | null;
  status: CurStatus;
};
export type MockNetwork = { pk: number; symbol: string; name: string; status: string };
export type MockLink = { id: number; currency: number; network: number; contract_address: string | null; alias: string | null; fields: Record<string, string> };
export type Seen = { method: string; path: string; headers: IncomingMessage["headers"]; body: string };

export type NcMock = {
  base: string;
  requests: Seen[];
  posts: () => Seen[];
  currencies: MockCurrency[];
  links: MockLink[];
  networks: MockNetwork[];
  sessions: Set<string>;
  /** every rotated cookie value and form token handed out: none may appear in CLI output */
  issued: string[];
  hooks: {
    /** "500-after-insert": row is saved, then 500. "drop": socket destroyed before anything is saved. */
    failPost?: "500-after-insert" | "drop";
    /** field -> message (or "__all__"): next create POST re-renders with these errors */
    forceErrors?: Record<string, string>;
    /** error markup of a re-rendered form: django-bootstrap4 (default) or Django's ul.errorlist */
    errorMarkup?: "bootstrap" | "errorlist";
    /** value of the link form's hidden currency input (default: the currency pk) */
    hiddenCurrency?: string;
    /** rows per page for the network list, currency list and detail link table (default: one page) */
    perPage?: number;
    /** the pager always links to the next page, even on the last one (the server then serves the last page again) */
    pagerLoop?: boolean;
    /** account lacks change_networkcurrency: no update buttons, update pages 403 */
    noChangePerm?: boolean;
    /** account lacks add_networkcurrency: no link modal on the detail page */
    noAddLinkPerm?: boolean;
    /** path prefixes answered with 403 (missing view permission) */
    deny?: string[];
    /** Location for a successful POST instead of the real target */
    redirectTo?: string;
  };
  addCurrency: (c: Partial<MockCurrency> & { symbol: string; ucid: number }) => MockCurrency;
  addLink: (l: Partial<MockLink> & { currency: number; network: number }) => MockLink;
  close: () => Promise<void>;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const page = (title: string, body: string) =>
  `<!doctype html><html dir="rtl" lang="fa"><head><title>${esc(title)}</title></head><body><nav><a href="/">داشبورد</a></nav><main>${body}</main></body></html>`;
const LINK_DECIMALS = ["withdraw_fee", "withdraw_max", "withdraw_min", "high_volume_withdraw_threshold", "confirmation_deposit_min", "detection_deposit_min", "deposit_fee", "deposit_max"];
const LINK_CHECKBOXES = ["deposit_enabled", "withdraw_enabled", "high_volume_withdraw_enabled", "withdraw_gateway_enabled"];
// forms.py:72-91 field order
const LINK_ORDER = ["currency", "network", "deposit_enabled", "withdraw_enabled", "withdraw_fee", "withdraw_max", "withdraw_min", "high_volume_withdraw_threshold", "high_volume_withdraw_enabled", "contract_address", "confirmation_deposit_min", "detection_deposit_min", "decimals", "alias", "withdraw_gateway_enabled", "deposit_fee", "deposit_max"];
const P = "/network-currency";

/** ?<current query with k=v>, like django-tables2's querystring tag (keeps search, page, sort). */
const qs = (url: URL | undefined, k: string, v: string) => {
  const q = new URLSearchParams(url?.search ?? "");
  q.set(k, v);
  return `?${esc(q.toString())}`;
};
/** django-tables2 style table: orderable headers are links, empty_text row spans all columns, pager inside the container. */
function table(headers: string[], rows: string[][], pager = "", url?: URL): string {
  const th = headers.map((h) => `<th class="orderable"><a href="${qs(url, "sort", h)}">${esc(h)}</a></th>`).join("");
  const body = rows.length ? rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}">موردی یافت نشد.</td></tr>`;
  return `<div class="table-container"><table class="table table-sm table-responsive-sm"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>${pager}</div>`;
}
const badge = (v: string) => `<span class="badge badge-${v === "Active" ? "success" : "secondary"}">${esc(v)}</span>`;
const bool = (v: boolean) => `<span class="${v ? "true" : "false"}">${v ? "✔" : "✘"}</span>`;

export async function startNcMock(): Promise<NcMock> {
  let nextPk = 1;
  let nextLink = 1;
  let rot = "initialROT" + randomBytes(8).toString("hex");
  const tokens = new Map<string, string>(); // token -> path of the page it was rendered on
  const mock = {
    requests: [] as Seen[],
    currencies: [] as MockCurrency[],
    links: [] as MockLink[],
    networks: [
      { pk: 11, symbol: "ETH", name: "Ethereum", status: "Active" },
      { pk: 12, symbol: "BSC", name: "BNB Smart Chain", status: "Active" },
      { pk: 13, symbol: "TRX", name: "Tron", status: "Active" },
    ],
    sessions: new Set([NC_SESSION]),
    issued: [] as string[],
    hooks: {},
  } as unknown as NcMock;
  mock.posts = () => mock.requests.filter((r) => r.method === "POST");
  mock.addCurrency = (c) => {
    const row: MockCurrency = { pk: nextPk++, name: c.symbol, display_precision: 8, scale: 8, binance_symbol: "", default_network: null, currency_id: null, status: "Draft", ...c };
    mock.currencies.push(row);
    return row;
  };
  mock.addLink = (l) => {
    const row: MockLink = { id: nextLink++, contract_address: null, alias: null, fields: { withdraw_fee: "0", withdraw_max: "0", withdraw_min: "0", decimals: "18" }, ...l };
    mock.links.push(row);
    return row;
  };
  const netStr = (pk: number | null) => {
    const n = mock.networks.find((x) => x.pk === pk);
    return n ? `${n.symbol} - (${n.name})` : "";
  };

  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      mock.requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
      try {
        route(req, res, body);
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  mock.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });

  const cookies = (req: IncomingMessage) =>
    new Map(
      (req.headers.cookie ?? "")
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)] as [string, string]),
    );
  const html = (res: ServerResponse, status: number, body: string, extra: Record<string, string | string[]> = {}) =>
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...extra }).end(body);
  const forbidden = (res: ServerResponse) => html(res, 403, page("403 Forbidden", "<h1>403 Forbidden</h1>"));

  /** One token per page render (all its forms share it), plus a rotated nc_csrf_rot cookie. */
  function issue(path: string): { token: string; setCookie: string } {
    rot = "rot" + randomBytes(12).toString("hex");
    const token = "tok" + randomBytes(16).toString("hex");
    tokens.set(token, path);
    mock.issued.push(rot, token);
    return { token, setCookie: `nc_csrf_rot=${rot}; Path=/; SameSite=Lax` };
  }
  const csrf = (t: string) => `<input type="hidden" name="csrfmiddlewaretoken" value="${t}">`;

  function route(req: IncomingMessage, res: ServerResponse, body: string) {
    const url = new URL(req.url ?? "/", mock.base);
    const p = url.pathname;
    if (p === "/accounts/login/") return html(res, 200, page("ورود", `<form method="post"><input name="username"><input type="password" name="password"></form>`));
    const c = cookies(req);
    if (!mock.sessions.has(c.get("nc_sess") ?? "")) return res.writeHead(302, { Location: `/accounts/login/?next=${encodeURIComponent(p)}` }).end();
    if ((mock.hooks.deny ?? []).some((d) => p.startsWith(d))) return forbidden(res);
    for (const never of ["/launch/", "/create-semi-auto/", "/fetch-data/", "/delete/"]) if (p.includes(never)) return html(res, 418, page("must not be called", never));

    if (req.method === "POST") {
      const f = new URLSearchParams(body);
      const from = tokens.get(f.get("csrfmiddlewaretoken") ?? "");
      const ok = c.get("nc_csrf_rot") === rot && from !== undefined && req.headers.origin === mock.base && req.headers.referer === mock.base + from;
      if (!ok) return html(res, 403, page("403 Forbidden", "<h1>Forbidden (403)</h1><p>CSRF verification failed. Request aborted.</p>"));
      if (req.headers["content-type"] !== "application/x-www-form-urlencoded") return html(res, 400, page("Bad request", ""));
    }

    if (p === `${P}/networks/` && req.method === "GET") return html(res, 200, networkList(url));
    if (p === `${P}/currencies/` && req.method === "GET") return html(res, 200, currencyList(url.searchParams.get("search") ?? "", url));
    if (p === `${P}/currencies/create/`) {
      if (req.method === "GET") {
        const t = issue(p);
        return html(res, 200, currencyForm(t.token, new URLSearchParams(), []), { "Set-Cookie": t.setCookie });
      }
      if (req.method === "POST") return createCurrency(req, res, new URLSearchParams(body));
      return html(res, 405, page("405", ""));
    }
    let m = /^\/network-currency\/currencies\/(\d+)\/$/.exec(p);
    if (m && req.method === "GET") {
      const cur = mock.currencies.find((x) => x.pk === Number(m![1]));
      if (!cur) return html(res, 404, page("Not found", ""));
      const t = issue(p);
      return html(res, 200, detailPage(cur, t.token, url), { "Set-Cookie": t.setCookie });
    }
    m = /^\/network-currency\/currencies\/(\d+)\/networkcurrencies\/create\/$/.exec(p);
    if (m) {
      const pk = Number(m[1]);
      if (mock.hooks.noAddLinkPerm) return forbidden(res);
      if (!mock.currencies.some((x) => x.pk === pk)) return html(res, 404, page("Not found", ""));
      if (req.method === "POST") return createLink(req, res, pk, new URLSearchParams(body));
      return html(res, 405, page("405", "the step reads the link form from the currency page"));
    }
    m = /^\/network-currency\/networkcurrencies\/(\d+)\/update\/$/.exec(p);
    if (m && req.method === "GET") {
      if (mock.hooks.noChangePerm) return forbidden(res);
      const l = mock.links.find((x) => x.id === Number(m![1]));
      if (!l) return html(res, 404, page("Not found", ""));
      const t = issue(p);
      return html(res, 200, linkEditPage(l, t.token), { "Set-Cookie": t.setCookie });
    }
    if (req.method === "POST") return html(res, 405, page("405", "unexpected POST"));
    html(res, 404, page("Not found", ""));
  }

  /**
   * One page of `rows` per hooks.perPage, read from ?page=N. Like django-tables2's RequestConfig (silent
   * by default) a bad page number gives page 1 and an out-of-range one the last page. Pager markup follows
   * django-tables2's bootstrap4 template: previous, numbered pages, next, each keeping the query string.
   */
  function paged<T>(rows: T[], url: URL): { rows: T[]; pager: string; offset: number } {
    const per = mock.hooks.perPage;
    if (!per) return { rows, pager: "", offset: 0 };
    const pages = Math.max(1, Math.ceil(rows.length / per));
    const raw = Number(url.searchParams.get("page") ?? "1");
    const n = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, pages) : 1;
    const li = (k: number, label: string, active = false) => `<li class="page-item${active ? " active" : ""}"><a class="page-link" href="${qs(url, "page", String(k))}">${label}</a></li>`;
    const items = [n > 1 ? li(n - 1, "قبلی") : "", ...Array.from({ length: pages }, (_, i) => li(i + 1, String(i + 1), i + 1 === n)), n < pages || mock.hooks.pagerLoop ? li(n + 1, "بعدی") : ""];
    const pager = pages > 1 || mock.hooks.pagerLoop ? `<nav aria-label="Table navigation"><ul class="pagination justify-content-center">${items.join("")}</ul></nav>` : "";
    return { rows: rows.slice((n - 1) * per, n * per), pager, offset: (n - 1) * per };
  }

  function networkList(url: URL): string {
    const pg = paged([...mock.networks].sort((a, b) => b.pk - a.pk), url);
    const rows = pg.rows.map((n, i) => [String(pg.offset + i + 1), esc(n.symbol), esc(n.name), badge(n.status), `<a href="${P}/networks/${n.pk}/" class="btn btn-sm btn-info">مشاهده</a>`]);
    return page("شبکه‌ها", `<div class="card"><div class="card-body">${table(["ردیف", "نماد", "نام", "وضعیت", "عملیات"], rows, pg.pager, url)}</div></div>`);
  }

  function currencyList(q: string, url: URL): string {
    const s = q.trim().toLowerCase();
    const hit = (x: MockCurrency) => !s || [x.symbol, x.name, x.binance_symbol].some((v) => v.toLowerCase().includes(s)) || (/^\d+$/.test(s) && x.currency_id === Number(s));
    const pg = paged(mock.currencies.filter(hit).sort((a, b) => b.pk - a.pk), url);
    const rows = pg.rows.map((x, i) => [String(pg.offset + i + 1), x.currency_id === null ? "—" : String(x.currency_id), esc(x.symbol), esc(x.name), badge(x.status), esc(netStr(x.default_network)) || "—", `<a href="${P}/currencies/${x.pk}/" class="btn btn-sm btn-info">مشاهده</a>`]);
    const filter = `<form method="get" class="filter-form"><input type="text" name="search" value="${esc(q)}" class="form-control"><select name="status"><option value="">---------</option></select><button type="submit" class="btn btn-primary">فیلتر</button></form>`;
    const buttons = `<div class="pb-2 mb-2 pl-1 pt-1 float-left"><a href="${P}/currencies/create-semi-auto/" class="btn btn-success mt-2 mr-2">افزودن ارز (نیمه‌خودکار)</a><a href="${P}/currencies/create/" class="btn btn-primary mt-2">افزودن ارز (دستی)</a></div>`;
    return page("ارزها", `${buttons}${filter}<div class="card"><div class="card-body">${table(["ردیف", "شناسه ارز", "نماد", "نام", "وضعیت", "شبکه پیش‌فرض", "عملیات"], rows, pg.pager, url)}</div></div>`);
  }

  function detailPage(cur: MockCurrency, token: string, url: URL): string {
    const val = (v: string | number | null) => (v === null ? "None" : esc(String(v)));
    const fields: [string, string | number | null][] = [
      ["currency id", cur.currency_id],
      ["symbol", cur.symbol],
      ["name", cur.name],
      ["display precision", cur.display_precision],
      ["ucid", cur.ucid],
      ["binance symbol", cur.binance_symbol],
      ["scale", cur.scale],
      ["default network", netStr(cur.default_network) || null],
      ["status", cur.status],
    ];
    const info = fields.map(([k, v]) => `<div class="col-md-6 mb-3"><strong>${k}:</strong> <span>${val(v)}</span></div>`).join("");
    const draft = cur.status === "Draft";
    const actions = draft
      ? `<form method="post" action="${P}/currencies/${cur.pk}/launch/" style="display: inline">${csrf(token)}<button type="submit" class="btn btn-success">لانچ کردن</button></form>` +
        `<form method="post" action="${P}/currencies/${cur.pk}/delete/" style="display: inline">${csrf(token)}<button type="submit" class="btn btn-danger">حذف</button></form>`
      : `<div class="alert alert-info">این ارز در حالت ${cur.status} است و قابل حذف نیست.</div>`;
    const pg = paged(mock.links.filter((l) => l.currency === cur.pk), url);
    const linkRows = pg.rows.map((l) => [
      esc(netStr(l.network)),
      badge("Draft"),
      bool(l.fields.deposit_enabled === "true"),
      bool(l.fields.withdraw_enabled === "true"),
      esc(l.fields.withdraw_fee ?? ""),
      esc(l.fields.withdraw_max ?? ""),
      esc(l.fields.withdraw_min ?? ""),
      mock.hooks.noChangePerm ? "" : `<a href="${P}/networkcurrencies/${l.id}/update/" class="btn btn-sm btn-primary">ویرایش</a>`,
    ]);
    const linkTable = table(["شبکه", "وضعیت", "واریز فعال", "برداشت فعال", "کارمزد برداشت", "حداکثر برداشت", "حداقل برداشت", "عملیات"], linkRows, pg.pager, url);
    const tradeTable = table(["نام", "ارز پایه", "ارز معامله", "وضعیت", "نوع", "عملیات"], [], "", url);
    const linkModal = mock.hooks.noAddLinkPerm
      ? ""
      : `<div class="modal fade" id="networkCurrencyModal"><form method="post" action="${P}/currencies/${cur.pk}/networkcurrencies/create/">${csrf(token)}<div class="modal-body">${linkFields(String(cur.pk), new URLSearchParams(), [])}</div><button type="submit" class="btn btn-primary">ذخیره</button></form></div>`;
    const tradeModal = `<div class="modal fade" id="tradeInfoModal"><form method="post" action="${P}/currencies/${cur.pk}/tradeinfos/create/">${csrf(token)}<input type="hidden" name="base_currency" value="${cur.pk}"><select name="quote_currency" class="django-select2"></select><input name="name"></form></div>`;
    return page(
      `ارز ${cur.symbol}`,
      `<div class="page"><h1 class="mb-4">جزئیات ارز: ${esc(cur.symbol)} - ${esc(cur.name)}</h1><div class="card mb-4"><div class="card-header"><h5>اطلاعات ارز</h5></div><div class="card-body"><div class="row">${info}</div></div></div>` +
        `<div class="mb-3">${actions}</div><div class="card mb-4"><div class="card-header"><h5>شبکه‌های مرتبط</h5></div><div class="card-body p-0">${linkTable}</div></div>` +
        `<div class="card mb-4"><div class="card-header"><h5>اطلاعات بازار</h5></div><div class="card-body p-0">${tradeTable}</div></div></div>${linkModal}${tradeModal}`,
    );
  }

  type Err = [string, string];
  const bootstrap = () => (mock.hooks.errorMarkup ?? "bootstrap") === "bootstrap";
  /** django-bootstrap4-like form group, or Django's ul.errorlist variant. */
  function group(name: string, control: string, e: Err[]): string {
    const msgs = e.filter(([k]) => k === name).map(([, m]) => m);
    if (bootstrap()) {
      const ctl = msgs.length ? control.replace(/class="/, 'class="is-invalid ') : control;
      return `<div class="form-group"><label for="id_${name}">${name}</label>${ctl}${msgs.map((m) => `<div class="invalid-feedback">${esc(m)}</div>`).join("")}</div>`;
    }
    return `<p>${msgs.length ? `<ul class="errorlist" id="id_${name}_error">${msgs.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}<label for="id_${name}">${name}</label>${control}</p>`;
  }
  function nonField(e: Err[]): string {
    const msgs = e.filter(([k]) => k === "__all__").map(([, m]) => m);
    if (!msgs.length) return "";
    return bootstrap() ? `<div class="alert alert-danger" role="alert">${msgs.map(esc).join("<br>")}</div>` : `<ul class="errorlist nonfield">${msgs.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`;
  }
  const input = (n: string, v: string) => `<input type="text" name="${n}" id="id_${n}" class="form-control" value="${esc(v)}">`;

  function currencyForm(token: string, v: URLSearchParams, e: Err[]): string {
    const dn = v.get("default_network") ?? "";
    const select = `<select name="default_network" id="id_default_network" class="form-control"><option value="">---------</option>${mock.networks.map((n) => `<option value="${n.pk}"${String(n.pk) === dn ? " selected" : ""}>${esc(`${n.symbol} - (${n.name})`)}</option>`).join("")}</select>`;
    const fields = ["symbol", "name", "display_precision", "ucid", "binance_symbol", "scale"].map((n) => group(n, input(n, v.get(n) ?? (n === "scale" ? "0" : "")), e)).join("") + group("default_network", select, e);
    return page("افزودن ارز", `<form method="post" action="" class="form">${csrf(token)}${nonField(e)}${fields}<button type="submit" class="btn btn-primary">ذخیره</button></form>`);
  }

  function linkFields(hidden: string, v: URLSearchParams, e: Err[]): string {
    const out: string[] = [nonField(e)];
    for (const n of LINK_ORDER) {
      if (n === "currency") out.push(`<input type="hidden" name="currency" value="${esc(mock.hooks.hiddenCurrency ?? hidden)}" id="id_currency">`);
      else if (n === "network") out.push(group(n, `<select name="network" id="id_network" class="form-control django-select2" data-placeholder="انتخاب شبکه" data-minimum-input-length="2" data-ajax--url="/select2/fields/auto.json"></select>`, e));
      else if (LINK_CHECKBOXES.includes(n)) out.push(`<div class="form-group"><div class="form-check"><input type="checkbox" name="${n}" id="id_${n}" class="form-check-input"><label class="form-check-label" for="id_${n}">${n}</label></div></div>`);
      else out.push(group(n, input(n, v.get(n) ?? ""), e));
    }
    return out.join("");
  }

  function linkEditPage(l: MockLink, token: string): string {
    const cur = mock.currencies.find((x) => x.pk === l.currency)!;
    const sel = (n: string, pk: number, label: string) => `<select name="${n}" id="id_${n}" class="form-control django-select2" disabled><option value="${pk}" selected>${esc(label)}</option></select>`;
    const parts = LINK_ORDER.map((n) => {
      if (n === "currency") return group(n, sel(n, cur.pk, `${cur.symbol} - (${cur.name})`), []);
      if (n === "network") return group(n, sel(n, l.network, netStr(l.network)), []);
      if (LINK_CHECKBOXES.includes(n)) return `<div class="form-check"><input type="checkbox" name="${n}" id="id_${n}"${l.fields[n] === "true" ? " checked" : ""}></div>`;
      const v = n === "contract_address" ? l.contract_address : n === "alias" ? l.alias : (l.fields[n] ?? null);
      return group(n, input(n, v ?? ""), []);
    });
    return page("ویرایش ارتباط شبکه-ارز", `<form method="post" action="">${csrf(token)}${parts.join("")}<button type="submit">ذخیره</button></form>`);
  }

  function hookFailure(req: IncomingMessage, res: ServerResponse, save: () => void): boolean {
    const h = mock.hooks.failPost;
    if (!h) return false;
    mock.hooks.failPost = undefined;
    if (h === "drop") req.socket.destroy();
    else {
      save();
      html(res, 500, page("Server Error (500)", "<h1>Server Error (500)</h1>"));
    }
    return true;
  }
  const takeForced = (e: Err[]) => {
    if (mock.hooks.forceErrors) {
      e.push(...Object.entries(mock.hooks.forceErrors));
      mock.hooks.forceErrors = undefined;
    }
  };

  function createCurrency(req: IncomingMessage, res: ServerResponse, f: URLSearchParams) {
    const e: Err[] = [];
    for (const n of ["symbol", "name", "display_precision", "ucid", "scale"]) if (!f.get(n)) e.push([n, "این فیلد لازم است."]);
    for (const n of ["display_precision", "ucid", "scale"]) if (f.get(n) && !/^-?\d+$/.test(f.get(n)!)) e.push([n, "یک عدد کامل وارد کنید."]);
    const dn = f.get("default_network");
    if (dn && !mock.networks.some((n) => n.pk === Number(dn))) e.push(["default_network", "یک گزینهٔ معتبر انتخاب کنید."]);
    for (const n of ["currency_id", "status", "hide_deposit_withdraw", "std_name"]) if (f.has(n)) e.push(["__all__", `unexpected field ${n}`]);
    takeForced(e);
    if (e.length) {
      const t = issue(`${P}/currencies/create/`);
      return html(res, 200, currencyForm(t.token, f, e), { "Set-Cookie": t.setCookie });
    }
    // views/currency.py: form_valid forces status=draft; currency_id stays NULL until launch.
    const save = () =>
      mock.addCurrency({
        symbol: f.get("symbol")!,
        name: f.get("name")!,
        ucid: Number(f.get("ucid")),
        display_precision: Number(f.get("display_precision")),
        scale: Number(f.get("scale")),
        binance_symbol: f.get("binance_symbol") ?? "",
        default_network: dn ? Number(dn) : null,
      });
    if (hookFailure(req, res, save)) return;
    const row = save();
    res.writeHead(302, { Location: mock.hooks.redirectTo ?? `${P}/currencies/`, "Set-Cookie": `messages=${djangoMessagesCookie([[25, `ارز ${row.symbol} با موفقیت ایجاد شد.`]])}; Path=/; HttpOnly` }).end();
  }

  function createLink(req: IncomingMessage, res: ServerResponse, urlPk: number, f: URLSearchParams) {
    const e: Err[] = [];
    for (const n of ["network", "withdraw_fee", "withdraw_max", "withdraw_min", "decimals"]) if (!f.get(n)) e.push([n, "این فیلد لازم است."]);
    if (f.get("network") && !mock.networks.some((n) => n.pk === Number(f.get("network")))) e.push(["network", "یک گزینهٔ معتبر انتخاب کنید."]);
    for (const n of LINK_DECIMALS) if (f.get(n) && !/^\d{1,13}(\.\d{1,10})?$/.test(f.get(n)!)) e.push([n, "یک عدد وارد کنید."]);
    for (const n of LINK_CHECKBOXES) if (f.has(n) && f.get(n) !== "on") e.push([n, "bad checkbox value"]);
    takeForced(e);
    if (e.length) {
      // The re-render comes from the create view's own (generic, unseen) template, not the modal.
      const t = issue(`${P}/currencies/${urlPk}/networkcurrencies/create/`);
      return html(res, 200, page("افزودن ارتباط شبکه-ارز", `<form method="post">${csrf(t.token)}${linkFields(String(urlPk), f, e)}</form>`), { "Set-Cookie": t.setCookie });
    }
    const fields: Record<string, string> = {};
    for (const n of [...LINK_DECIMALS, "decimals"]) if (f.get(n)) fields[n] = f.get(n)!;
    for (const n of LINK_CHECKBOXES) fields[n] = f.has(n) ? "true" : "false";
    // Blank CharField with null=True saves NULL (models/network_currency.py:35,54).
    const save = () => mock.addLink({ currency: Number(f.get("currency")), network: Number(f.get("network")), contract_address: f.get("contract_address") || null, alias: f.get("alias") || null, fields });
    if (hookFailure(req, res, save)) return;
    save();
    res.writeHead(302, { Location: mock.hooks.redirectTo ?? `${P}/currencies/${urlPk}/` }).end();
  }

  return mock;
}
