// Market step: create AlphaMarket rows through the back office create form.
// Phase 1 (reads only) checks every market; any failure stops the batch before the first POST.
// Phase 2 (--apply only) POSTs the missing markets one by one and confirms each on the list page.
import {
  AdminClient,
  decodeMessagesCookie,
  formatFlash,
  networkOf,
  parseListPage,
  PATHS,
  readAdminEnv,
  SESSION_ERROR,
  type AutocompleteItem,
  type FlashMessage,
  type ListedMarket,
  type ListPage,
} from "../admin.js";
import { EVM_ADDRESS_RE, MARKET_SIDE, MARKET_STATUS, type CurrencyRef, type LoadedManifest, type Market } from "../manifest.js";
import { NcClient } from "../nc-client.js";
import type { Row } from "../report.js";
import { resolveCurrencyIdBySymbol } from "./currency.js";
import { StepAbort, type Step, type StepOptions, type StepResult } from "./types.js";

export { StepAbort };

export const marketStep: Step = {
  name: "market",
  implemented: true,
  preflight: (env) => {
    const r = readAdminEnv(env);
    return { errors: r.errors, secrets: r.secrets };
  },
  run: runMarket,
};

type Plan = {
  m: Market;
  label: string;
  baseId?: number;
  quoteId?: number;
  /** Shown on dry-run rows when a symbol was resolved to an id. */
  resolvedNote?: string;
  existing?: ListedMarket;
  body?: URLSearchParams;
  tokenNote?: string;
  error?: string;
  /** Alpha token missing in admin; skip this market without failing the batch. */
  unsynced?: boolean;
};

async function runMarket(lm: LoadedManifest, opts: StepOptions): Promise<StepResult> {
  const markets = lm.manifest.markets;
  if (!markets.length) throw new Error("market step needs markets[] in the manifest");
  const { admin } = readAdminEnv(opts.env);
  if (!admin) throw new Error("ADMIN_* env invalid"); // preflight already reported the details
  const log: string[] = [];
  const client = new AdminClient(admin, (s) => log.push(s));

  // Phase 1a: a symbol is resolved on the network_currency list before any alpha read or POST.
  const nc = new NcClient(admin, (s) => log.push(s), opts.secrets);
  const resolved = new Map<string, { currencyId: number } | { error: string }>();
  const plans: Plan[] = [];
  for (const m of markets) {
    const plan: Plan = { m, label: `${m.base_currency}/${m.quote_currency}` };
    plans.push(plan);
    const base = await resolveCurrencyRef(nc, "base_currency", m.base_currency, resolved, (s) => log.push(s));
    const quote = await resolveCurrencyRef(nc, "quote_currency", m.quote_currency, resolved, (s) => log.push(s));
    const problems = [base, quote].flatMap((r) => ("error" in r ? [r.error] : []));
    plan.resolvedNote = [base, quote].flatMap((r) => ("note" in r && r.note ? [r.note] : [])).join("; ");
    if (problems.length) {
      plan.error = problems.join("; ");
      continue;
    }
    if (!("id" in base) || !("id" in quote)) continue;
    plan.baseId = base.id;
    plan.quoteId = quote.id;
    if (plan.baseId === plan.quoteId) plan.error = `base_currency and quote_currency both resolve to ${plan.baseId}`;
  }
  const seenPairs = new Map<string, number>();
  plans.forEach((plan, i) => {
    if (plan.error || plan.baseId === undefined || plan.quoteId === undefined) return;
    const key = `${plan.baseId}/${plan.quoteId}`;
    const prev = seenPairs.get(key);
    if (prev !== undefined) plan.error = `duplicate pair after resolving currency symbols: ${key} (also markets[${prev}])`;
    else seenPairs.set(key, i);
  });

  // Phase 1b: read-only alpha checks for every market whose currencies resolved.
  for (const plan of plans) {
    if (plan.error || plan.baseId === undefined || plan.quoteId === undefined) continue;
    const m = plan.m;
    const page = await listPair(client, plan.baseId, plan.quoteId);
    plan.label = pairLabel(plan.baseId, plan.quoteId, page);
    const unknown = [plan.baseId, plan.quoteId].filter((c) => !page.currencies.has(c));
    if (unknown.length) {
      plan.error = `currency id(s) ${unknown.join(", ")} not in the admin currency list`;
      continue;
    }
    const exact = page.markets.filter((r) => r.base_currency === plan.baseId && r.quote_currency === plan.quoteId);
    const other = page.markets.filter((r) => !exact.includes(r));
    if (other.length) {
      plan.error = `list filter returned other markets (ids ${other.map((r) => r.id).join(", ")}); refusing to guess`;
      continue;
    }
    if (exact.length) {
      plan.existing = exact[0];
      continue;
    }
    try {
      const deskBatch = Boolean(lm.manifest.listing_rows?.length);
      const tok = await resolveToken(client, m, deskBatch ? plan.quoteId : undefined);
      plan.tokenNote = tok.note;
      plan.body = buildBody(admin.csrf, m, plan.baseId, plan.quoteId, tok.id, tok.native);
      if (!page.canCreate) log.push(`warning: ${plan.label}: list page shows no create form for this account (missing create permission?)`);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.startsWith("token not synced:")) {
        plan.unsynced = true;
        continue;
      }
      plan.error = msg;
    }
  }

  const rows: Row[] = [];
  const row = (p: Plan, status: Row["status"], detail: string) => rows.push({ token: p.label, step: "market", status, detail });
  const blocked = plans.some((p) => p.error);
  const toCreate = plans.filter((p) => p.body);

  for (const p of plans) {
    if (p.error) row(p, "failed", p.error);
    else if (p.unsynced) row(p, "skipped", "token not synced");
    else if (p.existing) row(p, "skipped", existingDetail(p.existing));
  }
  if (blocked || !opts.apply) {
    for (const p of toCreate) {
      if (!blocked) log.push(`\n[dry-run] ${p.label}: would send\n${client.describePost(p.body!)}`);
      row(p, "would-create", `${summary(p)}${blocked ? "\n[not sent: batch has failures]" : ""}`);
    }
    return { rows: sortLike(plans, rows), log };
  }

  // Phase 2: write.
  let aborted = false;
  for (const p of toCreate) {
    if (aborted) {
      row(p, "would-create", `${summary(p)}\n[not sent: stopped after an earlier failure]`);
      continue;
    }
    const res = await client.postCreate(p.body!);
    let flash: FlashMessage[] | null = null;
    try {
      flash = decodeMessagesCookie(res.setCookies);
    } catch (e) {
      log.push(`warning: ${p.label}: could not decode messages cookie: ${(e as Error).message}`);
    }
    const flashText = flash?.length ? formatFlash(flash) : "(no flash message)";
    if (res.status !== 302) {
      row(p, "failed", `create POST returned ${res.status}, expected 302${titleOf(res.text)}`);
      aborted = true;
      continue;
    }
    if (res.location && /login/i.test(res.location)) {
      row(p, "failed", `${SESSION_ERROR} (create redirected to ${res.location})`);
      aborted = true;
      continue;
    }
    let after: ListPage;
    try {
      after = await listPair(client, p.baseId!, p.quoteId!);
    } catch (e) {
      if (!(e instanceof StepAbort)) throw e;
      row(p, "failed", `${flashText}\nPOST answered 302 but the list re-check failed: ${e.message}; check it by hand`);
      aborted = true;
      continue;
    }
    const found = after.markets.find((r) => r.base_currency === p.baseId && r.quote_currency === p.quoteId);
    const ok = flash?.some((f) => f.level === 25) && !flash.some((f) => f.level >= 40);
    if (found && ok) row(p, "created", `id=${found.id} ${flashText}`);
    else {
      row(p, "failed", `${flashText}${found ? `\nmarket id=${found.id} is listed now; check it by hand` : "\nnot in list after POST"}`);
      aborted = true;
    }
  }
  return { rows: sortLike(plans, rows), log };
}

