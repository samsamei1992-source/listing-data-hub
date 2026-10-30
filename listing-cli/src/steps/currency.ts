// Currency step: create network_currency Currency drafts and their NetworkCurrency links ("network
// links") through the back office forms (source: /workspace/nc-src/network_currency/back_office).
// Phase 1 (reads only, dry-run and apply): resolve every network named in the manifest on the network
// list, find each currency by exact symbol, check ucid, read its existing links (through their edit
// pages, the only place contract_address/alias are shown), read the forms (CSRF token, field names).
// Any failure stops the batch before the first POST. Phase 2 (--apply): create in manifest order,
// verify each create by reading the admin again, stop at the first failure. Nothing is retried or launched.
import { decodeMessagesCookie, formatFlash, readAdminEnv, SESSION_ERROR, type HttpResult } from "../admin.js";
import { linkKey, type Currency, type LoadedManifest, type NetworkLink, type NetworkRef } from "../manifest.js";
import { NcClient } from "../nc-client.js";
import {
  HtmlShapeError,
  isLoginPage,
  NC,
  parseCurrencyDetail,
  parseCurrencyList,
  parseForm,
  parseFormErrors,
  parseLinkEdit,
  parseNetworkList,
  selectValues,
  titleOf,
  type CurrencyDetail,
  type FormInfo,
  type LinkEdit,
  type ListedNetwork,
  type Paged,
} from "../nc-html.js";
import type { Row, Status } from "../report.js";
import { StepAbort, type Step, type StepOptions, type StepResult } from "./types.js";

// forms.py:33 (CurrencyForm.Meta.fields) and forms.py:72-91 (NetworkCurrencyForm.Meta.fields); no prefixes.
const CURRENCY_FIELDS = ["symbol", "name", "display_precision", "ucid", "binance_symbol", "scale", "default_network"];
const LINK_DECIMALS = ["high_volume_withdraw_threshold", "confirmation_deposit_min", "detection_deposit_min", "deposit_fee", "deposit_max"] as const;
const LINK_CHECKBOXES = ["deposit_enabled", "withdraw_enabled", "high_volume_withdraw_enabled", "withdraw_gateway_enabled"] as const;
const LINK_FIELDS = ["currency", "network", "withdraw_fee", "withdraw_max", "withdraw_min", "decimals", "contract_address", "alias", ...LINK_DECIMALS, ...LINK_CHECKBOXES];

const UNKNOWN = "outcome UNKNOWN: the row may or may not exist. Check the admin before re-running (a re-run checks first); not retried";

export const currencyStep: Step = {
  name: "currency",
  implemented: true,
  preflight: (env) => {
    const r = readAdminEnv(env, []); // cookie names are deployment-specific: only a non-empty single line
    return { errors: r.errors, secrets: r.secrets };
  },
  run: runCurrency,
};

type Result = { status: Status; detail: string };
type LinkPlan = { l: NetworkLink; label: string; net?: ListedNetwork; existing?: string; body?: URLSearchParams; error?: string; result?: Result };
type CurPlan = {
  c: Currency;
  defaultNet?: ListedNetwork;
  pk?: number;
  existing?: string;
  body?: URLSearchParams;
  error?: string;
  result?: Result;
  links: LinkPlan[];
};

