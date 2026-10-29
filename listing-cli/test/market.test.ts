import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { stringify } from "yaml";
import { decodeMessagesCookie, parseListPage, readAdminEnv, SESSION_ERROR } from "../src/admin.js";
import { run } from "./helpers.js";
import { addMarket, COOKIE, CSRF, djangoMessagesCookie, SESSION, startMock, type Mock } from "./mock-admin.js";

const dir = mkdtempSync(path.join(tmpdir(), "listing-cli-market-"));
let n = 0;
function manifest(doc: unknown, ext = "yaml"): string {
  const f = path.join(dir, `m${n++}.${ext}`);
  writeFileSync(f, ext === "json" ? JSON.stringify(doc) : stringify(doc));
  return f;
}

// Fully explicit market (no defaults block). Ether(10)/Tether(13) style ids are mock-only.
const M = (over: Record<string, unknown> = {}) => ({
  base_currency: 500,
  quote_currency: 10,
  base_token: 11, // native_currency 10 == quote 10 -> no quote_contract_address
  status: "available",
  side: "both",
  is_prelaunch: false,
  default_slippage_pct: 1.5,
  ...over,
});

let mock: Mock;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  mock = await startMock();
  env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
});
afterEach(() => mock.close());
after(() => undefined);

const market = (m: string, apply = false, e = env) => run(["market", "-m", m, ...(apply ? ["--apply"] : [])], e);
const noSecrets = (r: { stdout: string; stderr: string }) => {
  for (const s of [SESSION, CSRF, COOKIE, "oldBrowserFlash"]) {
    assert.ok(!r.stdout.includes(s) && !r.stderr.includes(s), `secret ${s.slice(0, 6)}… leaked`);
  }
};

