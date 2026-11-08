import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadContentBatch, runContent, type ContentPayload } from "../content.js";

const TOKEN = "mock-content-admin-secret";
const BASE = "https://content.invalid";
const ENDPOINT = "/content-manager/collection-types/api::currency.currency";
type Entry = ContentPayload & { documentId: string; updatedAt?: string };

function fixture(t: TestContext, rows = "4,4,فور,38557\n") {
  const dir = mkdtempSync(path.join(tmpdir(), "content-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "tokens.csv"), `symbol,name,fa_name,ucid\n${rows}`);
  return dir;
}

function mock(t: TestContext, entries: Entry[] = []) {
  const requests: Array<{ method: string; url: URL; body?: ContentPayload }> = [];
  const state = {
    entries, requests, status: 200, writeStatus: 200, malformedList: false, ignoreFilter: false,
    loseWriteResponse: false, badWriteResponse: false, redirect: false,
    responseBody: undefined as unknown, writeErrorBody: undefined as unknown,
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, BASE);
    assert.equal(init?.redirect, "manual");
    assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as ContentPayload : undefined;
    requests.push({ url, method, body });
    if (state.redirect) return new Response(null, { status: 302, headers: { Location: "https://elsewhere.invalid" } });
    if (state.status !== 200) return Response.json({ error: { message: `echoed ${TOKEN}` } }, { status: state.status });
    if (method !== "GET" && state.writeStatus !== 200) return Response.json(state.writeErrorBody ?? { error: `echoed ${TOKEN}` }, { status: state.writeStatus });
    if (method === "GET") {
      assert.equal(url.pathname, ENDPOINT);
      assert.equal(url.searchParams.get("page"), "1");
      const symbol = url.searchParams.get("filters[symbol][$eqi]");
      assert.ok(symbol);
      const results = state.ignoreFilter ? entries : entries.filter(entry => entry.symbol.toLowerCase() === symbol.toLowerCase());
      return Response.json(state.responseBody ?? (state.malformedList ? { results } : {
        results, pagination: { page: 1, pageSize: 100, pageCount: results.length ? 1 : 0, total: results.length },
      }));
    }
    assert.ok(body);
    assert.equal((init?.headers as Record<string, string>)["Content-Type"], "application/json");
    if (body.symbol !== body.symbol.toLowerCase()) return Response.json({
      error: { message: "Validation failed", details: { errors: [{ path: ["symbol"], message: "symbol must be lowercase" }] } },
    }, { status: 400 });
    let saved: Entry;
    if (method === "POST") {
      assert.equal(url.pathname, ENDPOINT);
      saved = { ...body, documentId: `doc${entries.length + 1}` };
      entries.push(saved);
    } else {
      assert.equal(method, "PUT");
      const index = entries.findIndex(entry => url.pathname === `${ENDPOINT}/${entry.documentId}`);
      assert.ok(index >= 0);
      saved = { ...entries[index]!, ...body };
      entries[index] = saved;
    }
    if (state.loseWriteResponse) throw new Error(`connection lost ${TOKEN}`);
    if (state.badWriteResponse) return Response.json({ data: { ...saved, faName: "wrong" } });
    return Response.json({ data: saved, meta: { availableLocales: [], availableStatus: [] } });
  });
  return state;
}

async function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  const logs: string[] = [];
  const code = await runContent(args, { CONTENT_BASE_URL: BASE, CONTENT_ADMIN_TOKEN: TOKEN, ...env }, {
    out: message => logs.push(message), err: message => logs.push(message),
  });
  assert.ok(!logs.join("\n").includes(TOKEN));
  return { code, output: logs.join("\n") };
}

test("reads an existing desk CSV without requiring settings, logos or optional content", t => {
  const dir = fixture(t);
  assert.deepEqual(loadContentBatch(dir), [{ name: "4", symbol: "4", faName: "فور" }]);
});