async function runCurrency(lm: LoadedManifest, opts: StepOptions): Promise<StepResult> {
  const currencies = lm.manifest.currencies;
  if (!currencies.length) throw new Error("currency step needs currencies[] in the manifest");
  const { admin } = readAdminEnv(opts.env, []);
  if (!admin) throw new Error("ADMIN_* env invalid"); // preflight already reported the details
  const log: string[] = [];
  const client = new NcClient(admin, (s) => log.push(s), opts.secrets);

  // Phase 1: reads only.
  const needNetworks = currencies.some((c) => c.default_network !== undefined || c.network_links.length);
  const networks = needNetworks ? await networkList(client, (s) => log.push(s)) : [];
  const plans: CurPlan[] = [];
  for (const c of currencies) {
    const cp: CurPlan = { c, links: c.network_links.map((l) => ({ l, label: linkLabel(c, l) })) };
    plans.push(cp);
    if (c.default_network !== undefined) {
      const r = resolveNetwork(c.default_network, networks);
      if ("error" in r) cp.error = `default_network: ${r.error}`;
      else cp.defaultNet = r.net;
    }
    const keys = new Map<string, string>();
    for (const lp of cp.links) {
      const r = resolveNetwork(lp.l.network, networks);
      if ("error" in r) {
        lp.error = r.error;
        continue;
      }
      lp.net = r.net;
      const k = linkKey({ ...lp.l, network: r.net.pk });
      const prev = keys.get(k);
      if (prev) lp.error = `same network/contract_address/alias as "${prev}" (network ${netName(r.net)}); remove one`;
      else keys.set(k, lp.label);
    }
    if (cp.error) continue;
    const found = await findCurrency(client, c, (s) => log.push(s));
    if (found.error) {
      cp.error = found.error;
      continue;
    }
    if (found.pk !== undefined) {
      cp.pk = found.pk;
      cp.existing = found.note;
      const todo = cp.links.filter((lp) => !lp.error);
      if (!todo.length) continue;
      const lf = linkForm(client, found.pk, found.html!);
      if (lf.error) {
        for (const lp of todo) lp.error = lf.error;
        continue;
      }
      const edits = new Map<number, LinkEdit>();
      for (const lp of todo) {
        const m = await matchLinks(client, found.pk, found.detail!, lp, edits);
        if (m.error) lp.error = m.error;
        else if (m.hits.length > 1) lp.error = `${m.hits.length} links with this network/contract_address/alias already exist on currency pk=${found.pk} (link pks ${m.hits.join(", ")}); resolve by hand`;
        else if (m.hits.length === 1) lp.existing = `exists: link pk=${m.hits[0]} on currency pk=${found.pk}`;
        else lp.body = linkBody(lf.form!.csrf, found.pk, lp);
      }
      continue;
    }
    // New currency: the create form gives the CSRF token; default_network must be one of its options.
    const html = await page(client, NC.create);
    const form = shape(() => parseForm(html, CURRENCY_FIELDS, "currency create form"), client.url(NC.create));
    client.addSecret(form.csrf);
    if (cp.defaultNet && !shape(() => selectValues(form, "default_network", "currency create form"), client.url(NC.create)).has(cp.defaultNet.pk)) {
      cp.error = `default_network: ${netName(cp.defaultNet)} is listed on the network page but not offered by the create form's default_network select`;
    } else cp.body = currencyBody(form.csrf, cp);
  }

  const failed = plans.some((p) => p.error || p.links.some((l) => l.error));
  if (failed || !opts.apply) {
    const note = failed ? "\n[not sent: batch has failures]" : "";
    for (const cp of plans) {
      cp.result = cp.error ? fail(cp.error) : cp.existing ? skip(cp.existing) : { status: "would-create", detail: currencySummary(cp, lm) + note };
      if (!failed && cp.body) log.push(`\n[dry-run] ${cp.c.symbol}: would send\n${client.describePost(NC.create, cp.body)}`);
      for (const lp of cp.links) {
        if (lp.error) lp.result = fail(lp.error);
        else if (lp.existing) lp.result = skip(lp.existing);
        else {
          lp.result = { status: "would-create", detail: linkSummary(lp) + (cp.pk === undefined ? "\n(after the currency is created)" : "") + note };
          if (failed) continue;
          if (lp.body) log.push(`\n[dry-run] ${lp.label}: would send\n${client.describePost(NC.linkCreate(cp.pk!), lp.body, NC.detail(cp.pk!))}`);
          else {
            // pk and a fresh token are only known after the currency exists; 0 marks the placeholder.
            const d = client.describePost(NC.linkCreate(0), linkBody("csrf-from-form", 0, lp), NC.detail(0));
            log.push(
              `\n[dry-run] ${lp.label}: would send after creating ${cp.c.symbol} (pk and CSRF token read from its detail page then)\n` +
                d.replaceAll("/currencies/0/", "/currencies/<new-pk>/").replace("currency=0&", "currency=<new-pk>&"),
            );
          }
        }
      }
    }
    return { rows: toRows(plans, lm), log };
  }

  // Phase 2: write, in manifest order, stopping at the first failure.
  let stopped = false;
  const notSent = (summary: string): Result => ({ status: "would-create", detail: `${summary}\n[not sent: stopped after an earlier failure]` });
  for (const cp of plans) {
    if (cp.existing) cp.result = skip(cp.existing);
    else if (stopped) cp.result = notSent(currencySummary(cp, lm));
    else {
      cp.result = await guarded(() => createCurrency(client, cp, (s) => log.push(s)));
      if (cp.result.status !== "created") stopped = true;
    }
    for (const lp of cp.links) {
      if (lp.existing) lp.result = skip(lp.existing);
      else if (stopped || cp.pk === undefined) lp.result = notSent(linkSummary(lp));
      else {
        lp.result = await guarded(() => createLink(client, cp.pk!, lp, (s) => log.push(s)));
        if (lp.result.status !== "created") stopped = true;
      }
    }
  }
  return { rows: toRows(plans, lm), log };
}

