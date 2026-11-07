import assert from "node:assert/strict";
import { it } from "node:test";
import { inspectMarketHtml, diagnoseMarket } from "../diagnose-market.js";
import { startMock, COOKIE, SESSION, CSRF } from "./mock-admin.js";

it("diagnostics explain JavaScript-style and externally linked forms without printing values", () => {
  const html =
    '<form id="createMarketForm"><input name="csrfmiddlewaretoken" value="do-not-print"><select id="baseTokenSelect"></select></form><input name="base_currency" form="createMarketForm" value="never-print"><script>fetch("/alpha/alpha-market/create/", {method:"POST"})</script>';
  const report = inspectMarketHtml(
    html,
    "https://example.invalid/alpha/alpha-market/",
  );
  assert.equal(report.forms[0]!.method, "get");
  assert.equal(report.forms[0]!.action, null);
  assert.equal(report.forms[0]!.fields.base_currency!.linkedFromOutside, true);
  assert.equal(report.forms[0]!.fields.base_token!.named, false);
  assert.ok(report.scripts.inlineMarkers.includes("fetch("));
  assert.doesNotMatch(JSON.stringify(report), /do-not-print|never-print/);
});
it("diagnostics strip URL queries and never expose cookies or CSRF values", async () => {
  const mock = await startMock();
  const output: string[] = [];
  try {
    const code = await diagnoseMarket(
      ["--base", "500", "--quote", "10"],
      {
        ADMIN_BASE_URL: mock.base,
        ADMIN_COOKIE: COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      },
      { out: (s) => output.push(s), err: (s) => output.push(s) },
    );
    assert.equal(code, 0);
    const report = JSON.parse(output.join("\n"));
    assert.equal(report.pages.length, 2);
    assert.equal(mock.requests.length, 2);
    assert.equal(mock.posts().length, 0);
    assert.equal(report.pages[0].parserResult.canCreate, true);
    assert.doesNotMatch(
      output.join("\n"),
      new RegExp(SESSION + "|" + CSRF + "|maskedTOKENnotsecret"),
    );
    const stripped = inspectMarketHtml(
      '<script src="/static/create.js?secret=HIDDEN"></script>',
      mock.base,
    );
    assert.deepEqual(stripped.scripts.externalPaths, ["/static/create.js"]);
    assert.doesNotMatch(JSON.stringify(stripped), /HIDDEN/);
  } finally {
    await mock.close();
  }
});

it("preserves mismatched server form wrappers instead of orphaning their fields", () => {
  const html =
    '<html><body><form id="filter_form"><select name="base_currency"></select><select name="quote_currency"></select></form><div id="marketCreateModal"><form method="post" action="/alpha/alpha-market/create/"><div class="row"><input name="csrfmiddlewaretoken"><select name="base_token"></select><select name="base_currency"></select><select name="quote_currency"></select></form></div></body></html>';
  const report = inspectMarketHtml(
    html,
    "https://example.invalid/alpha/alpha-market/",
  );
  assert.equal(report.rawFormOpeningCount, 2);
  assert.equal(report.rawFormClosingCount, 2);
  assert.equal(report.defaultParserFormCount, 1);
  assert.equal(report.formCount, 2);
  const form = report.forms.find(
    (f) => f.action === "/alpha/alpha-market/create/",
  )!;
  assert.equal(form.currentCheckWouldAccept, true);
  for (const field of report.fieldInventory)
    assert.equal(field.unownedNamedControls, 0);
});