test("raw tokens and pasted Bearer headers produce the same single-prefix Authorization header", async t => {
  const dir = fixture(t);
  const api = mock(t);
  for (const token of [TOKEN, `Bearer ${TOKEN}`, `  Bearer ${TOKEN}  `]) {
    // The mock asserts the exact outgoing Authorization value on every request.
    assert.equal((await run([dir], { CONTENT_ADMIN_TOKEN: token })).code, 0);
  }
  assert.equal(api.requests.length, 3);
  assert.ok(api.requests.every(request => request.method === "GET"));
});

test("auth diagnostics use the existing token, expose no credentials and perform one GET only", async t => {
  const api = mock(t);
  const result = await run(["--diagnose-auth"]);
  assert.equal(result.code, 0);
  assert.match(result.output, /fingerprint \(SHA-256\): [a-f0-9]{16}/);
  assert.match(result.output, /expiry claim: unavailable/);
  assert.match(result.output, /authenticated content lookup succeeded/);
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0]!.method, "GET");
});

test("diagnostics show an expired JWT claim without printing any decoded private fields", async t => {
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp: 1, email: "PRIVATE_EMAIL", secret: "PRIVATE_FIELD" })).toString("base64url")}.secret-signature`;
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${token}`);
    assert.equal(init?.method, "GET");
    return Response.json({ error: { message: "Missing or invalid credentials" } }, { status: 401 });
  });
  const result = await run(["--diagnose-auth"], { CONTENT_ADMIN_TOKEN: token });
  assert.equal(result.code, 1);
  assert.match(result.output, /1970-01-01T00:00:01.000Z \(in the past\)/);
  assert.doesNotMatch(result.output, /PRIVATE_EMAIL|PRIVATE_FIELD|secret-signature/);
  assert.ok(!result.output.includes(token));
});

test("preview sends only GETs; apply creates once and a case-insensitive rerun skips", async t => {
  const dir = fixture(t);
  const api = mock(t);
  assert.equal((await run([dir])).code, 0);
  assert.equal(api.requests.filter(request => request.method !== "GET").length, 0);
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.deepEqual(api.requests.find(request => request.method === "POST")?.body, { symbol: "4", name: "4", faName: "فور" });
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 1);
});

test("defaults and token overrides preserve category strings, null and false and normalize timezone", async t => {
  const dir = fixture(t, "4STOCK,4STOCK,فور استاک,42249\n");
  const category = "{'value':'meme','en':'Meme', 'fa':'‌میم‌کوین'}";
  writeFileSync(path.join(dir, "content.json"), JSON.stringify({
    defaults: { listingDate: "2026-11-08T00:00:00+03:30", toBeListed: true, category: JSON.stringify([category]), keywords: "crypto" },
    tokens: { "4stock": { toBeListed: false, keywords: null, altName: "Four Stock", altSymbol: null } },
  }));
  const api = mock(t);
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.deepEqual(api.entries[0], {
    symbol: "4stock", name: "4STOCK", faName: "فور استاک", documentId: "doc1",
    listingDate: "2026-11-07T20:30:00.000Z", toBeListed: false, category: [category], keywords: null,
    altName: "Four Stock", altSymbol: null,
  });
});

test("existing differences block the entire batch before POST; explicit update preserves omitted fields", async t => {
  const dir = fixture(t, "NEW,New,جدید,999\n4,4,فور,38557\n");
  const api = mock(t, [{ symbol: "4", name: "4", faName: "old", documentId: "existing", keywords: "preserve me", toBeListed: true }]);
  const blocked = await run([dir, "--apply"]);
  assert.equal(blocked.code, 1);
  assert.match(blocked.output, /preflight has conflicts; no writes performed/);
  assert.equal(api.requests.filter(request => request.method !== "GET").length, 0);
  assert.equal((await run([dir, "--update-existing"])).code, 0);
  assert.equal(api.requests.filter(request => request.method !== "GET").length, 0);
  assert.equal((await run([dir, "--update-existing", "--apply"])).code, 0);
  assert.deepEqual(api.entries.find(entry => entry.documentId === "existing"), {
    symbol: "4", name: "4", faName: "فور", documentId: "existing", keywords: "preserve me", toBeListed: true,
  });
  assert.deepEqual(Object.keys(api.requests.find(request => request.method === "PUT")!.body!).sort(), ["faName", "name", "symbol"]);
});