// ---- reads -------------------------------------------------------------------

/** GET a page that must be a normal 200 admin page; anything else is a session/permission problem. */
async function page(client: NcClient, p: string, q?: Record<string, string>, perm?: string): Promise<string> {
  const r = await client.get(p, q);
  const where = `GET ${client.url(p, q)}`;
  if (r.status === 200 && !isLoginPage(r.text)) return r.text;
  if (r.status === 200) throw new StepAbort(`${SESSION_ERROR} (${where} showed a login form)`);
  const loc = r.location ? ` -> ${r.location}` : "";
  if (r.location && /login/i.test(r.location)) throw new StepAbort(`${SESSION_ERROR} (${where} returned ${r.status}${loc})`);
  throw new StepAbort(`${where} returned ${r.status}${loc}: ${SESSION_ERROR}, or the account lacks ${perm ?? "the view permission"}, or the id/route is wrong`);
}

/** Hard cap on pages read from one paginated table; more than this fails instead of reading on. */
export const MAX_PAGES = 50;

/**
 * Every page of a paginated table, read-only: GET p?q, then p?q&page=N while the pager links to the
 * next page. Fails on more than MAX_PAGES pages, on a page whose rows equal an earlier page's (Django's
 * paginator answers an out-of-range page with the last page) and on a row key seen on an earlier page
 * (a loop, or the list changed while it was read). Returns the merged rows and page 1's HTML.
 */
async function allPages<T>(
  client: NcClient,
  p: string,
  q: Record<string, string>,
  perm: string,
  what: string,
  parse: (html: string, page: number) => Paged<T>,
  key: (row: T) => string | undefined,
  log: (s: string) => void,
): Promise<{ rows: T[]; first: string }> {
  const rows: T[] = [];
  const keys = new Set<string>();
  const seenPages = new Map<string, number>();
  let first = "";
  for (let n = 1; ; ) {
    const query = n === 1 ? q : { ...q, page: String(n) };
    const html = await page(client, p, query, perm);
    if (n === 1) first = html;
    const url = client.url(p, query);
    const r = shape(() => parse(html, n), url);
    const sig = JSON.stringify(r.rows);
    const same = seenPages.get(sig);
    if (same !== undefined) throw new StepAbort(`page not recognised (${url}): ${what} page ${n} has the same rows as page ${same} (page loop); not guessing`);
    seenPages.set(sig, n);
    for (const row of r.rows) {
      const k = key(row);
      if (k !== undefined && keys.has(k)) throw new StepAbort(`page not recognised (${url}): ${what} page ${n} repeats ${k} from an earlier page (page loop, or the list changed while it was read); re-run`);
      if (k !== undefined) keys.add(k);
      rows.push(row);
    }
    if (r.next === null) {
      if (n > 1) log(`[read-only] ${what}: ${n} pages, ${rows.length} rows`);
      return { rows, first };
    }
    if (n >= MAX_PAGES) throw new StepAbort(`${what} has more than ${MAX_PAGES} pages (${url} links to page ${r.next}); refusing to read further, nothing sent`);
    n = r.next;
  }
}

function shape<T>(fn: () => T, url: string): T {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof HtmlShapeError)) throw e;
    throw new StepAbort(`page not recognised (${url}): ${e.message}. See src/nc-html.ts and README "Currency step > HTML the parser expects"`);
  }
}

const netName = (n: ListedNetwork) => `${n.symbol} (pk=${n.pk}, "${n.name}")`;

