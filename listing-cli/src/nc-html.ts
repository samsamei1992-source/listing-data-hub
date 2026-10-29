// HTML parsing for the network_currency back office, built from the app's own source
// (/workspace/nc-src/network_currency; paths below are relative to its back_office/ unless noted).
//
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
import { parse, type HTMLElement } from "node-html-parser";

export class HtmlShapeError extends Error {}

// urls.py:9,18,19,22,30-34,35-37 under the "/network-currency/" mount (the mount comes from the guide's
// admin URL; the project's root urls.py is not in the source).
export const NC = {
  networks: "/network-currency/networks/",
  list: "/network-currency/currencies/",
  detail: (pk: number) => `/network-currency/currencies/${pk}/`,
  create: "/network-currency/currencies/create/",
  linkCreate: (pk: number) => `/network-currency/currencies/${pk}/networkcurrencies/create/`,
  linkUpdate: (pk: number) => `/network-currency/networkcurrencies/${pk}/update/`,
} as const;
const CURRENCY_DETAIL_RE = /^\/network-currency\/currencies\/(\d+)\/$/;
const NETWORK_DETAIL_RE = /^\/network-currency\/networks\/(\d+)\/$/;
const LINK_UPDATE_RE = /^\/network-currency\/networkcurrencies\/(\d+)\/update\/$/;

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

const norm = (s: string) => s.replace(/[\s_]+/g, " ").replace(/:$/, "").trim().toLowerCase();
const EMPTY_CELL = new Set(["", "—", "-", "None"]);
const text = (el: HTMLElement) => el.text.replace(/\s+/g, " ").trim();
const cellValue = (el: HTMLElement) => (EMPTY_CELL.has(text(el)) ? "" : text(el));
const pathOf = (href: string) => new URL(href, "http://x").pathname;

export function isLoginPage(html: string): boolean {
  return !!parse(html).querySelector('input[type="password"], input[name="password"]');
}

type Table = { el: HTMLElement; cols: Map<string, number>; rows: HTMLElement[][] };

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
    for (const tr of el.querySelectorAll("tbody tr").filter((tr) => tr !== head)) {
      const tds = tr.querySelectorAll("td");
      if (tds.length === 1 && tds[0]!.getAttribute("colspan")) continue; // empty_text row
      if (tds.length !== ths.length) throw new HtmlShapeError(`${what}: a row has ${tds.length} cells but the header has ${ths.length}`);
      rows.push(tds);
    }
    found.push({ el, cols, rows });
  }
  if (!found.length) throw new HtmlShapeError(`${what}: no <table> with header columns ${labels.map((l) => `"${l}"`).join(", ")}`);
  if (found.length > 1) throw new HtmlShapeError(`${what}: ${found.length} tables have header columns ${labels.join(", ")}`);
  return found[0]!;
}
const cell = (t: Table, tds: HTMLElement[], label: string) => tds[t.cols.get(norm(label))!]!;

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
  while (scope.parentNode && scope.parentNode.querySelectorAll("table").length === 1) scope = scope.parentNode;
  const pages = new Set<number>();
  for (const a of scope.querySelectorAll("a[href]")) {
    const p = new URL(a.getAttribute("href")!, "http://x").searchParams.get("page");
    if (p === null) continue;
    if (!/^[1-9]\d*$/.test(p)) throw new HtmlShapeError(`${what}: pager link has page="${p}", expected a page number`);
    pages.add(Number(p));
  }
  if (pages.has(current + 1)) return current + 1;
  const ahead = [...pages].filter((p) => p > current + 1);
  if (ahead.length) throw new HtmlShapeError(`${what}: page ${current} links to page ${Math.min(...ahead)} but not to page ${current + 1}`);
  return null;
}

/** One page of a paginated table: its rows and the next page number (null on the last page). */
export type Paged<T> = { rows: T[]; next: number | null };

/** The pks a row links to via `re` (any cell). Exactly one distinct pk is required. */
function rowPk(tds: HTMLElement[], re: RegExp, what: string): number {
  const pks = new Set<number>();
  for (const td of tds) for (const a of td.querySelectorAll("a[href]")) {
    const m = re.exec(pathOf(a.getAttribute("href")!));
    if (m) pks.add(Number(m[1]));
  }
  if (pks.size !== 1) throw new HtmlShapeError(`${what}: expected one detail link, found ${pks.size}`);
  return [...pks][0]!;
}

export type ListedNetwork = { pk: number; symbol: string; name: string; status: string };

/** networks/[?page=N] (NetworkTable, tables.py:8-31): pk from the networks/<pk>/ button, symbol and name cells. */
export function parseNetworkList(html: string, page = 1): Paged<ListedNetwork> {
  const what = page === 1 ? "network list" : `network list page ${page}`;
  const t = findTable(parse(html), [H.symbol, H.name, H.actions], what);
  const rows = t.rows.map((tds, i) => ({
    pk: rowPk(tds, NETWORK_DETAIL_RE, `${what} row ${i + 1}`),
    symbol: text(cell(t, tds, H.symbol)),
    name: text(cell(t, tds, H.name)),
    status: text(cell(t, tds, H.status)),
  }));
  return { rows, next: nextPage(t, page, what) };
}

export type ListedCurrency = { pk: number; symbol: string; currencyId: string; status: string };

