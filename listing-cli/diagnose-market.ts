#!/usr/bin/env node
/** Read-only market-page diagnostics. Outputs structure, never HTML or control values. */
import { parse, type HTMLElement } from "node-html-parser";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  AdminClient,
  PATHS,
  readAdminEnv,
  redact,
  parseListPage,
} from "./http.js";

const REQUIRED = [
  "csrfmiddlewaretoken",
  "base_token",
  "base_currency",
  "quote_currency",
];
const MARKERS = [
  "marketCreateModal",
  "createMarketModal",
  "/alpha/alpha-market/create/",
  "base_token",
  "base_currency",
  "quote_currency",
  "csrfmiddlewaretoken",
  "FormData",
  "fetch(",
  "$.ajax",
  "$.post",
  ".serialize(",
  "addEventListener",
  "preventDefault",
];
const identifier = (s: string | undefined): string | null => {
  if (s === undefined) return null;
  return /^[\w .:#/-]{0,160}$/.test(s) ? s : "[nonstandard identifier omitted]";
};
function route(value: string | undefined, base: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol)) return "[non-HTTP action]";
    return (
      (url.origin === new URL(base).origin ? "" : "[other origin]") +
      url.pathname
    );
  } catch {
    return "[invalid URL]";
  }
}
function owner(element: HTMLElement): HTMLElement | undefined {
  for (let parent = element.parentNode; parent; parent = parent.parentNode)
    if (parent.tagName === "FORM") return parent;
  return undefined;
}

export function inspectMarketHtml(html: string, pageUrl: string) {
  const defaultParserFormCount = parse(html).querySelectorAll("form").length;
  const root = parse(html, { parseNoneClosedTags: true });
  const controls = root.querySelectorAll("input, select, textarea");
  const forms = root.querySelectorAll("form");
  const formReports = forms.map((form, index) => {
    const nested = controls.filter((control) => owner(control) === form);
    const linked = form.id
      ? controls.filter((control) => control.getAttribute("form") === form.id)
      : [];
    const names = [
      ...new Set(
        [...nested, ...linked]
          .map((c) => c.getAttribute("name"))
          .filter((x): x is string => !!x),
      ),
    ];
    const method = (form.getAttribute("method") ?? "get").toLowerCase();
    const actionPath = route(form.getAttribute("action"), pageUrl);
    const fields = Object.fromEntries(
      REQUIRED.map((name) => [
        name,
        {
          named: names.includes(name),
          nested: nested.some((c) => c.getAttribute("name") === name),
          linkedFromOutside: linked.some(
            (c) => c.getAttribute("name") === name,
          ),
        },
      ]),
    );
    const rejections: string[] = [];
    if (method !== "post")
      rejections.push("method is not POST (may be submitted by JavaScript)");
    if (actionPath !== PATHS.create)
      rejections.push(
        "action is missing or differs from market-create endpoint",
      );
    for (const name of REQUIRED)
      if (!nested.some((c) => c.getAttribute("name") === name))
        rejections.push(`missing nested named control: ${name}`);
    return {
      index,
      id: identifier(form.getAttribute("id")),
      method,
      action: actionPath,
      actionAttributePresent: form.hasAttribute("action"),
      onsubmitAttributePresent: form.hasAttribute("onsubmit"),
      fields,
      names: names.map((n) => identifier(n)),
      controlIds: [...nested, ...linked]
        .map((c) => identifier(c.getAttribute("id")))
        .filter(Boolean),
      currentCheckWouldAccept: rejections.length === 0,
      rejections,
    };
  });
  formReports.sort((a, b) => {
    const rank = (f: typeof a) =>
      (f.action === PATHS.create ? 10 : 0) +
      (/creat|add/i.test(f.id ?? "") ? 5 : 0);
    return rank(b) - rank(a) || a.index - b.index;
  });
  const fieldInventory = REQUIRED.map((name) => ({
    name,
    namedControls: controls.filter((c) => c.getAttribute("name") === name)
      .length,
    matchingIdWithoutName: controls.filter(
      (c) =>
        !c.getAttribute("name") &&
        (c.id ?? "").toLowerCase().includes(name.replaceAll("_", "")),
    ).length,
    unownedNamedControls: controls.filter(
      (c) =>
        c.getAttribute("name") === name && !owner(c) && !c.hasAttribute("form"),
    ).length,
  }));
  const creationControls = root
    .querySelectorAll("button, a, input")
    .filter((element) => {
      const hints = [
        element.id,
        element.getAttribute("data-target"),
        element.getAttribute("data-bs-target"),
        element.getAttribute("href"),
        element.getAttribute("formaction"),
      ]
        .filter(Boolean)
        .join(" ");
      return /creat|add.*market|market.*add/i.test(hints);
    })
    .map((element) => ({
      tag: element.tagName.toLowerCase(),
      id: identifier(element.getAttribute("id")),
      type: identifier(element.getAttribute("type")),
      target: identifier(
        element.getAttribute("data-target") ??
          element.getAttribute("data-bs-target"),
      ),
      href: route(element.getAttribute("href"), pageUrl),
      formAction: route(element.getAttribute("formaction"), pageUrl),
      hasOnclick: element.hasAttribute("onclick"),
    }));
  const scripts = root.querySelectorAll("script");
  let parserResult: {
    recognized: boolean;
    canCreate?: boolean;
    existingMarketCount?: number;
    error?: string;
  };
  try {
    const page = parseListPage(html);
    parserResult = {
      recognized: page !== null,
      canCreate: page?.canCreate,
      existingMarketCount: page?.markets.length,
    };
  } catch (e) {
    parserResult = { recognized: false, error: (e as Error).message };
  }
  return {
    htmlBytes: Buffer.byteLength(html),
    passwordInputPresent: !!root.querySelector('input[type="password"]'),
    parserResult,
    parserOptions: { parseNoneClosedTags: true },
    defaultParserFormCount,
    formCount: forms.length,
    rawFormOpeningCount: (html.match(/<form\b/gi) ?? []).length,
    rawFormClosingCount: (html.match(/<\/form\s*>/gi) ?? []).length,
    formsShown: Math.min(formReports.length, 40),
    forms: formReports.slice(0, 40),
    fieldInventory,
    creationControls: creationControls.slice(0, 40),
    creationRelatedIds: root
      .querySelectorAll("[id]")
      .filter((e) => /creat|add.*market|market.*add/i.test(e.id))
      .slice(0, 60)
      .map((e) => identifier(e.id)),
    scripts: {
      total: scripts.length,
      externalPaths: scripts
        .map((s) => route(s.getAttribute("src"), pageUrl))
        .filter(Boolean)
        .slice(0, 40),
      inlineMarkers: MARKERS.filter((marker) =>
        scripts.some((s) => !s.hasAttribute("src") && s.text.includes(marker)),
      ),
    },
    omitted: [
      "cookies",
      "response headers",
      "input values",
      "option values",
      "HTML source",
      "JavaScript source",
      "URL query strings and fragments",
    ],
  };
}