/**
 * networks/ (NetworkListView, views/network.py:21-36; excludes deleted networks, needs view_network),
 * every page. The view has no filterset (unlike the currency list), so there is no way to narrow it.
 */
async function networkList(client: NcClient, log: (s: string) => void): Promise<ListedNetwork[]> {
  const r = await allPages(client, NC.networks, {}, "network_currency.view_network", "network list", parseNetworkList, (n) => `network pk=${n.pk}`, log);
  return r.rows;
}

/** currencies/<pk>/ with every page of its link table; fields come from page 1, whose HTML is returned too. */
async function currencyDetail(client: NcClient, pk: number, log: (s: string) => void): Promise<{ d: CurrencyDetail; html: string }> {
  let d: CurrencyDetail | undefined;
  const r = await allPages(
    client,
    NC.detail(pk),
    {},
    "network_currency.view_currency_detail",
    `currency pk=${pk} network table`,
    (html, n) => {
      const x = parseCurrencyDetail(html, n);
      d ??= x;
      return { rows: x.links, next: x.next };
    },
    (l) => (l.updatePk === undefined ? undefined : `link pk=${l.updatePk}`),
    log,
  );
  return { d: { symbol: d!.symbol, ucid: d!.ucid, currencyId: d!.currencyId, links: r.rows }, html: r.first };
}

/** A number must be a listed pk; a string must equal exactly one listed symbol (case-sensitive). */
export function resolveNetwork(ref: NetworkRef, networks: ListedNetwork[]): { net: ListedNetwork } | { error: string } {
  if (typeof ref === "number") {
    const n = networks.find((x) => x.pk === ref);
    return n ? { net: n } : { error: `network pk ${ref} is not on the admin network list (unknown or deleted)` };
  }
  const exact = networks.filter((x) => x.symbol === ref);
  if (exact.length === 1) return { net: exact[0]! };
  if (exact.length > 1) return { error: `network symbol "${ref}" matches ${exact.length} networks (${exact.map(netName).join("; ")}); use the pk` };
  const near = networks.filter((x) => x.symbol.toLowerCase() === ref.toLowerCase());
  return { error: `no network has symbol "${ref}"${near.length ? ` (case differs: ${near.map(netName).join("; ")})` : ""}` };
}

export type ResolvedCurrencyId = { currencyId: number; pk: number; adminSymbol: string };

/**
 * Resolve a currency symbol to its launched admin currency_id via currencies/?search= (paginated).
 * Exact case-insensitive symbol match, exactly one row, and that row must already have a currency_id.
 * A draft that has not been launched fails before the caller sends anything.
 */
export async function resolveCurrencyIdBySymbol(client: NcClient, symbol: string, log: (s: string) => void): Promise<ResolvedCurrencyId | { error: string }> {
  const { rows } = await allPages(client, NC.list, { search: symbol }, "network_currency.view_currency", `currency search "${symbol}"`, parseCurrencyList, (r) => `currency pk=${r.pk}`, log);
  const hits = rows.filter((r) => r.symbol.toLowerCase() === symbol.toLowerCase());
  const pks = [...new Set(hits.map((r) => r.pk))];
  if (pks.length > 1) return { error: `${pks.length} currencies have symbol "${symbol}" (case-insensitive): pks ${pks.join(", ")}; resolve by hand` };
  if (!pks.length) return { error: `currency ${symbol} was not found in the network_currency list` };
  const row = hits.find((r) => r.pk === pks[0])!;
  if (!/^[1-9]\d*$/.test(row.currencyId)) return { error: `currency ${symbol} not launched yet: launch it in the panel first` };
  return { currencyId: Number(row.currencyId), pk: row.pk, adminSymbol: row.symbol };
}

type Found = { pk?: number; detail?: CurrencyDetail; html?: string; note?: string; error?: string };

