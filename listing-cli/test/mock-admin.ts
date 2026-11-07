// Local stand-in for the Django back office (alpha/back_office). Plain node:http on 127.0.0.1.
// Mirrors: urls.py routes, views.py create/autocomplete/token-detail logic, filters.py default-status
// rule, tables.py id cell, the table-actions template modals, CSRF (cookie vs field/header + Origin/Referer)
// and django.contrib.messages CookieStorage (django.core.signing format).
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";

export type MockToken = { id: number; symbol: string; name: string; network: string; contract_address: string; native_currency: number | null; precision: number; usd_price: string | null };
export type MockMarket = { id: number; status: number; side: number; base_token: number; base_currency: number; quote_currency: number; quote_contract_address: string; is_prelaunch: boolean; default_slippage_pct: string };
/** A row of the network_currency currency list. currencyId null means the draft has not been launched. */
/** status is the CurrencyStatus display (models/enums.py); default: Draft without a currency_id, else Active. */
export type MockNcCurrency = { pk: number; symbol: string; name: string; currencyId: number | null; ucid?: number; status?: "Draft" | "Active" | "Inactive" | "Delist" };
const ncStatus = (r: MockNcCurrency) => r.status ?? (r.currencyId === null ? "Draft" : "Active");
export type Seen = { method: string; path: string; headers: IncomingMessage["headers"]; body: string };

export const SESSION = "s3ss10nSECRETvalue0123456789abcd";
export const CSRF = "csrfSECRETtoken0123456789ABCDEFghijkl";
export const COOKIE = `csrftoken=${CSRF}; sessionid=${SESSION}; messages=.oldBrowserFlash:abc:def`;

const STATUS = ["", "available", "unavailable", "delisted"];
const SIDE = ["", "both_side", "buy_only", "sell_only", "closed"];
const SECRET_KEY = "mock-secret-key";

export type Mock = {
  base: string;
  requests: Seen[];
  posts: () => Seen[];
  tokens: MockToken[];
  markets: MockMarket[];
  currencies: Map<number, string>;
  /** network_currency currencies/?search= stand-in. Seeded from `currencies` plus a few extra rows. */
  ncCurrencies: MockNcCurrency[];
  sessions: Set<string>;
  /** Runs when a create POST arrives, before the view logic (e.g. simulate a concurrent create). */
  beforeCreate?: () => void;
  /** Runs inside the launch POST before the draft check (simulates a concurrent status change). */
  beforeLaunch?: () => void;
  close: () => Promise<void>;
};

export async function startMock(): Promise<Mock> {
  const mock = {
    requests: [] as Seen[],
    tokens: [
      { id: 11, symbol: "DEMO", name: "Demo Token", network: "Ethereum", contract_address: "0xAbCdEf0000000000000000000000000000000001", native_currency: 10, precision: 18, usd_price: "0.5" },
      { id: 12, symbol: "DUP", name: "Dup Eth", network: "Ethereum", contract_address: "0x2222222222222222222222222222222222222222", native_currency: 10, precision: 18, usd_price: null },
      { id: 13, symbol: "DUP", name: "Dup Bsc", network: "BSC", contract_address: "0x2222222222222222222222222222222222222222", native_currency: 20, precision: 18, usd_price: null },
      { id: 14, symbol: "SOLT", name: "Sol Token", network: "Solana", contract_address: "So1anaMintAddr111111111111111111111111111", native_currency: 30, precision: 9, usd_price: "1" },
      { id: 115, symbol: "X115", name: "Id Lookalike", network: "Base", contract_address: "0x0000000000000000000000000000000000000115", native_currency: 13, precision: 18, usd_price: "2" },
    ] as MockToken[],
    markets: [] as MockMarket[],
    currencies: new Map<number, string>([
      [10, "Ether"], [13, "Tether"], [20, "BNB"], [30, "Solana"], [500, "DemoCoin"], [501, "DupCoin"], [502, "SolToken"], [503, "Old"], [504, "Paused"],
    ]),
    ncCurrencies: [] as MockNcCurrency[],
    sessions: new Set([SESSION]),
  } as Omit<Mock, "base" | "close" | "posts">;
  mock.ncCurrencies = seedNcCurrencies(mock.currencies);

  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      mock.requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers, body });
      try {
        route(mock as Mock, req, res, body);
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return Object.assign(mock, {
    base: `http://127.0.0.1:${port}`,
    posts: () => mock.requests.filter((r) => r.method === "POST"),
    close: () => new Promise<void>((r) => server.close(() => r())),
  }) as Mock;
}