export async function diagnoseMarket(
  argv: string[],
  env: NodeJS.ProcessEnv,
  io: { out: (s: string) => void; err: (s: string) => void },
): Promise<number> {
  let base: string | undefined, quote: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== "--base" && arg !== "--quote") {
      io.err("usage: npx tsx diagnose-market.ts [--base <id> --quote <id>]");
      return 2;
    }
    const value = argv[++i];
    if (
      !value ||
      !/^[1-9]\d*$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    ) {
      io.err("base and quote must be positive integer IDs");
      return 2;
    }
    if (arg === "--base") base = value;
    else quote = value;
  }
  if (!!base !== !!quote) {
    io.err("provide both --base and --quote");
    return 2;
  }
  const { admin, errors, secrets } = readAdminEnv(env);
  if (!admin || errors.length) {
    io.err(redact(errors.join("\n"), secrets));
    return 1;
  }
  const client = new AdminClient(admin, () => {});
  const probes: Array<{
    label: string;
    path: string;
    query?: Record<string, string>;
  }> = [{ label: "unfiltered market list", path: PATHS.list }];
  if (base && quote)
    probes.push({
      label: "filtered market pair",
      path: PATHS.list,
      query: { base_currency: base, quote_currency: quote },
    });
  const pages: unknown[] = [];
  for (const probe of probes) {
    try {
      const response = await client.get(probe.path, probe.query);
      // Register token values before redacting output, even if a token appears in an ID/action.
      const root = parse(response.text);
      for (const control of root.querySelectorAll("input")) {
        if (
          /csrf|token|secret|password|session/i.test(
            control.getAttribute("name") ?? "",
          )
        ) {
          const value = control.getAttribute("value");
          if (value) secrets.push(value);
        }
      }
      pages.push({
        label: probe.label,
        requestPath: probe.path,
        filtered: !!probe.query,
        status: response.status,
        redirectPath: route(response.location ?? undefined, admin.base),
        ...inspectMarketHtml(
          response.text,
          client.url(probe.path, probe.query),
        ),
      });
    } catch (e) {
      pages.push({ label: probe.label, error: (e as Error).message });
    }
  }
  io.out(
    redact(
      JSON.stringify(
        {
          diagnosticVersion: 2,
          node: process.version,
          platform: process.platform,
          readOnly: true,
          note: "Only GET requests were sent. No listings or logo files were changed. Form values and raw source are deliberately omitted.",
          pages,
        },
        null,
        2,
      ),
      secrets,
    ),
  );
  return 0;
}
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain)
  diagnoseMarket(process.argv.slice(2), process.env, {
    out: console.log,
    err: console.error,
  })
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      console.error("diagnostic failed; no POST requests were sent");
      process.exitCode = 1;
    });