test("deduplicates multiple network rows but rejects competing UCIDs or labels before requests", async t => {
  const dir = fixture(t, "DEMO,Demo,نمونه,100\ndemo,Demo,نمونه,100\n");
  assert.equal(loadContentBatch(dir).length, 1);
  const api = mock(t);
  writeFileSync(path.join(dir, "tokens.csv"), "symbol,name,fa_name,ucid\nDEMO,Demo,نمونه,100\ndemo,Demo,نمونه,101\n");
  assert.equal((await run([dir, "--apply"])).code, 2);
  assert.equal(api.requests.length, 0);
});

test("malformed or incomplete list results never become missing entries", async t => {
  const dir = fixture(t);
  const api = mock(t);
  for (const response of [
    {}, { results: [] },
    { results: [], pagination: { page: 1, pageSize: 100, pageCount: 1, total: 1 } },
    { results: [], pagination: { page: 2, pageSize: 100, pageCount: 1, total: 0 } },
  ]) {
    api.responseBody = response;
    assert.equal((await run([dir, "--apply"])).code, 1);
  }
  assert.equal(api.requests.filter(request => request.method !== "GET").length, 0);
});

test("unfiltered or duplicated content identities block writes", async t => {
  const dir = fixture(t);
  const api = mock(t, [{ symbol: "OTHER", name: "Other", faName: "دیگر", documentId: "other" }]);
  api.ignoreFilter = true;
  assert.equal((await run([dir, "--apply"])).code, 1);
  api.entries.splice(0, 1, { symbol: "4", name: "4", faName: "فور", documentId: "one" }, { symbol: "4", name: "4", faName: "فور", documentId: "two" });
  assert.equal((await run([dir, "--apply"])).code, 1);
  assert.equal(api.requests.filter(request => request.method !== "GET").length, 0);
});