/** Natural key: symbol compared case-insensitively; exactly one row may match, and its ucid must equal ours. */
async function findCurrency(client: NcClient, c: Currency, log: (s: string) => void): Promise<Found> {
  // filters.py:65-72: search is icontains on symbol/name/binance_symbol (+ currency_id when digits), so
  // only rows whose symbol cell equals ours count. Deleted currencies are not listed (views/currency.py:41).
  const { rows } = await allPages(client, NC.list, { search: c.symbol }, "network_currency.view_currency", `currency search "${c.symbol}"`, parseCurrencyList, (r) => `currency pk=${r.pk}`, log);
  const pks = [...new Set(rows.filter((r) => r.symbol.toLowerCase() === c.symbol.toLowerCase()).map((r) => r.pk))];
  if (pks.length > 1) return { error: `${pks.length} currencies have symbol "${c.symbol}" (case-insensitive): pks ${pks.join(", ")}; resolve by hand` };
  if (!pks.length) return {};
  const pk = pks[0]!;
  const { d, html: dhtml } = await currencyDetail(client, pk, log);
  if (d.symbol.toLowerCase() !== c.symbol.toLowerCase()) return { error: `currency pk=${pk}: list shows symbol "${c.symbol}" but the detail page shows "${d.symbol}"; check by hand` };
  if (d.ucid !== String(c.ucid)) return { error: `conflict: currency pk=${pk} "${d.symbol}" already exists with ucid ${d.ucid || "(blank)"}, manifest has ucid ${c.ucid}; not creating a duplicate` };
  const caseNote = d.symbol !== c.symbol ? ` (admin spells the symbol "${d.symbol}")` : "";
  return { pk, detail: d, html: dhtml, note: `exists: pk=${pk} ucid=${d.ucid} currency_id=${d.currencyId || "none (not launched)"}${caseNote}` };
}

type LinkForm = { form?: FormInfo; error?: string };

/**
 * The link form is the modal on the currency detail page (currency_detail.html:146-154), posting to
 * networkcurrencies/create/; it is rendered only with add_networkcurrency (views/currency.py:132-134).
 * NetworkCurrencyForm(currency=...) makes currency a hidden input preset to the pk (forms.py:110-112).
 */
function linkForm(client: NcClient, pk: number, detailHtml: string): LinkForm {
  const form = shape(() => parseForm(detailHtml, LINK_FIELDS, "network link form on the currency page", NC.linkCreate(pk)), client.url(NC.detail(pk)));
  client.addSecret(form.csrf);
  const hidden = form.values.get("currency");
  if (hidden !== String(pk)) return { error: `link form's hidden currency is "${hidden ?? ""}" but the currency pk is ${pk}; refusing to post` };
  return { form };
}

/**
 * Existing links with our key. The detail table shows only str(network) per link (tables.py:83-114), so
 * every link on a network with the same str() is opened on its edit page to read network pk,
 * contract_address and alias. A link without an edit button (no change_networkcurrency) cannot be checked.
 */
async function matchLinks(client: NcClient, pk: number, d: CurrencyDetail, lp: LinkPlan, cache: Map<number, LinkEdit>): Promise<{ hits: number[]; error?: string }> {
  const net = lp.net!;
  const same = d.links.filter((x) => x.network === `${net.symbol} - (${net.name})`);
  const blind = same.filter((x) => x.updatePk === undefined).length;
  if (blind) {
    return {
      hits: [],
      error:
        `currency pk=${pk} already has ${blind} link(s) on ${netName(net)} without an edit button, so their contract_address/alias cannot be read ` +
        `(needs network_currency.change_networkcurrency); not creating`,
    };
  }
  const hits: number[] = [];
  for (const x of same) {
    let e = cache.get(x.updatePk!);
    if (!e) {
      const html = await page(client, NC.linkUpdate(x.updatePk!), undefined, "network_currency.change_networkcurrency");
      e = shape(() => parseLinkEdit(html, x.updatePk!), client.url(NC.linkUpdate(x.updatePk!)));
      cache.set(x.updatePk!, e);
    }
    if (linkKey(e) === linkKey({ ...lp.l, network: net.pk })) hits.push(x.updatePk!);
  }
  return { hits };
}

// ---- request bodies ------------------------------------------------------------

function currencyBody(csrf: string, cp: CurPlan): URLSearchParams {
  const c = cp.c;
  const b = new URLSearchParams();
  b.set("csrfmiddlewaretoken", csrf);
  b.set("symbol", c.symbol);
  b.set("name", c.name);
  b.set("display_precision", String(c.display_precision));
  b.set("ucid", String(c.ucid));
  b.set("binance_symbol", c.binance_symbol ?? "");
  b.set("scale", String(c.scale));
  if (cp.defaultNet) b.set("default_network", String(cp.defaultNet.pk));
  // never sent: currency_id, status, hide_deposit_withdraw, std_name (server forces status=draft)
  return b;
}

