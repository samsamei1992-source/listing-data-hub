#!/usr/bin/env node
import { parse } from "node-html-parser";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateBatchFolder } from "./listing.js";
import { NcClient, AdminClient, PATHS, parseListPage, readAdminEnv, redact, resolveCurrencyIdBySymbol, resolveToken } from "./http.js";

const USAGE = "Usage: npx tsx set-prelaunch.ts <batch-folder> [--public] [--exclude SYMBOL,...] [--apply]\nSets existing batch markets to پیش‌عرضه, or عمومی with --public. Default: read-only preview.";

/** Read current successful form controls so editing the checkbox preserves other values. */
export function prelaunchForm(html: string, base: string, id: number, targetPrelaunch = true) {
  const endpoint = `/alpha/alpha-market/${id}/edit/`;
  const root = parse(html, { parseNoneClosedTags: true });
  const forms = root.querySelectorAll("form").filter(f => {
    const action = f.getAttribute("action");
    if (!action || f.getAttribute("method")?.toLowerCase() !== "post") return false;
    const url = new URL(action, base);
    return url.origin === base && url.pathname === endpoint && !url.search && !url.hash;
  });
  if (forms.length !== 1) throw new Error(`expected one POST edit form for market ${id}`);
  const form = forms[0]!;
  const body = new URLSearchParams();
  for (const el of form.querySelectorAll("input, select, textarea")) {
    let owner = el.parentNode;
    while (owner && owner.tagName !== "FORM") owner = owner.parentNode;
    if (owner !== form) throw new Error("nested edit forms are not supported");
    const name = el.getAttribute("name");
    if (!name) continue;
    if (el.hasAttribute("form") && el.getAttribute("form") !== form.id)
      throw new Error(`unexpected form owner for ${name}`);
    if (el.hasAttribute("disabled") || el.closest("fieldset[disabled]"))
      throw new Error(`disabled edit control: ${name}`);
    if (el.tagName === "SELECT") {
      const options = el.querySelectorAll("option");
      const selected = options.filter(o => o.hasAttribute("selected"));
      if (!selected.length && !el.hasAttribute("multiple") && options[0]) selected.push(options[0]);
      for (const o of selected) {
        if (o.hasAttribute("disabled")) throw new Error(`disabled selected option: ${name}`);
        body.append(name, o.getAttribute("value") ?? o.text);
      }
    } else if (el.tagName === "TEXTAREA") body.append(name, el.text);
    else {
      const type = (el.getAttribute("type") ?? "text").toLowerCase();
      if (["submit", "button", "reset"].includes(type)) continue;
      if (["file", "image"].includes(type)) throw new Error(`unsupported edit control: ${name}`);
      if (["checkbox", "radio"].includes(type) && !el.hasAttribute("checked")) continue;
      body.append(name, el.getAttribute("value") ?? (["checkbox", "radio"].includes(type) ? "on" : ""));
    }
  }
  for (const name of ["csrfmiddlewaretoken", "base_currency", "quote_currency", "base_token", "quote_contract_address", "status", "side", "slippage_pct"]) {
    if (body.getAll(name).length !== 1) throw new Error(`missing or ambiguous edit field: ${name}`);
  }
  const checkboxes = form.querySelectorAll('input[name="is_prelaunch"]');
  if (checkboxes.length !== 1 || checkboxes[0]!.getAttribute("type")?.toLowerCase() !== "checkbox")
    throw new Error("missing or ambiguous prelaunch checkbox");
  const enabled = checkboxes[0]!.hasAttribute("checked");
  if (targetPrelaunch) body.set("is_prelaunch", checkboxes[0]!.getAttribute("value") ?? "on");
  else body.delete("is_prelaunch"); // An unchecked HTML checkbox must be omitted, not posted as "false".
  return { endpoint, body, enabled };
}