test("a committed write with a lost response stops without retry and retains earlier progress", async t => {
  const dir = fixture(t, "4,4,فور,38557\nNEXT,Next,بعدی,999\n");
  const api = mock(t);
  api.loseWriteResponse = true;
  const result = await run([dir, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(result.output, /UNKNOWN OUTCOME/);
  assert.equal(api.entries.length, 1);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 1);
  api.loseWriteResponse = false;
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.equal(api.entries.length, 2);
});

test("unexpected successful write data is unknown, not counted as created", async t => {
  const dir = fixture(t);
  const api = mock(t);
  api.badWriteResponse = true;
  const result = await run([dir, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(result.output, /UNKNOWN OUTCOME/);
  assert.match(result.output, /created=0/);
  assert.equal(api.entries.length, 1);
});

test("HTTP 5xx writes are unknown; validation rejections are definite and neither is retried", async t => {
  const dir = fixture(t);
  const api = mock(t);
  api.writeStatus = 503;
  const unknown = await run([dir, "--apply"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.output, /UNKNOWN OUTCOME/);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 1);
  api.writeStatus = 400;
  const rejected = await run([dir, "--apply"]);
  assert.equal(rejected.code, 1);
  assert.doesNotMatch(rejected.output, /UNKNOWN OUTCOME/);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 2);
});

test("HTTP 400 includes Strapi field validation messages while hiding secrets and raw values", async t => {
  const dir = fixture(t, "4STOCK,4STOCK,فور استاک,42249\n");
  const api = mock(t);
  api.writeStatus = 400;
  api.writeErrorBody = {
    data: null,
    error: {
      status: 400, name: "ValidationError", message: "Validation failed",
      details: { errors: [
        { path: ["symbol"], message: "symbol must be lowercase", value: "DO_NOT_PRINT_VALUE" },
        { path: ["name"], message: `server echoed ${TOKEN}`, value: "DO_NOT_PRINT_VALUE" },
        { path: ["name"], message: "Cookie: sessionid=DO_NOT_PRINT_COOKIE" },
      ], raw: "DO_NOT_PRINT_RAW" },
    },
  };
  const result = await run([dir, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(result.output, /HTTP 400 \(4stock\)/);
  assert.match(result.output, /symbol: symbol must be lowercase/);
  assert.doesNotMatch(result.output, /DO_NOT_PRINT_VALUE|DO_NOT_PRINT_RAW|DO_NOT_PRINT_COOKIE|UNKNOWN OUTCOME/);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 1);
});

test("unreadable error details still report the original definite HTTP 400", async t => {
  const dir = fixture(t);
  const api = mock(t);
  api.writeStatus = 400;
  api.writeErrorBody = { error: { message: "x".repeat(100_000) } };
  const result = await run([dir, "--apply"]);
  assert.equal(result.code, 1);
  assert.match(result.output, /HTTP 400/);
  assert.doesNotMatch(result.output, /UNKNOWN OUTCOME/);
});

test("4STOCK uses the content catalog's lowercase symbol without changing display names", async t => {
  const dir = fixture(t, "4STOCK,4STOCK,فور استاک,42249\n");
  const api = mock(t);
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.deepEqual(api.requests.find(request => request.method === "POST")?.body, {
    symbol: "4stock", name: "4STOCK", faName: "فور استاک",
  });
  assert.equal((await run([dir, "--apply"])).code, 0);
  assert.equal(api.requests.filter(request => request.method === "POST").length, 1);
});

test("per-token name overrides can shorten exported names to the form's limit", t => {
  const dir = fixture(t, `LONG,${"A".repeat(65)},نام,999\n`);
  assert.throws(() => loadContentBatch(dir), /at most 64/);
  writeFileSync(path.join(dir, "content.json"), JSON.stringify({ tokens: { LONG: { name: "Short name" } } }));
  assert.equal(loadContentBatch(dir)[0]!.name, "Short name");
});

test("expired auth, redirects, invalid arguments, exclusions and unknown overrides cannot write", async t => {
  const dir = fixture(t);
  const api = mock(t);
  api.status = 403;
  assert.equal((await run([dir, "--apply"])).code, 1);
  api.status = 200;
  api.redirect = true;
  assert.equal((await run([dir, "--apply"])).code, 1);
  api.redirect = false;
  api.requests.length = 0;
  for (const args of [[dir, "--bad"], [dir, "--exclude", "UNKNOWN"], [dir, "--exclude", "4"], [dir, "--apply", "--apply"]])
    assert.equal((await run(args)).code, 2);
  writeFileSync(path.join(dir, "content.json"), JSON.stringify({ tokens: { UNKNOWN: { toBeListed: false } } }));
  assert.equal((await run([dir, "--apply"])).code, 2);
  assert.equal(api.requests.length, 0);
});

test("invalid optional content types are rejected before network access", async t => {
  const dir = fixture(t);
  const api = mock(t);
  for (const defaults of [{ toBeListed: "false" }, { listingDate: "2026-11-08" }, { category: [{ value: "meme" }] }, { altSymbol: "X".repeat(33) }, { unexpected: true }]) {
    writeFileSync(path.join(dir, "content.json"), JSON.stringify({ defaults }));
    assert.equal((await run([dir, "--apply"])).code, 2);
  }
  assert.equal(api.requests.length, 0);
});

test("external override paths and exclusions apply only to the requested batch symbols", async t => {
  const dir = fixture(t, "4,4,فور,38557\nNEXT,Next,بعدی,999\n");
  const file = path.join(dir, "override.json");
  writeFileSync(file, JSON.stringify({ tokens: { "4": { toBeListed: null } } }));
  const api = mock(t);
  assert.equal((await run([dir, "--overrides", file, "--exclude", "next", "--apply"])).code, 0);
  assert.equal(api.entries.length, 1);
  assert.equal(api.entries[0]!.toBeListed, null);
});