async function resolveCurrencyRef(
  nc: NcClient,
  field: "base_currency" | "quote_currency",
  ref: CurrencyRef,
  cache: Map<string, { currencyId: number } | { error: string }>,
  log: (s: string) => void,
): Promise<{ id: number; note?: string } | { error: string }> {
  if (typeof ref === "number") return { id: ref };
  const key = ref.toLowerCase();
  let hit = cache.get(key);
  if (!hit) {
    const r = await resolveCurrencyIdBySymbol(nc, ref, log);
    if ("error" in r) hit = { error: r.error };
    else {
      hit = { currencyId: r.currencyId };
      log(`resolved currency "${ref}" -> ${r.currencyId} (network_currency pk=${r.pk}, symbol "${r.adminSymbol}")`);
    }
    cache.set(key, hit);
  }
  if ("error" in hit) return { error: hit.error };
  return { id: hit.currencyId, note: `${field} "${ref}" -> ${hit.currencyId}` };
}

async function listPair(client: AdminClient, baseId: number, quoteId: number): Promise<ListPage> {
  // filters.py: with no filter set the list shows status=available only; any set filter disables
  // that default, so base_currency+quote_currency also finds unavailable and delisted markets.
  const r = await client.get(PATHS.list, { base_currency: baseId, quote_currency: quoteId });
  if (r.status !== 200) throw new StepAbort(`${SESSION_ERROR} (list returned ${r.status}${r.location ? ` -> ${r.location}` : ""})`);
  const page = parseListPage(r.text);
  if (!page) throw new StepAbort(`${SESSION_ERROR} (list page did not contain the market filter form)`);
  return page;
}

type Resolved = { id: number; native: number; note: string };