export async function runPrelaunch(argv: string[], env: NodeJS.ProcessEnv, io = { out: console.log, err: console.error }): Promise<number> {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) { io.out(USAGE); return 0; }
  const credentials = readAdminEnv(env);
  const log = (s: string) => io.out(redact(s, credentials.secrets));
  const error = (s: string) => io.err(redact(s, credentials.secrets));
  let folder: string | undefined;
  let apply = false;
  let targetPrelaunch = true;
  const excluded = new Set<string>();
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--apply") apply = true;
      else if (arg === "--public") targetPrelaunch = false;
      else if (arg === "--exclude") {
        const value = argv[++i];
        if (!value || value.startsWith("-")) throw new Error("--exclude requires symbols");
        for (const s of value.split(",")) {
          if (!/^[a-z0-9_]+$/i.test(s.trim())) throw new Error("invalid excluded symbol");
          excluded.add(s.trim().toLowerCase());
        }
      } else if (arg.startsWith("-") || folder) throw new Error(`unexpected argument: ${arg}`);
      else folder = arg;
    }
    if (!folder) throw new Error("batch folder is required");
  } catch (e) { error(`${(e as Error).message}\n${USAGE}`); return 2; }
  try {
    const loaded = validateBatchFolder(folder);
    if (!loaded.batch || loaded.errors.length) throw new Error(loaded.errors.join("\n"));
    const batch = loaded.batch;
    for (const symbol of excluded)
      if (!batch.rows.some(r => r.symbol.toLowerCase() === symbol)) throw new Error(`excluded symbol not found: ${symbol}`);
    const markets = batch.markets.filter(m => !excluded.has(m.base_currency.toLowerCase()));
    if (!markets.length) throw new Error("no markets remain after exclusions");
    if (!credentials.admin) throw new Error(credentials.errors.join("\n"));
    const admin = credentials.admin;
    const nc = new NcClient(admin, log, credentials.secrets);
    const client = new AdminClient(admin, log);
    const resolve = async (symbol: string) => {
      const result = await resolveCurrencyIdBySymbol(nc, symbol, log);
      if ("error" in result) throw new Error(result.error);
      return result.currencyId;
    };
    const inspect = async (baseId: number, quoteId: number, tokenId: number, expectedId?: number) => {
      const response = await client.get(PATHS.list, { base_currency: baseId, quote_currency: quoteId });
      if (response.status !== 200) throw new Error(`market list returned HTTP ${response.status}`);
      const page = parseListPage(response.text);
      if (!page) throw new Error("unrecognized market list");
      const matches = page.markets.filter(m => m.base_currency === baseId && m.quote_currency === quoteId);
      if (matches.length !== 1 || matches[0]!.base_token !== tokenId || (expectedId !== undefined && matches[0]!.id !== expectedId))
        throw new Error("existing market missing, ambiguous, or has a different identity");
      const id = matches[0]!.id;
      const current = prelaunchForm(response.text, admin.base, id, targetPrelaunch);
      for (const [name, expected] of [["base_currency", baseId], ["quote_currency", quoteId], ["base_token", tokenId]] as const)
        if (current.body.get(name) !== String(expected)) throw new Error(`edit form ${name} differs from market identity`);
      nc.addSecret(current.body.get("csrfmiddlewaretoken")!);
      return { ...current, id };
    };
    const plans = [];
    let failures = 0;
    const target = targetPrelaunch ? "پیش‌عرضه" : "عمومی";
    log(`mode: ${apply ? "APPLY" : "preview"}; preflight: ${markets.length} batch markets; target: ${target}`);
    for (const market of markets) {
      try {
        const baseId = await resolve(market.base_currency), quoteId = await resolve(market.quote_currency);
        const token = await resolveToken(client, market.contract_address, market.network, quoteId, market.decimals);
        const current = await inspect(baseId, quoteId, token.id);
        plans.push({ label: market.base_currency, baseId, quoteId, tokenId: token.id, id: current.id });
        log(`${market.base_currency}: id=${current.id} ${current.enabled === targetPrelaunch ? `already ${target}` : `would set ${target}`}`);
      } catch (e) { failures++; error(`${market.base_currency}: ${(e as Error).message}`); }
    }
    if (failures) throw new Error(`preflight failed for ${failures} market(s); no POSTs sent`);
    if (!apply) { log("preview complete; use --apply to update these batch markets"); return 0; }
    let updated = 0, skipped = 0;
    for (const plan of plans) {
      const current = await inspect(plan.baseId, plan.quoteId, plan.tokenId, plan.id);
      if (current.enabled === targetPrelaunch) { skipped++; log(`${plan.label}: already ${target}; skipped`); continue; }
      const csrf = nc.getCookie("csrftoken");
      if (csrf) current.body.set("csrfmiddlewaretoken", csrf);
      let response;
      try { response = await nc.post(current.endpoint, current.body, PATHS.list); }
      catch { throw new Error(`${plan.label}: POST outcome unknown; check admin before retrying`); }
      if (response.status >= 500) throw new Error(`${plan.label}: HTTP ${response.status}; POST outcome unknown; check admin`);
      if (response.status !== 302 || !response.location || new URL(response.location, admin.base).origin !== admin.base || new URL(response.location, admin.base).pathname !== PATHS.list)
        throw new Error(`${plan.label}: unexpected edit response HTTP ${response.status}; inspect admin`);
      const after = await inspect(plan.baseId, plan.quoteId, plan.tokenId, plan.id);
      if (after.enabled !== targetPrelaunch) throw new Error(`${plan.label}: edit did not set ${target}`);
      updated++;
      log(`${plan.label}: id=${plan.id} updated to ${target}`);
    }
    log(`complete: updated=${updated} skipped=${skipped}`);
    return 0;
  } catch (e) { error(`${(e as Error).message}\nStopped; earlier successful edits remain applied.`); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await runPrelaunch(process.argv.slice(2), process.env);