/** currency is always the URL pk: the caller passes the same number for the URL and the body. */
function linkBody(csrf: string, currencyPk: number, lp: LinkPlan): URLSearchParams {
  const l = lp.l;
  const b = new URLSearchParams();
  b.set("csrfmiddlewaretoken", csrf);
  b.set("currency", String(currencyPk));
  b.set("network", String(lp.net!.pk));
  b.set("withdraw_fee", l.withdraw_fee);
  b.set("withdraw_max", l.withdraw_max);
  b.set("withdraw_min", l.withdraw_min);
  b.set("decimals", String(l.decimals));
  b.set("contract_address", l.contract_address);
  if (l.alias !== undefined) b.set("alias", l.alias);
  for (const k of LINK_DECIMALS) if (l[k] !== undefined) b.set(k, l[k]!);
  for (const k of LINK_CHECKBOXES) if (l[k]) b.set(k, "on"); // unchecked checkboxes are left out
  return b;
}

// ---- writes ----------------------------------------------------------------------

/** Phase-2 page/shape problems become a failed row instead of aborting the report. */
async function guarded(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof StepAbort) return fail(e.message);
    throw e;
  }
}

async function createCurrency(client: NcClient, cp: CurPlan, log: (s: string) => void): Promise<Result> {
  const html = await page(client, NC.create, undefined, "network_currency.add_currency"); // fresh token right before the POST
  const form = shape(() => parseForm(html, CURRENCY_FIELDS, "currency create form"), client.url(NC.create));
  client.addSecret(form.csrf);
  cp.body!.set("csrfmiddlewaretoken", form.csrf);
  // success_url = currency_list (views/currency.py:55); form_valid forces status=draft (:61)
  const out = await submit(client, NC.create, cp.body!, NC.create, NC.list, "network_currency.add_currency");
  if (out.result) return out.result;
  const found = await findCurrency(client, cp.c, log);
  if (found.error) return fail(`POST redirected to the list (candidate success) but the check failed: ${found.error}${out.flash}`);
  if (found.pk === undefined) return fail(`POST redirected to the list but no currency with symbol "${cp.c.symbol}" is listed; check the admin before re-running${out.flash}`);
  cp.pk = found.pk;
  return { status: "created", detail: `pk=${found.pk} (draft; currency_id ${found.detail!.currencyId || "none until launch"})${out.flash}` };
}

async function createLink(client: NcClient, pk: number, lp: LinkPlan, log: (s: string) => void): Promise<Result> {
  const html = await page(client, NC.detail(pk), undefined, "network_currency.view_currency_detail"); // fresh form + token
  const lf = linkForm(client, pk, html);
  if (lf.error) return fail(lf.error);
  const body = linkBody(lf.form!.csrf, pk, lp);
  // get_success_url -> currency_detail(pk=URL currency_id) (views/network_currency.py:49-51)
  const out = await submit(client, NC.linkCreate(pk), body, NC.detail(pk), NC.detail(pk), "network_currency.add_networkcurrency");
  if (out.result) return out.result;
  const { d } = await currencyDetail(client, pk, log);
  const m = await matchLinks(client, pk, d, lp, new Map());
  if (m.error) return fail(`POST redirected to the currency page (candidate success) but the check failed: ${m.error}${out.flash}`);
  if (m.hits.length === 1) return { status: "created", detail: `link pk=${m.hits[0]} on currency pk=${pk} (draft)${out.flash}` };
  return fail(`POST redirected to the currency page but ${m.hits.length} matching links are listed there; check the admin before re-running${out.flash}`);
}