describe("market: env validation (before anything else)", () => {
  const cases: Array<[string, NodeJS.ProcessEnv, RegExp]> = [
    ["both missing", {}, /ADMIN_BASE_URL is not set[\s\S]*ADMIN_COOKIE is not set/],
    ["http rejected", { ADMIN_BASE_URL: "http://admin.example.com", ADMIN_COOKIE: COOKIE }, /must use https/],
    ["http loopback needs the test flag", { ADMIN_BASE_URL: "http://127.0.0.1:9", ADMIN_COOKIE: COOKIE }, /must use https/],
    ["test flag does not allow non-loopback http", { ADMIN_BASE_URL: "http://admin.example.com", ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" }, /must use https/],
    ["path rejected", { ADMIN_BASE_URL: "https://admin.example.com/alpha/", ADMIN_COOKIE: COOKIE }, /no path/],
    ["query rejected", { ADMIN_BASE_URL: "https://admin.example.com/?x=1", ADMIN_COOKIE: COOKIE }, /no path/],
    ["not a url", { ADMIN_BASE_URL: "admin.example.com", ADMIN_COOKIE: COOKIE }, /not a valid URL/],
    ["credentials in url", { ADMIN_BASE_URL: "https://u:p@admin.example.com", ADMIN_COOKIE: COOKIE }, /credentials/],
    ["no csrftoken", { ADMIN_BASE_URL: "https://admin.example.com", ADMIN_COOKIE: `sessionid=${SESSION}` }, /no csrftoken/],
    ["no sessionid", { ADMIN_BASE_URL: "https://admin.example.com", ADMIN_COOKIE: `csrftoken=${CSRF}` }, /no sessionid/],
  ];
  for (const [name, e, re] of cases) {
    it(name, async () => {
      const r = await market("/nonexistent/manifest.yaml", true, e); // env is checked before the manifest is read
      assert.equal(r.code, 1);
      assert.match(r.stderr, /environment invalid; nothing sent/);
      assert.match(r.stderr, re);
      assert.doesNotMatch(r.stderr, /cannot read manifest/);
      noSecrets(r);
      assert.equal(mock.requests.length, 0);
    });
  }
  it("accepts https origin with or without trailing slash", () => {
    for (const b of ["https://admin.example.com", "https://admin.example.com/"]) {
      const r = readAdminEnv({ ADMIN_BASE_URL: b, ADMIN_COOKIE: COOKIE });
      assert.deepEqual(r.errors, []);
      assert.equal(r.admin?.base, "https://admin.example.com");
      assert.equal(r.admin?.csrf, CSRF);
      assert.ok(!r.admin?.cookie.includes("messages="), "browser messages cookie is not forwarded");
    }
  });
});

describe("market: manifest validation (each rule; nothing sent)", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ["missing status", { markets: [M({ status: undefined })] }, /markets\.0\.status: required/],
    ["bad status", { markets: [M({ status: "open" })] }, /markets\.0\.status/],
    ["bad side", { markets: [M({ side: "both_side" })] }, /markets\.0\.side/],
    ["is_prelaunch not bool", { markets: [M({ is_prelaunch: "yes" })] }, /markets\.0\.is_prelaunch/],
    ["slippage too low", { markets: [M({ default_slippage_pct: 0.05 })] }, />= 0\.1/],
    ["slippage too high", { markets: [M({ default_slippage_pct: 31 })] }, /<= 30/],
    ["slippage 5 decimals", { markets: [M({ default_slippage_pct: 1.23456 })] }, /at most 4 decimals/],
    ["slippage as string", { markets: [M({ default_slippage_pct: "1" })] }, /default_slippage_pct/],
    ["currency not int", { markets: [M({ base_currency: 1.5 })] }, /markets\.0\.base_currency/],
    ["currency id written as a string", { markets: [M({ base_currency: "500" })] }, /write a currency id as a number/],
    ["currency <= 0", { markets: [M({ quote_currency: 0 })] }, /markets\.0\.quote_currency/],
    ["base == quote", { markets: [M({ base_currency: 10 })] }, /both 10/],
    ["duplicate pair", { markets: [M(), M({ base_token: 12 })] }, /duplicate pair .*500\/10 \(also markets\[0\]\)/],
    ["base_token object needs contract", { markets: [M({ base_token: { network: "BSC" } })] }, /markets\.0\.base_token/],
    ["base_token unknown key", { markets: [M({ base_token: { contract_address: "0x1", chain: "BSC" } })] }, /markets\.0\.base_token/],
    ["unknown market key", { markets: [M({ slippage: 1 })] }, /markets\.0: Unrecognized key/i],
    ["unknown defaults key", { market_defaults: { foo: 1 }, markets: [M()] }, /market_defaults/],
    ["defaults value invalid", { market_defaults: { side: "nope" }, markets: [M({ side: undefined })] }, /market_defaults\.side/],
    ["empty markets", { markets: [] }, /at least one market/],
    ["neither tokens nor markets", { batch: "x" }, /needs tokens\[\], currencies\[\] or markets\[\]/],
  ];
  for (const [name, doc, re] of cases) {
    it(name, async () => {
      // a valid market next to the bad one: still nothing is sent
      const d = doc as { markets?: unknown[] };
      const withGood = d.markets?.length === 1 ? { ...d, markets: [...d.markets, M({ base_currency: 501 })] } : doc;
      const r = await market(manifest(withGood), true);
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /manifest validation failed; nothing written or sent/);
      assert.match(r.stderr, re);
      assert.equal(mock.requests.length, 0, "no request at all");
    });
  }
  it("market_defaults fills fields; the entry wins; explicit values are required somewhere", async () => {
    const doc = {
      market_defaults: { quote_currency: 10, status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 1 },
      markets: [{ base_currency: 500, base_token: 11 }, { base_currency: 501, base_token: 11, side: "buy_only" }],
    };
    const r = await market(manifest(doc));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /base_currency=500&quote_currency=10/);
    assert.match(r.stdout, /side=2&base_token=11&base_currency=501/);
    const r2 = await market(manifest({ markets: [{ base_currency: 500, quote_currency: 10, base_token: 11 }] }));
    assert.equal(r2.code, 1);
    for (const f of ["status", "side", "is_prelaunch", "default_slippage_pct"]) assert.match(r2.stderr, new RegExp(`markets\\.0\\.${f}: required`));
  });
  it("logo still needs tokens[]; a markets-only manifest is fine for market", async () => {
    const m = manifest({ markets: [M()] });
    const r = await run(["logo", "-m", m, "--cdn-repo", dir]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /logo step needs tokens\[\]/);
  });
});