export function addMarket(mock: Mock, m: Omit<MockMarket, "id">): MockMarket {
  const row = { id: Math.max(0, ...mock.markets.map((x) => x.id)) + 1, ...m };
  mock.markets.push(row);
  return row;
}

function cookies(req: IncomingMessage): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of (req.headers.cookie ?? "").split(";")) {
    const i = p.indexOf("=");
    if (i > 0) m.set(p.slice(0, i).trim(), p.slice(i + 1).trim());
  }
  return m;
}

function route(mock: Mock, req: IncomingMessage, res: ServerResponse, body: string) {
  const url = new URL(req.url ?? "/", mock.base);
  const c = cookies(req);
  const json = (status: number, data: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));

  if (url.pathname === "/alpha/alpha-market/" && req.method === "GET") {
    // nobitex_staff_with_perm_required: not logged in -> redirect to login.
    if (!mock.sessions.has(c.get("sessionid") ?? "")) {
      res.writeHead(302, { location: `/accounts/login/?next=${encodeURIComponent(url.pathname + url.search)}` }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(renderList(mock, url.searchParams));
    return;
  }
  if (url.pathname === "/alpha/alpha-token/autocomplete/" && req.method === "GET") {
    // views.py AlphaTokenAutocompleteView: icontains on name/symbol/contract_address, or id__icontains; [:50]
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const hits = mock.tokens.filter((t) => !q || [t.name, t.symbol, t.contract_address].some((f) => f.toLowerCase().includes(q)) || String(t.id).includes(q)).slice(0, 50);
    json(200, {
      results: hits.map((t) => ({ id: t.id, text: `${t.id} - ${t.symbol} (${t.network})`, native_currency: t.native_currency, name: t.name, contract_address: t.contract_address, usd_price: String(t.usd_price ?? "None"), precision: String(t.precision) })),
    });
    return;
  }
  if (url.pathname === "/alpha/alpha/token-detail/" && req.method === "GET") {
    const t = mock.tokens.find((x) => String(x.id) === url.searchParams.get("id"));
    if (!t) return json(404, { error: "not found" });
    return json(200, { native_currency: t.native_currency, name: t.name });
  }
  if (url.pathname === "/network-currency/currencies/" && req.method === "GET") {
    if (!mock.sessions.has(c.get("sessionid") ?? "")) {
      res.writeHead(302, { location: `/accounts/login/?next=${encodeURIComponent(url.pathname + url.search)}` }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(renderNcCurrencyList(mock, url));
    return;
  }
  if (url.pathname === "/network-currency/currencies/create/") {
    if (!mock.sessions.has(c.get("sessionid") ?? "")) {
      res.writeHead(302, { location: `/accounts/login/?next=${encodeURIComponent(url.pathname)}` }).end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(renderNcCurrencyCreateForm(CSRF));
      return;
    }
    if (req.method === "POST") {
      const form = new URLSearchParams(body);
      const cookieTok = c.get("csrftoken");
      const tok = form.get("csrfmiddlewaretoken") ?? (req.headers["x-csrftoken"] as string | undefined);
      if (!cookieTok || tok !== cookieTok) {
        res.writeHead(403, { "content-type": "text/html" }).end("<h1>CSRF failed</h1>");
        return;
      }
      const symbol = form.get("symbol") ?? "";
      const pk = Math.max(0, ...mock.ncCurrencies.map((r) => r.pk)) + 1;
      const ucid = Number(form.get("ucid") ?? "0");
      // CurrencyCreateView: a new currency is a draft with no currency_id until it is launched.
      mock.ncCurrencies.push({ pk, symbol, name: form.get("name") ?? symbol, currencyId: null, ucid, status: "Draft" });
      res.writeHead(302, { location: "/network-currency/currencies/" }).end();
      return;
    }
  }
  const curLaunch = /^\/network-currency\/currencies\/(\d+)\/launch\/$/.exec(url.pathname);
  if (curLaunch && req.method === "POST") {
    // CurrencyLaunchView.post + NetworkCurrencyRepository.launch_currency (repositories/network_currency.py:484).
    if (!mock.sessions.has(c.get("sessionid") ?? "")) {
      res.writeHead(302, { location: `/accounts/login/?next=${encodeURIComponent(url.pathname)}` }).end();
      return;
    }
    const form = new URLSearchParams(body);
    const cookieTok = c.get("csrftoken");
    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const originOk = origin ? origin === mock.base : (referer ?? "").startsWith(mock.base + "/");
    if (!originOk || !cookieTok || form.get("csrfmiddlewaretoken") !== cookieTok) {
      res.writeHead(403, { "content-type": "text/html" }).end("<html><head><title>403 Forbidden</title></head><body>CSRF verification failed.</body></html>");
      return;
    }
    if (!referer) return res.writeHead(500, { "content-type": "text/html" }).end("<h1>KeyError: 'HTTP_REFERER'</h1>");
    const row = mock.ncCurrencies.find((r) => r.pk === Number(curLaunch[1]));
    if (!row) return redirect(res, req, [[40, "Currency not found."]]);
    mock.beforeLaunch?.();
    if (ncStatus(row) !== "Draft") return redirect(res, req, [[40, "Currency must be in draft state."]]);
    const newId = Math.max(0, ...mock.ncCurrencies.map((r) => r.currencyId ?? 0), ...mock.currencies.keys()) + 1;
    row.currencyId = newId;
    row.status = "Active";
    mock.currencies.set(newId, row.symbol);
    return redirect(res, req, [[25, "ارز با موفقیت لانچ شد."]]);
  }
  const curDetail = /^\/network-currency\/currencies\/(\d+)\/$/.exec(url.pathname);
  if (curDetail && req.method === "GET") {
    if (!mock.sessions.has(c.get("sessionid") ?? "")) {
      res.writeHead(302, { location: `/accounts/login/?next=${encodeURIComponent(url.pathname)}` }).end();
      return;
    }
    const row = mock.ncCurrencies.find((r) => r.pk === Number(curDetail[1]));
    if (!row) return res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(renderNcCurrencyDetail(row));
    return;
  }
  const marketEdit = /^\/alpha\/alpha-market\/(\d+)\/edit\/$/.exec(url.pathname);
  if (marketEdit && req.method === "POST") {
    const form = new URLSearchParams(body);
    if (req.headers.origin !== mock.base || form.get("csrfmiddlewaretoken") !== c.get("csrftoken"))
      return res.writeHead(403).end("CSRF failed");
    const market = mock.markets.find(m => m.id === Number(marketEdit[1]));
    if (!market) return res.writeHead(404).end("missing");
    market.base_currency = pyInt(form.get("base_currency"));
    market.quote_currency = pyInt(form.get("quote_currency"));
    market.base_token = pyInt(form.get("base_token"));
    market.status = pyInt(form.get("status"));
    market.side = pyInt(form.get("side"));
    market.quote_contract_address = form.get("quote_contract_address") ?? "";
    market.default_slippage_pct = form.get("slippage_pct") ?? "1";
    market.is_prelaunch = form.get("is_prelaunch") === "on";
    return redirect(res, req, [[25, "updated"]]);
  }
  if (url.pathname === "/alpha/alpha-market/create/" && req.method === "POST") {
    const form = new URLSearchParams(body);
    // CsrfViewMiddleware: Origin must match; token (field or header) must match the csrftoken cookie.
    const origin = req.headers.origin;
    const referer = req.headers.referer ?? "";
    const cookieTok = c.get("csrftoken");
    const tok = form.get("csrfmiddlewaretoken") ?? (req.headers["x-csrftoken"] as string | undefined);
    const originOk = origin ? origin === mock.base : referer.startsWith(mock.base + "/");
    if (!originOk || !cookieTok || tok !== cookieTok) {
      res.writeHead(403, { "content-type": "text/html" }).end("<html><head><title>403 Forbidden</title></head><body><h1>Forbidden (403)</h1><p>CSRF verification failed. Request aborted.</p></body></html>");
      return;
    }
    const msgs: Array<[number, string]> = [];
    mock.beforeCreate?.();
    try {
      const baseTokenId = form.get("base_token") ?? "";
      const t = mock.tokens.find((x) => String(x.id) === baseTokenId);
      if (!t) throw new DoesNotExist();
      const quote = pyInt(form.get("quote_currency"));
      let qca = form.get("quote_contract_address") ?? "";
      if (t.native_currency !== quote) {
        if (!qca) {
          msgs.push([40, "وارد کردن Quote contract address الزامی است."]);
          return redirect(res, req, msgs);
        }
      } else qca = "";
      const base = pyInt(form.get("base_currency"));
      if (mock.markets.some((m) => m.base_currency === base && m.quote_currency === quote)) {
        throw new Error(`duplicate key value violates unique constraint "unique_alpha_market"\nDETAIL:  Key (base_currency, quote_currency)=(${base}, ${quote}) already exists.`);
      }
      if (base === quote) throw new Error('new row for relation "alpha_alphamarket" violates check constraint "base_currency_not_equal_quote_currency"');
      addMarket(mock, {
          status: pyInt(form.get("status")),
          side: pyInt(form.get("side")),
          base_token: t.id,
          base_currency: base,
          quote_currency: quote,
          quote_contract_address: qca,
          is_prelaunch: ["on", "true", "1", "yes"].includes(form.get("is_prelaunch") ?? ""),
          default_slippage_pct: form.get("default_slippage_pct") || "1",
        });
      msgs.push([25, "بازار با موفقیت ایجاد شد."]);
    } catch (e) {
      if (e instanceof DoesNotExist) msgs.push([40, "شناسه Base token نامعتبر است."]);
      else msgs.push([40, `Error creating market: ${(e as Error).message}`]);
    }
    return redirect(res, req, msgs);
  }
  res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not Found</h1>");
}

class DoesNotExist extends Error {}

function pyInt(v: string | null): number {
  if (v === null || !/^\s*[-+]?\d+\s*$/.test(v)) throw new Error(`invalid literal for int() with base 10: '${v ?? ""}'`);
  return Number(v);
}

function redirect(res: ServerResponse, req: IncomingMessage, msgs: Array<[number, string]>) {
  res.writeHead(302, {
    location: req.headers.referer || "/",
    "content-type": "text/html; charset=utf-8",
    "content-length": "0",
    "set-cookie": `messages=${djangoMessagesCookie(msgs)}; Path=/; SameSite=Lax`,
  });
  res.end();
}

/** django.core.signing.TimestampSigner.sign_object(messages, MessageSerializer, compress=True). */
export function djangoMessagesCookie(msgs: Array<[number, string]>, forceCompress?: boolean): string {
  const json = JSON.stringify(msgs.map(([level, m]) => ["__json_message", 0, level, m])).replace(/[\u0080-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
  let data = Buffer.from(json, "latin1");
  let prefix = "";
  const compressed = deflateSync(data);
  if (forceCompress ?? compressed.length < data.length - 1) {
    data = compressed;
    prefix = ".";
  }
  const value = prefix + data.toString("base64url");
  const ts = Math.floor(Date.now() / 1000).toString(36);
  const sig = createHmac("sha256", SECRET_KEY).update(`${value}:${ts}`).digest("base64url");
  return `${value}:${ts}:${sig}`;
}

function seedNcCurrencies(currencies: Map<number, string>): MockNcCurrency[] {
  const rows: MockNcCurrency[] = [];
  let pk = 1;
  for (const [id, name] of currencies) rows.push({ pk: pk++, symbol: name, name, currencyId: id, ucid: id });
  // A draft with no currency_id, two spellings of one symbol, and a search substring that must not count.
  rows.push({ pk: pk++, symbol: "DraftCoin", name: "Draft Coin", currencyId: null });
  rows.push({ pk: pk++, symbol: "Twin", name: "Twin A", currencyId: 880 });
  rows.push({ pk: pk++, symbol: "twin", name: "Twin B", currencyId: 881 });
  rows.push({ pk: pk++, symbol: "DemoCoinExtra", name: "Not DemoCoin", currencyId: 882 });
  return rows;
}

/** currencies/?search= table, same headers the network_currency parser requires. One page; search is icontains. */
function renderNcCurrencyList(mock: Mock, url: URL): string {
  const q = (url.searchParams.get("search") ?? "").trim().toLowerCase();
  const hits = mock.ncCurrencies.filter((row) => !q || row.symbol.toLowerCase().includes(q) || row.name.toLowerCase().includes(q));
  const body = hits
    .map(
      (row) => `<tr>
        <td>${row.pk}</td>
        <td>${row.currencyId === null ? "—" : String(row.currencyId)}</td>
        <td>${esc(row.symbol)}</td>
        <td>${esc(row.name)}</td>
        <td><span class="badge">${ncStatus(row)}</span></td>
        <td><a href="/network-currency/currencies/${row.pk}/" class="btn btn-sm btn-info">مشاهده</a></td>
      </tr>`,
    )
    .join("");
  return `<html><body><table>
    <thead><tr><th>ردیف</th><th>شناسه ارز</th><th>نماد</th><th>نام</th><th>وضعیت</th><th>عملیات</th></tr></thead>
    <tbody>${body}</tbody>
  </table></body></html>`;
}

function renderNcCurrencyCreateForm(csrf: string): string {
  return `<html><body><form method="post" action="/network-currency/currencies/create/">
<input type="hidden" name="csrfmiddlewaretoken" value="${csrf}">
<input name="symbol"><input name="name"><input name="display_precision" value="-2"><input name="ucid"><input name="binance_symbol"><input name="scale" value="0"><select name="default_network"><option value=""></option></select>
</form></body></html>`;
}

function renderNcCurrencyDetail(row: MockNcCurrency): string {
  // currency_detail.html: the launch form only for drafts (is_draft and can_launch); a delete form is always there.
  const launch = ncStatus(row) === "Draft"
    ? `<form method="post" action="/network-currency/currencies/${row.pk}/launch/"><input type="hidden" name="csrfmiddlewaretoken" value="${CSRF}"><button type="submit">لانچ کردن</button></form>`
    : `<div class="alert">${ncStatus(row)}</div>`;
  return `<html><body>${launch}
<form method="post" action="/network-currency/currencies/${row.pk}/delete/"><input type="hidden" name="csrfmiddlewaretoken" value="${CSRF}"></form>
<strong>symbol:</strong> <span>${esc(row.symbol)}</span>
<strong>ucid:</strong> <span>${row.ucid ?? ""}</span>
<strong>currency id:</strong> <span>${row.currencyId ?? ""}</span>
<table><thead><tr><th>شبکه</th><th>وضعیت</th><th>واریز فعال</th></tr></thead><tbody></tbody></table>
</body></html>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function currencyOptions(mock: Mock, selected?: number, empty = false): string {
  return (empty ? `<option value="" ${selected === undefined ? "selected" : ""}>---------</option>` : "") +
    [...mock.currencies].map(([k, v]) => `<option value="${k}"\n                        ${selected === k ? "selected" : ""}>${esc(v)}</option>`).join("\n");
}

/** filters.py AlphaMarketManagementFilterset.qs: no filter set -> status=available only. */
function filterMarkets(mock: Mock, q: URLSearchParams): MockMarket[] {
  const fields = ["id", "side", "status", "base_currency", "quote_currency", "network", "contract_address", "native_currency", "is_prelaunch"];
  const applied = fields.some((f) => q.get(f));
  let list = [...mock.markets];
  // ChoiceFilter with an id not in choices: form invalid -> empty result (django-filter strict mode)
  for (const f of ["base_currency", "quote_currency"]) {
    const v = q.get(f);
    if (v && !mock.currencies.has(Number(v))) return [];
    if (v) list = list.filter((m) => String(m[f as "base_currency"]) === v);
  }
  if (q.get("status")) list = list.filter((m) => String(m.status) === q.get("status"));
  if (!applied) list = list.filter((m) => m.status === 1);
  return list.sort((a, b) => a.id - b.id).slice(0, 50);
}

function renderList(mock: Mock, q: URLSearchParams): string {
  const rows = filterMarkets(mock, q);
  const tbody = rows.length
    ? rows.map((m, i) => renderRow(mock, m, i + 1)).join("\n")
    : `<tr><td colspan="9">موردی یافت نشد</td></tr>`;
  return `<!DOCTYPE html><html><head><title>Alpha markets</title></head><body>
<form method="get" class="filter-form">
  <div class="form-row">
    <div class="col-md-3"><div class="form-group"><label for="id_base_currency">Base currency</label><select name="base_currency" class="form-control" id="id_base_currency">${currencyOptions(mock, Number(q.get("base_currency")) || undefined, true)}</select></div></div>
    <div class="col-md-3"><div class="form-group"><label for="id_quote_currency">Quote currency</label><select name="quote_currency" class="form-control" id="id_quote_currency">${currencyOptions(mock, Number(q.get("quote_currency")) || undefined, true)}</select></div></div>
  </div>
</form>
<button class="btn btn-success btn-sm" data-toggle="modal" data-target="#marketCreateModal">ایجاد بازار</button>
<div class="modal fade" id="marketCreateModal" tabindex="-1" role="dialog" data-backdrop="static"><div class="modal-dialog"><div class="modal-content">
<form method="post" action="/alpha/alpha-market/create/"><input type="hidden" name="csrfmiddlewaretoken" value="maskedTOKENnotsecret">
  <select name="status" class="form-control"><option value="1">available</option><option value="2">unavailable</option><option value="3">delisted</option></select>
  <input type="checkbox" name="is_prelaunch" id="marketCreateIsPrelaunch" class="form-check-input">
  <select name="side" class="form-control"><option value="1">both_side</option><option value="2">buy_only</option><option value="3">sell_only</option><option value="4">closed</option></select>
  <select name="base_token" id="baseTokenSelect" class="form-control" required></select>
  <select name="base_currency" class="form-control">${currencyOptions(mock)}</select>
  <select name="quote_currency" class="form-control">${currencyOptions(mock)}</select>
  <input type="text" name="quote_contract_address" class="form-control">
  <input type="number" step="0.0001" min="0" max="100" name="default_slippage_pct" class="form-control" value="1">
</form></div></div></div>
<div class="table-responsive"><table class="table table-striped table-hover">
<thead><tr><th>#</th><th>ID</th><th>Side</th><th>Status</th><th>Prelaunch</th><th>Base</th><th>Quote</th><th>Base token</th><th>عملیات</th></tr></thead>
<tbody>
${tbody}
</tbody></table></div>
</body></html>`;
}

function renderRow(mock: Mock, m: MockMarket, n: number): string {
  const t = mock.tokens.find((x) => x.id === m.base_token)!;
  const cur = (id: number) => esc(mock.currencies.get(id) ?? String(id));
  return `<tr>
<td>${n}</td>
<td class="copy-onclick highlighted">${m.id}</td>
<td>${SIDE[m.side]}</td>
<td>${STATUS[m.status]}</td>
<td>${m.is_prelaunch ? "پیش‌عرضه" : "عمومی"}</td>
<td>${cur(m.base_currency)}</td>
<td>${cur(m.quote_currency)}</td>
<td><div>${esc(t.network)}</div><div>Contract Address: ${esc(t.contract_address)}</div><div>Native Currency: ${t.native_currency}</div></td>
<td>
<div style="width: 45px" data-toggle="tooltip" title="عملیات" class="mx-auto"><div class="dropleft position-static">
  <button class="btn btn-outline-secondary btn-sm action-dropdown" type="button" data-toggle="dropdown"><i class="material-icons">more_vert</i></button>
  <div class="dropdown-menu">
    <button class="dropdown-item" data-toggle="modal" data-target="#marketDetailModal${m.id}">مشاهده جزئیات</button>
    <button class="dropdown-item" data-toggle="modal" data-target="#marketEditModal${m.id}">ویرایش بازار</button>
  </div></div></div>
<!-- Modal: Market Details -->
<div class="modal fade" id="marketDetailModal${m.id}" tabindex="-1"><div class="modal-dialog modal-lg"><div class="modal-content">
  <div class="modal-header"><h5 class="modal-title">جزئیات بازار</h5><button type="button" class="close" data-dismiss="modal">&times;</button></div>
  <div class="modal-body"><table class="table table-bordered table-sm">
    <tr><th>Market ID</th><td>${m.id}</td></tr>
    <tr><th>Trade Side</th><td>${SIDE[m.side]}</td></tr>
    <tr><th>Status</th><td>${STATUS[m.status]}</td></tr>
    <tr><th>Prelaunch Mode</th><td>
              ${m.is_prelaunch ? "پیش‌عرضه" : "عمومی"}
            </td></tr>
    <tr><th>Base Currency</th><td>${cur(m.base_currency)}</td></tr>
    <tr><th>Quote Currency</th><td>${cur(m.quote_currency)}</td></tr>
    <tr><th>Base Token ID</th><td>${t.id}</td></tr>
    <tr><th>Contract Address</th><td>${esc(t.contract_address)}</td></tr>
    <tr><th>Quote Contract Address</th><td>${esc(m.quote_contract_address)}</td></tr>
    <tr><th>Native Currency</th><td>${t.native_currency}</td></tr>
    <tr><th>Network</th><td>${esc(t.network)}</td></tr>
    <tr><th>Default Slippage</th><td>${m.default_slippage_pct}%</td></tr>
  </table></div></div></div></div>
<!-- Modal: Edit Market -->
<div class="modal fade" id="marketEditModal${m.id}" tabindex="-1"><div class="modal-dialog"><div class="modal-content">
  <form method="post" action="/alpha/alpha-market/${m.id}/edit/">
    <input type="hidden" name="csrfmiddlewaretoken" value="maskedTOKENnotsecret">
    <div class="modal-body">
      <div class="form-group"><label>Base Currency</label><select name="base_currency" class="form-control select2">
        ${currencyOptions(mock, m.base_currency, true)}
      </select></div>
      <div class="form-group"><label>Quote Currency</label><select name="quote_currency" class="form-control select2">
        ${currencyOptions(mock, m.quote_currency, true)}
      </select></div>
      <div class="form-group"><label>Base Token</label>
        <select name="base_token" id="baseTokenEditSelect${m.id}" class="form-control" data-initial-native="${t.native_currency}">
          <option value="${t.id}" selected>
            ${t.id} - ${esc(t.name)} (${esc(t.symbol)})
          </option>
        </select></div>
      <input type="text" name="quote_contract_address" class="form-control" value="${esc(m.quote_contract_address)}">
      <select name="status"><option value="${m.status}" selected>${STATUS[m.status]}</option></select>
      <select name="side"><option value="${m.side}" selected>${SIDE[m.side]}</option></select>
      <input type="checkbox" name="is_prelaunch" ${m.is_prelaunch ? "checked" : ""}>
      <input type="number" lang="en" step="0.0001" min="0" max="100" name="slippage_pct" class="form-control" value="${Number(m.default_slippage_pct).toFixed(4)}">
    </div>
  </form></div></div></div>
</td>
</tr>`;
}