/** currencies/?search=[&page=N] (CurrencyTable, tables.py:43-70): pk from the currencies/<pk>/ button. */
export function parseCurrencyList(html: string, page = 1): Paged<ListedCurrency> {
  const what = page === 1 ? "currency list" : `currency list page ${page}`;
  const t = findTable(parse(html), [H.currencyId, H.symbol, H.actions], what);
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
export type CurrencyDetail = { symbol: string; ucid: string; currencyId: string; links: ListedLink[] };

/**
 * currencies/<pk>/[?page=N]: <strong>label:</strong><span>value</span> fields and one page of the
 * network link table; `next` is the link table's next page (null on its last page).
 */
export function parseCurrencyDetail(html: string, page = 1): CurrencyDetail & { next: number | null } {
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
    if (v.length !== 1) throw new HtmlShapeError(`currency detail: expected one "${label}:" field, found ${v.length}`);
    return v[0]!;
  };
  const what = page === 1 ? "currency detail network table" : `currency detail network table page ${page}`;
  const t = findTable(root, [H.network, H.depositEnabled], what);
  return {
    symbol: one("symbol"),
    ucid: one("ucid"),
    currencyId: one("currency id"),
    links: t.rows.map((tds) => {
      const pks = tds.flatMap((td) => td.querySelectorAll("a[href]")).map((a) => LINK_UPDATE_RE.exec(pathOf(a.getAttribute("href")!))).filter((m) => m);
      if (pks.length > 1) throw new HtmlShapeError(`${what}: a row has more than one update link`);
      return { network: text(cell(t, tds, H.network)), status: text(cell(t, tds, H.status)), updatePk: pks[0] ? Number(pks[0][1]) : undefined };
    }),
    next: nextPage(t, page, what),
  };
}

export type Option = { value: string; text: string; selected: boolean };
export type FormInfo = { action: string; csrf: string; names: Set<string>; values: Map<string, string>; options: Map<string, Option[]> };

/**
 * The single POST form that has a csrfmiddlewaretoken and every name in `required` (and, if given, posts
 * to `action`). Pages with several POST forms (the currency detail page) are handled this way.
 */
export function parseForm(html: string, required: string[], what: string, action?: string): FormInfo {
  const root = parse(html);
  const forms = root.querySelectorAll("form").filter((f) => (f.getAttribute("method") ?? "").toLowerCase() === "post");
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
        options.set(n, el.querySelectorAll("option").map((o) => ({ value: o.getAttribute("value") ?? "", text: text(o), selected: o.hasAttribute("selected") })));
      }
    }
    return { action: f.getAttribute("action") ?? "", csrf: values.get("csrfmiddlewaretoken") ?? "", names, values, options };
  });
  const ok = infos.filter((i) => i.csrf && required.every((n) => i.names.has(n)) && (action === undefined || pathOf(i.action || "/") === action));
  if (ok.length === 1) return ok[0]!;
  if (ok.length > 1) throw new HtmlShapeError(`${what}: ${ok.length} POST forms match`);
  const best = infos.find((i) => i.csrf && (action === undefined || pathOf(i.action || "/") === action));
  const missing = best ? required.filter((n) => !best.names.has(n)) : [action ? `a POST form with action ${action}` : "csrfmiddlewaretoken"];
  throw new HtmlShapeError(`${what}: no POST form with csrfmiddlewaretoken and fields ${required.join(", ")} (missing: ${missing.join(", ")})`);
}

/** Network pks offered by a plain <select> (CurrencyForm.default_network is forms.Select, forms.py:42-44). */
export function selectValues(form: FormInfo, field: string, what: string): Set<number> {
  const opts = form.options.get(field);
  if (!opts) throw new HtmlShapeError(`${what}: "${field}" is not a <select>`);
  return new Set(opts.filter((o) => /^\d+$/.test(o.value)).map((o) => Number(o.value)));
}

export type LinkEdit = { network: number; contract_address: string; alias: string };

/**
 * networkcurrencies/<pk>/update/ (NetworkCurrencyUpdateView, views/network_currency.py:54-76, form
 * NetworkCurrencyEditForm, forms.py:126-130): the instance's network (the disabled select's selected
 * option), contract_address and alias. A null CharField renders as an empty value.
 */
export function parseLinkEdit(html: string, pk: number): LinkEdit {
  const what = `network link ${pk} edit form`;
  const f = parseForm(html, ["network", "contract_address", "alias"], what);
  const sel = (f.options.get("network") ?? []).filter((o) => o.selected && /^\d+$/.test(o.value));
  if (sel.length !== 1) throw new HtmlShapeError(`${what}: expected one selected network option, found ${sel.length}`);
  return { network: Number(sel[0]!.value), contract_address: f.values.get("contract_address") ?? "", alias: f.values.get("alias") ?? "" };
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
    for (let scope: HTMLElement | null = el.parentNode; scope; scope = scope.parentNode) {
      const named = scope.querySelectorAll("input[name], select[name], textarea[name]").filter((e) => e.getAttribute("type") !== "hidden");
      if (named.length === 1) return named[0]!.getAttribute("name")!;
      if (named.length > 1) return undefined;
    }
    return undefined;
  };
  for (const ul of root.querySelectorAll("ul.errorlist")) {
    const field = ul.classList.contains("nonfield") ? "(form)" : (/^id_(.+)_error$/.exec(ul.id ?? "")?.[1] ?? nameNear(ul));
    for (const m of ul.querySelectorAll("li").map(text).filter(Boolean)) out.push(`${field ?? "(unknown field)"}: ${m}`);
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