/** One POST and the guide's response table. `result` set = not a candidate success. */
async function submit(client: NcClient, p: string, body: URLSearchParams, formPage: string, expected: string, perm: string): Promise<{ result?: Result; flash: string }> {
  let r: HttpResult;
  try {
    r = await client.post(p, body, formPage);
  } catch (e) {
    return { result: { status: "failed-unknown", detail: `no response (${(e as Error).message}); ${UNKNOWN}` }, flash: "" };
  }
  let flash = "";
  try {
    const msgs = decodeMessagesCookie(r.setCookies);
    if (msgs?.length) flash = ` ${formatFlash(msgs)}`;
  } catch {
    // flash text is informational only
  }
  if (r.status >= 500) return { result: { status: "failed-unknown", detail: `HTTP ${r.status}; ${UNKNOWN}${flash}` }, flash };
  if (r.status === 302 || r.status === 303) {
    const to = r.location ? new URL(r.location, client.env.base) : undefined;
    if (to && /login/i.test(to.pathname)) return { result: fail(`${SESSION_ERROR} (POST redirected to ${r.location})`), flash };
    if (to && to.origin === client.env.base && to.pathname === expected) return { flash };
    return { result: fail(`POST redirected to ${r.location ?? "(no Location)"}, expected ${expected}; not treated as success. Check the admin before re-running${flash}`), flash };
  }
  if (r.status === 200) {
    if (isLoginPage(r.text)) return { result: fail(`${SESSION_ERROR} (POST answered with a login form)`), flash };
    const errs = parseFormErrors(r.text);
    if (errs.length) return { result: fail(`form rejected (nothing created):\n${errs.join("\n")}${flash}`), flash };
    return { result: fail(`POST answered 200 with no recognisable form errors (title "${titleOf(r.text)}"); not treated as success, check the admin${flash}`), flash };
  }
  if (r.status === 403 || r.status === 404 || r.status === 405) {
    return { result: fail(`HTTP ${r.status}${titleOf(r.text) ? ` (${titleOf(r.text)})` : ""}: check CSRF, the session, the ${perm} permission, the ids and the route${flash}`), flash };
  }
  return { result: fail(`unexpected HTTP ${r.status}${flash}`), flash };
}

// ---- report ----------------------------------------------------------------------

const fail = (detail: string): Result => ({ status: "failed", detail });
const skip = (detail: string): Result => ({ status: "skipped", detail });

function linkLabel(c: Currency, l: NetworkLink): string {
  return `${c.symbol} net=${l.network}${l.alias ? ` alias=${l.alias}` : ""}`;
}
function listingLines(lm: LoadedManifest, symbol: string): string {
  const rows = lm.manifest.listing_rows?.filter((r) => r.symbol.toLowerCase() === symbol.toLowerCase()) ?? [];
  if (!rows.length) return "";
  return rows.map((r) => `admin network: chain=${r.desk_network} contract=${r.contract_address} decimals=${r.decimals} native quote=${r.native_quote}`).join("\n");
}
function currencySummary(cp: CurPlan, lm: LoadedManifest): string {
  const c = cp.c;
  const base = `name="${c.name}" ucid=${c.ucid} display_precision=${c.display_precision} scale=${c.scale}${cp.defaultNet ? ` default_network=${netName(cp.defaultNet)}` : ""}`;
  const extra = listingLines(lm, c.symbol);
  return extra ? `${base}\n${extra}` : base;
}
function linkSummary(lp: LinkPlan): string {
  const l = lp.l;
  const on = (["deposit_enabled", "withdraw_enabled", "high_volume_withdraw_enabled", "withdraw_gateway_enabled"] as const).filter((k) => l[k]);
  return `network=${lp.net ? netName(lp.net) : l.network} contract_address=${l.contract_address || "(native)"} fee=${l.withdraw_fee} min=${l.withdraw_min} max=${l.withdraw_max} decimals=${l.decimals}${on.length ? ` on: ${on.join(",")}` : ""}`;
}

function toRows(plans: CurPlan[], lm: LoadedManifest): Row[] {
  const rows: Row[] = [];
  for (const cp of plans) {
    const detail =
      cp.result?.status === "skipped" && cp.existing && listingLines(lm, cp.c.symbol)
        ? `${cp.existing}\n${listingLines(lm, cp.c.symbol)}`
        : cp.result!.detail;
    rows.push({ token: cp.c.symbol, step: "currency", status: cp.result!.status, detail });
    for (const lp of cp.links) rows.push({ token: lp.label, step: "network-link", ...lp.result! });
  }
  return rows;
}