describe("market: dry-run", () => {
  it("prints the exact POST with secrets redacted and sends no POST", async () => {
    const m = manifest({ markets: [M({ is_prelaunch: true }), M({ base_currency: 501, quote_currency: 13, base_token: { contract_address: "0xabcdef0000000000000000000000000000000001" }, quote_contract_address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", status: "unavailable", side: "closed" })] });
    const r = await market(m);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    noSecrets(r);
    assert.equal(mock.posts().length, 0, "mock saw zero POSTs");
    assert.match(r.stdout, /mode: dry-run/);
    assert.match(r.stdout, new RegExp(`POST ${mock.base}/alpha/alpha-market/create/`));
    assert.match(r.stdout, /Cookie: csrftoken=\[REDACTED\]; sessionid=\[REDACTED\]\n/);
    assert.match(r.stdout, /X-CSRFToken: \[REDACTED\]/);
    assert.match(r.stdout, new RegExp(`Referer: ${mock.base}/alpha/alpha-market/\\n`));
    assert.match(r.stdout, new RegExp(`Origin: ${mock.base}\\n`));
    assert.match(r.stdout, /body: csrfmiddlewaretoken=\[REDACTED\]&status=1&is_prelaunch=on&side=1&base_token=11&base_currency=500&quote_currency=10&quote_contract_address=&default_slippage_pct=1.5/);
    assert.match(r.stdout, /body: csrfmiddlewaretoken=\[REDACTED\]&status=2&side=4&base_token=11&base_currency=501&quote_currency=13&quote_contract_address=0xdAC17F958D2ee523a2206206994597C13D831ec7&default_slippage_pct=1.5/);
    assert.match(r.stdout, /DemoCoin\/Ether \(500\/10\)\s+market\s+would-create/);
    assert.match(r.stdout, /summary: created=0 would-create=2 skipped=0 failed=0/);
    // list checks used both filters (so all statuses are included)
    const lists = mock.requests.filter((q) => q.path.startsWith("/alpha/alpha-market/?"));
    assert.deepEqual(lists.map((q) => q.path), ["/alpha/alpha-market/?base_currency=500&quote_currency=10", "/alpha/alpha-market/?base_currency=501&quote_currency=13"]);
  });
});

describe("market: apply", () => {
  it("first apply creates, re-run skips everything", async () => {
    const m = manifest({ markets: [M(), M({ base_currency: 502, quote_currency: 30, base_token: { contract_address: "So1anaMintAddr111111111111111111111111111", network: "solana" } })] });
    const r = await market(m, true);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    noSecrets(r);
    assert.match(r.stdout, /DemoCoin\/Ether \(500\/10\)\s+market\s+created\s+id=1 \[success\] بازار با موفقیت ایجاد شد\./);
    assert.match(r.stdout, /SolToken\/Solana \(502\/30\)\s+market\s+created\s+id=2/);
    assert.equal(mock.markets.length, 2);
    assert.deepEqual(
      { ...mock.markets[0] },
      { id: 1, status: 1, side: 1, base_token: 11, base_currency: 500, quote_currency: 10, quote_contract_address: "", is_prelaunch: false, default_slippage_pct: "1.5" },
    );
    const posts = mock.posts();
    assert.equal(posts.length, 2);
    for (const p of posts) {
      assert.equal(p.headers["x-csrftoken"], CSRF);
      assert.equal(p.headers.origin, mock.base);
      assert.equal(p.headers.referer, `${mock.base}/alpha/alpha-market/`);
      assert.ok(!String(p.headers.cookie).includes("messages="), "browser flash cookie not forwarded");
    }
    const again = await market(m, true);
    assert.equal(again.code, 0);
    assert.match(again.stdout, /summary: created=0 would-create=0 skipped=2 failed=0/);
    assert.match(again.stdout, /skipped\s+exists: id=1 status=available side=both_side base_token=11 network=Ethereum/);
    assert.equal(mock.posts().length, 2, "re-run sent no POST");
  });

  it("pre-existing markets are skipped, including delisted and unavailable (default-status trap)", async () => {
    addMarket(mock, { status: 3, side: 4, base_token: 11, base_currency: 503, quote_currency: 10, quote_contract_address: "", is_prelaunch: false, default_slippage_pct: "1" });
    addMarket(mock, { status: 2, side: 1, base_token: 11, base_currency: 504, quote_currency: 10, quote_contract_address: "", is_prelaunch: true, default_slippage_pct: "1" });
    // the unfiltered list hides both (filters.py default status=available)
    const plain = await (await fetch(`${mock.base}/alpha/alpha-market/`, { headers: { cookie: COOKIE } })).text();
    assert.equal(parseListPage(plain)!.markets.length, 0);
    const r = await market(manifest({ markets: [M({ base_currency: 503 }), M({ base_currency: 504 })] }), true);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Old\/Ether \(503\/10\)\s+market\s+skipped\s+exists: id=1 status=delisted side=closed/);
    assert.match(r.stdout, /Paused\/Ether \(504\/10\)\s+market\s+skipped\s+exists: id=2 status=unavailable/);
    assert.equal(mock.posts().length, 0);
  });

  it("duplicate-create error from the flash cookie is surfaced and later markets are not sent", async () => {
    mock.beforeCreate = () => {
      mock.beforeCreate = undefined;
      addMarket(mock, { status: 1, side: 1, base_token: 12, base_currency: 500, quote_currency: 10, quote_contract_address: "", is_prelaunch: false, default_slippage_pct: "1" });
    };
    const r = await market(manifest({ markets: [M(), M({ base_currency: 501 })] }), true);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /failed\s+\[error\] Error creating market: duplicate key value violates unique constraint "unique_alpha_market"/);
    assert.match(r.stdout, /market id=1 is listed now; check it by hand/);
    assert.match(r.stdout, /DupCoin\/Ether \(501\/10\)\s+market\s+would-create[\s\S]*not sent: stopped after an earlier failure/);
    assert.equal(mock.posts().length, 1);
  });

  it("a 403 (CSRF/Origin rejected) fails clearly", async () => {
    // same server reached as "localhost": Origin no longer matches the mock's origin
    const e = { ...env, ADMIN_BASE_URL: mock.base.replace("127.0.0.1", "localhost") };
    const r = await market(manifest({ markets: [M()] }), true, e);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /failed\s+create POST returned 403, expected 302: 403 Forbidden/);
    assert.equal(mock.markets.length, 0);
  });
});

describe("market: remote checks fail the whole batch before any POST", () => {
  it("expired session (redirect to login) fails clearly, dry-run and apply", async () => {
    mock.sessions.clear();
    for (const apply of [false, true]) {
      const r = await market(manifest({ markets: [M()] }), apply);
      assert.equal(r.code, 1);
      assert.match(r.stderr, new RegExp(`market step aborted; nothing sent: ${SESSION_ERROR} \\(list returned 302 -> /accounts/login/`));
      noSecrets(r);
    }
    assert.equal(mock.posts().length, 0);
  });

  const failing: Array<[string, Record<string, unknown>, RegExp]> = [
    ["ambiguous autocomplete", { base_token: { contract_address: "0x2222222222222222222222222222222222222222" } }, /2 alpha tokens match .*"12 - DUP \(Ethereum\)".*"13 - DUP \(BSC\)"/],
    ["no autocomplete match", { base_token: { contract_address: "0x9999999999999999999999999999999999999999" } }, /no alpha token matches contract 0x9999/],
    ["network filter excludes", { base_token: { contract_address: "0xabcdef0000000000000000000000000000000001", network: "BSC" } }, /no alpha token matches .* network BSC/],
    ["native_currency filter excludes", { base_token: { contract_address: "0xabcdef0000000000000000000000000000000001", native_currency: 20 } }, /no alpha token matches .* native_currency 20/],
    ["non-EVM address is case-sensitive", { quote_currency: 30, base_token: { contract_address: "so1anamintaddr111111111111111111111111111" } }, /no alpha token matches/],
    ["token id not found", { base_token: 999 }, /base_token 999: alpha token not found/],
    ["quote_contract_address required", { quote_currency: 13 }, /quote_contract_address is required: token native_currency 10 != quote_currency 13/],
    ["quote_contract_address forced empty", { quote_contract_address: "0xdead" }, /quote_contract_address must be omitted/],
    ["currency not offered by admin", { base_currency: 777 }, /currency id\(s\) 777 not in the admin currency list/],
  ];
  for (const [name, over, re] of failing) {
    it(name, async () => {
      const r = await market(manifest({ markets: [M({ base_currency: 501 }), M(over)] }), true);
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.match(r.stdout, re);
      assert.match(r.stdout, /would-create[\s\S]*\[not sent: batch has failures\]/);
      assert.equal(mock.posts().length, 0);
      assert.equal(mock.markets.length, 0);
    });
  }

  it("disambiguation by network or native_currency works; EVM contract is case-insensitive", async () => {
    const r = await market(manifest({ markets: [
      M({ base_currency: 501, base_token: { contract_address: "0x2222222222222222222222222222222222222222", network: "bsc" }, quote_currency: 20 }),
      M({ base_currency: 502, base_token: { contract_address: "0x2222222222222222222222222222222222222222", native_currency: 10 } }),
      M({ base_token: { contract_address: "0xABCDEF0000000000000000000000000000000001" } }),
    ] }));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /base_token=13&base_currency=501&quote_currency=20/);
    assert.match(r.stdout, /base_token=12&base_currency=502/);
    assert.match(r.stdout, /base_token=11&base_currency=500/);
  });
});

describe("market: units", () => {
  it("decodes Django CookieStorage messages (compressed, plain, quoted, deleted)", () => {
    const msgs: Array<[number, string]> = [[25, "بازار با موفقیت ایجاد شد."], [40, "Error creating market: x"]];
    for (const force of [true, false]) {
      const v = djangoMessagesCookie(msgs, force);
      assert.equal(v.startsWith("."), force);
      assert.deepEqual(decodeMessagesCookie([`sessionid=x; Path=/`, `messages=${v}; Path=/; SameSite=Lax`]), msgs.map(([level, message]) => ({ level, message })));
      assert.deepEqual(decodeMessagesCookie([`messages="${v}"; Path=/`])?.length, 2);
    }
    assert.deepEqual(decodeMessagesCookie(['messages=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/']), []);
    assert.equal(decodeMessagesCookie(["csrftoken=abc"]), null);
  });

  it("list parser falls back to the detail modal names when no option is selected", () => {
    const html = `<select name="base_currency"><option value="">---</option><option value="7">Seven</option><option value="8">Eight</option></select>
      <table><tr><td class="copy-onclick highlighted">42</td><td>
      <div id="marketDetailModal42"><table><tr><th>Base Currency</th><td>Seven</td></tr><tr><th>Quote Currency</th><td>Eight</td></tr><tr><th>Status</th><td>delisted</td></tr></table></div>
      <div id="marketEditModal42"><select name="base_currency"><option value="7">Seven</option></select></div></td></tr></table>`;
    const p = parseListPage(html)!;
    assert.deepEqual(p.markets[0], { id: 42, base_currency: 7, quote_currency: 8, base_token: undefined, status: "delisted", side: undefined, network: undefined });
    assert.equal(parseListPage("<form><input name=username></form>"), null);
  });

  it("mock enforces CSRF: wrong token and wrong Origin are 403", async () => {
    const post = (headers: Record<string, string>, body: string) =>
      fetch(`${mock.base}/alpha/alpha-market/create/`, { method: "POST", redirect: "manual", headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded", ...headers }, body });
    assert.equal((await post({ origin: mock.base }, "csrfmiddlewaretoken=wrong")).status, 403);
    assert.equal((await post({ origin: "https://evil.example" }, `csrfmiddlewaretoken=${CSRF}`)).status, 403);
    const ok = await post({ origin: mock.base, referer: `${mock.base}/alpha/alpha-market/` }, `csrfmiddlewaretoken=${CSRF}&base_token=999`);
    assert.equal(ok.status, 302);
    assert.deepEqual(decodeMessagesCookie(ok.headers.getSetCookie()), [{ level: 40, message: "شناسه Base token نامعتبر است." }]);
  });
});

describe("market: currency symbol resolves on the network_currency list", () => {
  it("dry-run shows the resolved id and the POST uses that id; a re-run skips", async () => {
    const doc = { markets: [M({ base_currency: "democoin" })] };
    const r = await market(manifest(doc));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /resolved currency "democoin" -> 500 \(network_currency pk=\d+, symbol "DemoCoin"\)/);
    assert.match(r.stdout, /base_currency "democoin" -> 500/);
    assert.match(r.stdout, /base_currency=500&quote_currency=10/);
    assert.match(r.stdout, /DemoCoin\/Ether \(500\/10\)\s+market\s+would-create/);
    assert.equal(mock.posts().length, 0);
    const searches = mock.requests.filter((q) => q.path.startsWith("/network-currency/currencies/"));
    assert.ok(searches.length >= 1);
    assert.match(searches[0]!.path, /search=democoin/);
    const applied = await market(manifest(doc), true);
    assert.equal(applied.code, 0, applied.stdout + applied.stderr);
    assert.equal(mock.markets[0]?.base_currency, 500);
    assert.match(applied.stdout, /market\s+created/);
    const again = await market(manifest(doc), true);
    assert.match(again.stdout, /skipped\s+exists: id=/);
    assert.equal(mock.posts().length, 1, "re-run sent no POST");
  });

  it("quote symbol and market_defaults symbol resolve; substring hits do not count", async () => {
    const r = await market(manifest({
      market_defaults: { quote_currency: "Tether", status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 1 },
      markets: [{ base_currency: "DemoCoin", base_token: 11, quote_contract_address: "0xdAC17F958D2ee523a2206206994597C13D831ec7" }],
    }));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /quote_currency "Tether" -> 13/);
    assert.match(r.stdout, /base_currency=500&quote_currency=13/);
    const searches = mock.requests.filter((q) => q.path.includes("search=DemoCoin"));
    assert.equal(searches.length, 1, "DemoCoinExtra must not become a second match");
  });

  it("fails the batch before any POST when the currency is missing, not launched, or ambiguous", async () => {
    const cases: Array<[string, string, RegExp]> = [
      ["missing", "NoSuchCoin", /currency NoSuchCoin was not found in the network_currency list/],
      ["not launched", "DraftCoin", /currency DraftCoin not launched yet: launch it in the panel first/],
      ["ambiguous", "Twin", /2 currencies have symbol "Twin"/],
    ];
    for (const [name, symbol, re] of cases) {
      mock.requests.length = 0;
      const r = await market(manifest({ markets: [M({ base_currency: 501 }), M({ base_currency: symbol })] }), true);
      assert.equal(r.code, 1, `${name}: ${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, re);
      assert.match(r.stdout, /not sent: batch has failures/);
      assert.equal(mock.posts().length, 0, name);
      assert.equal(mock.markets.length, 0, name);
    }
  });

  it("two writings of the same launched currency are a duplicate pair after resolution", async () => {
    const r = await market(manifest({ markets: [M({ base_currency: 500 }), M({ base_currency: "DemoCoin", base_token: 12 })] }), true);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /duplicate pair after resolving currency symbols: 500\/10 \(also markets\[0\]\)/);
    assert.equal(mock.posts().length, 0);
  });
});

describe("market: examples", () => {
  it("examples/markets.example.yaml validates and only uses placeholder ids", async () => {
    const { loadManifest } = await import("../src/manifest.js");
    const lm = loadManifest(new URL("../examples/markets.example.yaml", import.meta.url).pathname);
    assert.equal(lm.manifest.markets.length, 3);
    for (const m of lm.manifest.markets) {
      for (const v of [m.base_currency, m.quote_currency]) {
        assert.equal(typeof v, "number");
        assert.ok(typeof v === "number" && v >= 999000, `placeholder id ${v}`);
      }
      if (typeof m.base_token === "number") assert.ok(m.base_token >= 999000);
    }
  });
});