async function resolveToken(client: AdminClient, m: Market, quoteCurrencyId?: number): Promise<Resolved> {
  const ref = m.base_token;
  if (typeof ref === "number") {
    // AlphaTokenDetailView: GET ?id= -> {native_currency, name} or 404 {"error": "not found"}
    const r = await client.get(PATHS.tokenDetail, { id: ref });
    if (r.status === 404) throw new Error(`base_token ${ref}: alpha token not found`);
    if (r.status !== 200) throw new StepAbort(`${SESSION_ERROR} (token-detail returned ${r.status})`);
    const j = parseJson(r.text, "token-detail") as { native_currency?: unknown; name?: unknown };
    const native = Number(j.native_currency);
    if (!Number.isInteger(native)) throw new Error(`base_token ${ref}: token has no native_currency`);
    return { id: ref, native, note: `base_token=${ref} (${String(j.name)}, native_currency=${native})` };
  }
  const r = await client.get(PATHS.autocomplete, { q: ref.contract_address });
  if (r.status !== 200) throw new StepAbort(`${SESSION_ERROR} (autocomplete returned ${r.status})`);
  const results = ((parseJson(r.text, "autocomplete") as { results?: AutocompleteItem[] }).results ?? []);
  const evm = EVM_ADDRESS_RE.test(ref.contract_address);
  const same = (a: string) => (evm ? a.toLowerCase() === ref.contract_address.toLowerCase() : a === ref.contract_address);
  const deskMatch = quoteCurrencyId !== undefined;
  const nativeFilter = ref.native_currency ?? quoteCurrencyId;
  const hits = results.filter((t) => {
    if (!same(String(t.contract_address ?? ""))) return false;
    if (nativeFilter !== undefined && t.native_currency !== nativeFilter) return false;
    if (!deskMatch && ref.network !== undefined && networkOf(t)?.toLowerCase() !== ref.network.toLowerCase()) return false;
    return true;
  });
  const want = deskMatch
    ? `contract ${ref.contract_address} native_currency ${nativeFilter}`
    : `contract ${ref.contract_address}${ref.network ? ` network ${ref.network}` : ""}${nativeFilter !== undefined ? ` native_currency ${nativeFilter}` : ""}`;
  if (!hits.length) throw new Error(`token not synced: no alpha token matches ${want}`);
  if (hits.length > 1) {
    throw new Error(
      `base_token: ${hits.length} alpha tokens match ${want}: ${hits.map((h) => `"${h.text}" network=${networkOf(h) ?? "?"} native_currency=${h.native_currency}`).join("; ")}`,
    );
  }
  const t = hits[0]!;
  if (!Number.isInteger(t.native_currency)) throw new Error(`base_token: token ${t.id} has no native_currency`);
  const net = networkOf(t);
  return {
    id: t.id,
    native: t.native_currency!,
    note: `base_token=${t.id} ("${t.text}"${net ? `, network=${net}` : ""}, native_currency=${t.native_currency})`,
  };
}

/**
 * Form fields of AlphaMarketCreateView.post (views.py) / alpha_market_create_above_table.html.
 * quote_contract_address: the view requires it when base_token.native_currency != quote_currency and
 * overwrites it with '' otherwise; we fail instead of letting a provided value be dropped silently.
 */
function buildBody(csrf: string, m: Market, baseId: number, quoteId: number, tokenId: number, native: number): URLSearchParams {
  const needsQuote = native !== quoteId;
  if (needsQuote && !m.quote_contract_address) {
    throw new Error(`quote_contract_address is required: token native_currency ${native} != quote_currency ${quoteId}`);
  }
  if (!needsQuote && m.quote_contract_address) {
    throw new Error(`quote_contract_address must be omitted: token native_currency equals quote_currency ${quoteId} (server would discard it)`);
  }
  const b = new URLSearchParams();
  b.set("csrfmiddlewaretoken", csrf);
  b.set("status", String(MARKET_STATUS[m.status]));
  if (m.is_prelaunch) b.set("is_prelaunch", "on"); // unchecked checkbox is simply absent
  b.set("side", String(MARKET_SIDE[m.side]));
  b.set("base_token", String(tokenId));
  b.set("base_currency", String(baseId));
  b.set("quote_currency", String(quoteId));
  b.set("quote_contract_address", needsQuote ? m.quote_contract_address! : "");
  b.set("default_slippage_pct", String(m.default_slippage_pct));
  return b;
}

function pairLabel(baseId: number, quoteId: number, page: ListPage): string {
  const b = page.currencies.get(baseId);
  const q = page.currencies.get(quoteId);
  return b && q ? `${b}/${q} (${baseId}/${quoteId})` : `${baseId}/${quoteId}`;
}

function existingDetail(r: ListedMarket): string {
  return `exists: id=${r.id} status=${r.status ?? "?"} side=${r.side ?? "?"} base_token=${r.base_token ?? "?"}${r.network ? ` network=${r.network}` : ""}`;
}

function summary(p: Plan): string {
  const m = p.m;
  const resolved = p.resolvedNote ? `${p.resolvedNote}; ` : "";
  return `${resolved}${p.tokenNote} status=${m.status} side=${m.side} prelaunch=${m.is_prelaunch} slippage=${m.default_slippage_pct}`;
}

function titleOf(html: string): string {
  const t = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();
  return t ? `: ${t}` : "";
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new StepAbort(`${SESSION_ERROR} (${what} did not return JSON)`);
  }
}

function sortLike(plans: Plan[], rows: Row[]): Row[] {
  const order = new Map(plans.map((p, i) => [p.label, i]));
  return [...rows].sort((a, b) => (order.get(a.token) ?? 0) - (order.get(b.token) ?? 0));
}
