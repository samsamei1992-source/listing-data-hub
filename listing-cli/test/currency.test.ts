// Currency step against the local network_currency mock (127.0.0.1 only; never a real host).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parse, stringify } from "yaml";
import { parseManifest } from "../src/manifest.js";
import { parseCurrencyDetail, parseCurrencyList, parseForm, parseFormErrors, parseNetworkList, NC } from "../src/nc-html.js";
import { resolveNetwork } from "../src/steps/currency.js";
import { run } from "./helpers.js";
import { NC_COOKIE, NC_SESSION, NC_STALE_ROT, startNcMock, type NcMock } from "./mock-network-currency.js";

const dir = mkdtempSync(path.join(tmpdir(), "listing-cli-currency-"));
let n = 0;
const manifest = (doc: unknown) => {
  const f = path.join(dir, `c${n++}.yaml`);
  writeFileSync(f, stringify(doc));
  return f;
};

const LD = { withdraw_fee: "0.1", withdraw_max: "1000", withdraw_min: "1", decimals: 18, deposit_enabled: true, withdraw_enabled: false, high_volume_withdraw_enabled: false, withdraw_gateway_enabled: false };
const CUR = (over: Record<string, unknown> = {}) => ({ symbol: "ZZEXA", name: "Example A", display_precision: -2, ucid: 9999001, scale: 0, ...over });
const LINK = (over: Record<string, unknown> = {}) => ({ network: "BSC", contract_address: "0x1111111111111111111111111111111111111111", ...over });
const doc = (currencies: unknown[], extra: Record<string, unknown> = {}) => ({ network_link_defaults: LD, currencies, ...extra });
const STD = () =>
  doc([
    CUR({ default_network: "BSC", network_links: [LINK(), LINK({ network: 13, contract_address: "", alias: "trc", withdraw_enabled: true })] }),
    CUR({ symbol: "ZZEXB", name: "Example B", ucid: 9999002, network_links: [LINK({ network: "ETH", contract_address: "0xabc" })] }),
  ]);

let mock: NcMock;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  mock = await startNcMock();
  env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: NC_COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
});
afterEach(() => mock.close());

const cur = (m: string, apply = false, e = env) => run(["currency", "-m", m, ...(apply ? ["--apply"] : [])], e);
const row = (out: string, label: string) => out.split("\n").find((l) => l.startsWith(label + " ")) ?? "";
const noSecrets = (r: { stdout: string; stderr: string }) => {
  const all = r.stdout + r.stderr;
  for (const s of [NC_SESSION, NC_STALE_ROT, NC_COOKIE, "browserFlashOld", ...mock.issued]) assert.ok(!all.includes(s), `secret ${s.slice(0, 6)}… leaked`);
};
const forbiddenRoutes = () => assert.ok(!mock.requests.some((q) => /\/(launch|create-semi-auto|fetch-data|delete)\//.test(q.path)), "called a forbidden route");
const form = (i: number) => new URLSearchParams(mock.posts()[i]!.body);

describe("currency: env and manifest validation (no requests)", () => {
  it("env missing / http / path: nothing sent", async () => {
    for (const e of [{}, { ADMIN_BASE_URL: "http://admin.example.com", ADMIN_COOKIE: NC_COOKIE }, { ADMIN_BASE_URL: "https://admin.example.com/x/", ADMIN_COOKIE: NC_COOKIE }]) {
      const r = await cur(manifest(STD()), true, e);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /environment invalid; nothing sent/);
    }
    assert.equal(mock.requests.length, 0);
  });
  it("accepts any cookie names (no csrftoken/sessionid required)", async () => {
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 0, r.stderr);
  });

  const bad: Array<[string, unknown, RegExp]> = [
    ["missing link field without defaults", { currencies: [CUR({ network_links: [LINK()] })] }, /network_links\.0\.withdraw_fee: required \(set it here or in network_link_defaults\)/],
    ["decimals out of range", doc([CUR({ network_links: [LINK({ decimals: 40 })] })]), /decimals: must be 0\.\.36/],
    ["min > max", doc([CUR({ network_links: [LINK({ withdraw_min: "5000" })] })]), /withdraw_min 5000 is greater than withdraw_max 1000/],
    ["bad decimal", doc([CUR({ network_links: [LINK({ withdraw_fee: "1e5" })] })]), /withdraw_fee/],
    ["duplicate symbol case-insensitive", doc([CUR(), CUR({ symbol: "zzexa", ucid: 1 })]), /duplicate symbol "zzexa" \(case-insensitive/],
    ["duplicate link", doc([CUR({ network_links: [LINK(), LINK()] })]), /duplicate link/],
    ["network pk as string", doc([CUR({ network_links: [LINK({ network: "12" })] })]), /write a Network pk as a number/],
    ["currency_id is not accepted", doc([CUR({ currency_id: 515 })]), /currency_id/],
    ["status is not accepted", doc([CUR({ status: "active" })]), /status/],
    ["hide_deposit_withdraw / std_name not accepted", doc([CUR({ hide_deposit_withdraw: true, std_name: "x" })]), /hide_deposit_withdraw|std_name/],
    ["missing currency field", doc([{ symbol: "ZZEXA", name: "A", ucid: 1, scale: 0 }]), /display_precision: required/],
    ["checkbox must be explicit", { network_link_defaults: { ...LD, deposit_enabled: undefined }, currencies: [CUR({ network_links: [LINK()] })] }, /deposit_enabled: required/],
  ];
  for (const [name, d, re] of bad) {
    it(`rejects: ${name}`, async () => {
      const r = await cur(manifest(d), true);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /manifest validation failed; nothing written or sent/);
      assert.match(r.stderr, re);
      assert.equal(mock.requests.length, 0);
    });
  }
  it("reports every error at once", () => {
    const { errors } = parseManifest(doc([CUR({ ucid: "x" }), CUR({ symbol: "ZZEXB", network_links: [LINK({ decimals: -1 }), LINK({ withdraw_min: "5000", alias: "b" })] })]));
    assert.ok(errors.length >= 3, errors.join("\n"));
  });
});

describe("currency: dry-run", () => {
  it("reads only, prints redacted bodies, never forbidden fields", async () => {
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(mock.posts().length, 0);
    assert.ok(mock.requests.every((q) => q.method === "GET"));
    assert.match(r.stdout, /mode: dry-run/);
    assert.match(row(r.stdout, "ZZEXA"), /would-create .*default_network=BSC \(pk=12, "BNB Smart Chain"\)/);
    assert.match(r.stdout, /currency=<new-pk>&network=12&/);
    assert.match(r.stdout, /Referer: http:\/\/127\.0\.0\.1:\d+\/network-currency\/currencies\/<new-pk>\//);
    assert.match(r.stdout, /csrfmiddlewaretoken=\[REDACTED\]/);
    assert.doesNotMatch(r.stdout, /currency_id=\d|[&?]status=|hide_deposit_withdraw|std_name/);
    // checkbox: true -> on, false -> absent
    assert.match(r.stdout, /alias=trc&deposit_enabled=on&withdraw_enabled=on\n/);
    assert.doesNotMatch(r.stdout, /high_volume_withdraw_enabled=|withdraw_gateway_enabled=/);
    assert.match(r.stdout, /summary: created=0 would-create=5 skipped=0 failed=0/);
    noSecrets(r);
    forbiddenRoutes();
  });
});

describe("currency: apply and re-run", () => {
  it("creates drafts, verifies by re-reading, re-run sends nothing", async () => {
    const m = manifest(STD());
    const a = await cur(m, true);
    assert.equal(a.code, 0, a.stdout + a.stderr);
    assert.deepEqual(mock.posts().map((p) => p.path), [NC.create, NC.linkCreate(1), NC.linkCreate(1), NC.create, NC.linkCreate(2)]);
    assert.match(row(a.stdout, "ZZEXA"), /created +pk=1 \(draft; currency_id none until launch\)/);
    assert.match(row(a.stdout, "ZZEXA net=BSC"), /created +link pk=1 on currency pk=1/);
    assert.equal(mock.currencies.length, 2);
    assert.ok(mock.currencies.every((c) => c.status === "Draft" && c.currency_id === null));
    assert.deepEqual(
      mock.links.map((l) => [l.currency, l.network, l.contract_address, l.alias, l.fields.deposit_enabled, l.fields.withdraw_enabled]),
      [
        [1, 12, "0x1111111111111111111111111111111111111111", null, "true", "false"],
        [1, 13, null, "trc", "true", "true"],
        [2, 11, "0xabc", null, "true", "false"],
      ],
    );
    const b0 = form(0);
    for (const k of ["currency_id", "status", "hide_deposit_withdraw", "std_name"]) assert.ok(!b0.has(k), k);
    assert.equal(b0.get("default_network"), "12");
    const p1 = mock.posts()[1]!;
    assert.equal(p1.headers.origin, mock.base);
    assert.equal(p1.headers.referer, `${mock.base}/network-currency/currencies/1/`);
    assert.equal(p1.headers["content-type"], "application/x-www-form-urlencoded");
    assert.equal(form(1).get("currency"), "1");
    noSecrets(a);

    const before = mock.posts().length;
    const b = await cur(m, true);
    assert.equal(b.code, 0, b.stdout + b.stderr);
    assert.equal(mock.posts().length, before);
    assert.match(b.stdout, /summary: created=0 would-create=0 skipped=5 failed=0/);
    assert.match(row(b.stdout, "ZZEXA"), /skipped +exists: pk=1 ucid=9999001 currency_id=none \(not launched\)/);
    assert.match(row(b.stdout, "ZZEXA net=13 alias=trc"), /skipped +exists: link pk=2 on currency pk=1/);
    noSecrets(b);
    forbiddenRoutes();
  });

  it("existing launched currency (like cashcat: currency_id 515, Inactive) is skipped, its links still added", async () => {
    mock.addCurrency({ symbol: "cashcat", name: "Cash Cat", ucid: 777, currency_id: 515, status: "Inactive" });
    const r = await cur(manifest(doc([CUR({ symbol: "CashCat", name: "Cash Cat", ucid: 777, network_links: [LINK({ network: "ETH" })] })])), true);
    assert.equal(r.code, 0, r.stdout);
    assert.match(row(r.stdout, "CashCat"), /skipped +exists: pk=1 ucid=777 currency_id=515 \(admin spells the symbol "cashcat"\)/);
    assert.match(row(r.stdout, "CashCat net=ETH"), /created/);
    assert.equal(mock.posts().length, 1);
  });

  it("existing link with the same key is skipped; a different contract on the same network is created", async () => {
    const c = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addLink({ currency: c.pk, network: 12, contract_address: "0x1111111111111111111111111111111111111111" });
    const r = await cur(manifest(doc([CUR({ network_links: [LINK(), LINK({ contract_address: "0x2222" }), LINK({ alias: "b" })] })])), true);
    assert.equal(r.code, 0, r.stdout);
    assert.match(row(r.stdout, "ZZEXA net=BSC"), /skipped +exists: link pk=1/);
    assert.equal(mock.posts().length, 2);
    assert.equal(mock.links.length, 3);
  });

  it("contract_address compare is case-sensitive (forms.py:113)", async () => {
    const c = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addLink({ currency: c.pk, network: 12, contract_address: "0xABC" });
    const r = await cur(manifest(doc([CUR({ network_links: [LINK({ contract_address: "0xabc" })] })])));
    assert.match(row(r.stdout, "ZZEXA net=BSC"), /would-create/);
  });
});

describe("currency: network resolution (read-only, exact unique)", () => {
  const nets = [
    { pk: 11, symbol: "ETH", name: "Ethereum", status: "Active" },
    { pk: 12, symbol: "BSC", name: "BNB Smart Chain", status: "Active" },
    { pk: 14, symbol: "BSC", name: "Old BSC", status: "Inactive" },
  ];
  it("unit", () => {
    assert.deepEqual(resolveNetwork(11, nets), { net: nets[0] });
    assert.deepEqual(resolveNetwork("ETH", nets), { net: nets[0] });
    assert.match((resolveNetwork("BSC", nets) as { error: string }).error, /matches 2 networks.*use the pk/);
    assert.deepEqual(resolveNetwork(14, nets), { net: nets[2] });
    assert.match((resolveNetwork("eth", nets) as { error: string }).error, /no network has symbol "eth" \(case differs: ETH \(pk=11/);
    assert.match((resolveNetwork(99, nets) as { error: string }).error, /pk 99 is not on the admin network list/);
  });
  it("ambiguous / unknown / case-differs / unknown pk all fail before any POST", async () => {
    mock.networks.push({ pk: 14, symbol: "BSC", name: "Old BSC", status: "Inactive" });
    const r = await cur(manifest(doc([CUR({ default_network: "bsc", network_links: [LINK(), LINK({ network: "SOL" }), LINK({ network: 999 }), LINK({ network: 14 })] })])), true);
    assert.equal(r.code, 1);
    assert.equal(mock.posts().length, 0);
    assert.match(row(r.stdout, "ZZEXA"), /failed +default_network: no network has symbol "bsc" \(case differs/);
    assert.match(r.stdout, /network symbol "BSC" matches 2 networks/);
    assert.match(r.stdout, /no network has symbol "SOL"/);
    assert.match(r.stdout, /network pk 999 is not on the admin network list/);
    assert.match(r.stdout, /ZZEXA net=14 +network-link +would-create [^\n]*\n.*\(after the currency is created\)\n +\[not sent: batch has failures\]/);
  });
  it("two entries resolving to the same network key fail", async () => {
    const r = await cur(manifest(doc([CUR({ network_links: [LINK(), LINK({ network: 12 })] })])));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /same network\/contract_address\/alias as "ZZEXA net=BSC"/);
  });
  it("network list not viewable -> abort naming the permission", async () => {
    mock.hooks.deny = ["/network-currency/networks/"];
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /returned 403.*network_currency\.view_network/);
    assert.equal(mock.posts().length, 0);
  });
});

describe("currency: conflicts and guards (nothing sent)", () => {
  it("ucid mismatch is a conflict", async () => {
    mock.addCurrency({ symbol: "zzexa", ucid: 42 });
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /failed +conflict: currency pk=1 "zzexa" already exists with ucid 42, manifest has ucid 9999001/);
    assert.equal(mock.posts().length, 0);
  });
  it("more than one symbol match fails", async () => {
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addCurrency({ symbol: "zzexa", ucid: 9999001 });
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /2 currencies have symbol "ZZEXA"/);
    assert.equal(mock.posts().length, 0);
  });
  it("search substring hits (ZZEXAB) do not count as the currency", async () => {
    mock.addCurrency({ symbol: "ZZEXAB", ucid: 1 });
    const r = await cur(manifest(STD()));
    assert.match(row(r.stdout, "ZZEXA"), /would-create/);
  });
  it("hidden currency pk mismatch refuses to post", async () => {
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.hooks.hiddenCurrency = "99";
    const r = await cur(manifest(doc([CUR({ network_links: [LINK()] })])), true);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /hidden currency is "99" but the currency pk is 1; refusing to post/);
    assert.equal(mock.posts().length, 0);
  });
  it("links that cannot be read (no change perm) on the same network block creation", async () => {
    const c = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addLink({ currency: c.pk, network: 12, contract_address: "0xother" });
    mock.hooks.noChangePerm = true;
    const r = await cur(manifest(doc([CUR({ network_links: [LINK(), LINK({ network: "ETH" })] })])), true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA net=BSC"), /without an edit button.*change_networkcurrency\); not creating/);
    assert.equal(mock.posts().length, 0);
  });
  it("no add_networkcurrency (no modal form) fails before any POST", async () => {
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.hooks.noAddLinkPerm = true;
    const r = await cur(manifest(doc([CUR({ network_links: [LINK()] })])), true);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /page not recognised .*currencies\/1\/.*network link form/);
    assert.equal(mock.posts().length, 0);
  });
  it("login redirect on read = session failure", async () => {
    mock.sessions.clear();
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /session|cookie/i);
    assert.equal(mock.posts().length, 0);
    noSecrets(r);
  });
});

describe("currency: pagination (read-only ?page=N)", () => {
  const gets = (prefix: string) => mock.requests.filter((q) => q.method === "GET" && q.path.startsWith(prefix)).map((q) => q.path);
  const addNets = (count: number, from = 100) => {
    for (let i = 0; i < count; i++) mock.networks.push({ pk: from + i, symbol: `ZZN${i}`, name: `Net ${i}`, status: "Active" });
  };

  it("single page: one GET per list, no page param", async () => {
    mock.hooks.perPage = 100;
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(gets(NC.networks), [NC.networks]);
    assert.ok(!mock.requests.some((q) => q.path.includes("page=")));
    assert.doesNotMatch(r.stdout, /\[read-only\]/);
  });
  it("network list: symbols on page 2+ resolve; every page GET is printed in dry-run", async () => {
    addNets(6); // listed by -pk: ZZN5..ZZN0 (pages 1-3), then TRX, BSC (page 4), ETH (page 5)
    mock.hooks.perPage = 2;
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(gets(NC.networks), [NC.networks, ...[2, 3, 4, 5].map((n) => `${NC.networks}?page=${n}`)]);
    assert.match(r.stdout, /GET http:\/\/127\.0\.0\.1:\d+\/network-currency\/networks\/\?page=5 -> 200/);
    assert.match(r.stdout, /\[read-only\] network list: 5 pages, 9 rows/);
    assert.match(row(r.stdout, "ZZEXA"), /would-create .*default_network=BSC \(pk=12, "BNB Smart Chain"\)/);
    assert.match(r.stdout, /currency=<new-pk>&network=11&/); // ETH, last page
    assert.equal(mock.posts().length, 0);
    noSecrets(r);
  });
  it("network list: ambiguity is checked across pages", async () => {
    addNets(4);
    mock.networks.push({ pk: 1, symbol: "BSC", name: "BSC old", status: "Inactive" }); // last page; pk 12 is on page 2
    mock.hooks.perPage = 3;
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /network symbol "BSC" matches 2 networks/);
  });
  it("currency search: paged with search kept; match on a later page is found", async () => {
    const a = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 }); // lowest pk = last page
    for (const s of ["ZZEXA1", "ZZEXA2", "XZZEXA", "ZZEXA3"]) mock.addCurrency({ symbol: s, ucid: 1 });
    mock.hooks.perPage = 2;
    const r = await cur(manifest(doc([CUR()])));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(gets(`${NC.list}?`), [`${NC.list}?search=ZZEXA`, `${NC.list}?search=ZZEXA&page=2`, `${NC.list}?search=ZZEXA&page=3`]);
    assert.match(r.stdout, /\[read-only\] currency search "ZZEXA": 3 pages, 5 rows/);
    assert.match(row(r.stdout, "ZZEXA"), new RegExp(`skipped +exists: pk=${a.pk}`));
  });
  it("currency search: duplicate symbol on different pages fails", async () => {
    mock.addCurrency({ symbol: "zzexa", ucid: 9999001 });
    mock.addCurrency({ symbol: "ZZEXA1", ucid: 1 });
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.hooks.perPage = 2;
    const r = await cur(manifest(doc([CUR()])));
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /2 currencies have symbol "ZZEXA"/);
  });
  it("currency page: link table pages are read; an existing link on page 2 is skipped", async () => {
    const c = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addLink({ currency: c.pk, network: 11 });
    mock.addLink({ currency: c.pk, network: 13 });
    const l = mock.addLink({ currency: c.pk, network: 12, contract_address: LINK().contract_address });
    mock.hooks.perPage = 2;
    const r = await cur(manifest(doc([CUR({ network_links: [LINK()] })])));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(gets(NC.detail(c.pk)).includes(`${NC.detail(c.pk)}?page=2`));
    assert.match(row(r.stdout, "ZZEXA net=BSC"), new RegExp(`skipped +exists: link pk=${l.id} on currency pk=${c.pk}`));
  });
  it("apply with one row per page creates and verifies across pages", async () => {
    mock.hooks.perPage = 1;
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /summary: created=5 would-create=0 skipped=0 failed=0/);
    const again = await cur(manifest(STD()), true);
    assert.match(again.stdout, /summary: created=0 would-create=0 skipped=5 failed=0/);
    assert.equal(mock.posts().length, 5);
  });
  it("more than 50 pages fails before any POST", async () => {
    addNets(60);
    mock.hooks.perPage = 1;
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /currency step aborted; nothing sent: network list has more than 50 pages .*page=50 links to page 51/);
    assert.equal(gets(NC.networks).length, 50);
    assert.equal(mock.posts().length, 0);
  });
  it("a pager that keeps linking past the last page (server repeats the last page) fails as a loop", async () => {
    mock.hooks.perPage = 10;
    mock.hooks.pagerLoop = true;
    const r = await cur(manifest(STD()));
    assert.equal(r.code, 1);
    assert.match(r.stderr, /page not recognised .*networks\/\?page=2\): network list page 2 has the same rows as page 1 \(page loop\)/);
    assert.equal(mock.posts().length, 0);
  });
  it("parser: pager links are strict", () => {
    const t = (pager: string) =>
      `<table><thead><tr><th>نماد</th><th>نام</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody><tr><td>A</td><td>a</td><td>x</td><td><a href="/network-currency/networks/1/">مشاهده</a></td></tr></tbody></table>${pager}`;
    assert.equal(parseNetworkList(t(`<a href="?page=2">2</a><a href="?page=3">3</a>`)).next, 2);
    assert.equal(parseNetworkList(t(`<a href="?page=1">1</a><a href="?page=2">2</a>`), 2).next, null);
    assert.throws(() => parseNetworkList(t(`<a href="?page=3">3</a>`)), /page 1 links to page 3 but not to page 2/);
    assert.throws(() => parseNetworkList(t(`<a href="?page=last">last</a>`)), /page="last"/);
  });
});

describe("currency: POST outcomes", () => {
  it("200 with form errors (bootstrap4 markup) -> failed, stops", async () => {
    mock.hooks.forceErrors = { ucid: "ارز با این ucid وجود دارد.", __all__: "خطای کلی" };
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /failed +form rejected \(nothing created\)/);
    assert.match(r.stdout, /ucid: ارز با این ucid وجود دارد\./);
    assert.match(r.stdout, /خطای کلی/);
    assert.equal(mock.posts().length, 1);
    assert.match(r.stdout, /ZZEXB +currency +would-create [^\n]*\n +\[not sent: stopped after an earlier failure\]/);
  });
  it("200 with Django ul.errorlist markup on a link POST", async () => {
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.hooks.errorMarkup = "errorlist";
    mock.hooks.forceErrors = { decimals: "این فیلد لازم است." };
    const r = await cur(manifest(doc([CUR({ network_links: [LINK()] })])), true);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /decimals: این فیلد لازم است\./);
  });
  it("5xx after insert -> failed-unknown, not retried, re-run detects the row", async () => {
    mock.hooks.failPost = "500-after-insert";
    const m = manifest(STD());
    const r = await cur(m, true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /failed-unknown +HTTP 500; outcome UNKNOWN/);
    assert.match(r.stdout, /failed-unknown=1/);
    assert.equal(mock.posts().length, 1);
    const again = await cur(m, true);
    assert.match(row(again.stdout, "ZZEXA"), /skipped +exists: pk=1/);
    assert.equal(again.code, 0, again.stdout);
  });
  it("dropped connection -> failed-unknown", async () => {
    mock.hooks.failPost = "drop";
    const r = await cur(manifest(STD()), true);
    assert.match(row(r.stdout, "ZZEXA"), /failed-unknown +no response/);
    assert.equal(mock.posts().length, 1);
  });
  it("redirect to login after POST = session failure", async () => {
    mock.hooks.redirectTo = "/accounts/login/?next=/x/";
    const r = await cur(manifest(STD()), true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /failed .*POST redirected to \/accounts\/login/);
  });
  it("redirect elsewhere is not success", async () => {
    mock.hooks.redirectTo = "/network-currency/currencies/77/";
    const r = await cur(manifest(STD()), true);
    assert.match(row(r.stdout, "ZZEXA"), /failed +POST redirected to \/network-currency\/currencies\/77\/, expected \/network-currency\/currencies\//);
  });
  it("403 (e.g. CSRF) gives a hint", async () => {
    mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    const r0 = await cur(manifest(doc([CUR({ network_links: [LINK()] })])));
    assert.equal(r0.code, 0);
    mock.hooks.deny = ["/network-currency/currencies/1/networkcurrencies/"];
    const r = await cur(manifest(doc([CUR({ network_links: [LINK()] })])), true);
    assert.match(row(r.stdout, "ZZEXA net=BSC"), /failed +HTTP 403 .*add_networkcurrency permission/);
  });
  it("candidate success that cannot be verified is a failure", async () => {
    // currency POST redirects to the list, but the mock "loses" the row
    const r0 = manifest(STD());
    mock.hooks.failPost = undefined;
    const origAdd = mock.addCurrency;
    let calls = 0;
    mock.addCurrency = (c) => {
      const x = origAdd(c);
      if (calls++ === 0) mock.currencies.pop();
      return x;
    };
    const r = await cur(r0, true);
    assert.equal(r.code, 1);
    assert.match(row(r.stdout, "ZZEXA"), /failed +POST redirected to the list but no currency with symbol "ZZEXA" is listed/);
  });
});

describe("currency: parsers on the real markup", () => {
  it("list: '—' currency id, Persian headers, row pk from the مشاهده link", async () => {
    mock.addCurrency({ symbol: "cashcat", name: "Cash Cat", ucid: 1, currency_id: 515, status: "Inactive" });
    mock.addCurrency({ symbol: "zzd", name: "D", ucid: 2 });
    const html = await (await fetch(`${mock.base}${NC.list}`, { headers: { cookie: NC_COOKIE } })).text();
    assert.deepEqual(parseCurrencyList(html).rows, [
      { pk: 2, symbol: "zzd", currencyId: "", status: "Draft" },
      { pk: 1, symbol: "cashcat", currencyId: "515", status: "Inactive" },
    ]);
    const empty = await (await fetch(`${mock.base}${NC.list}?search=nothing`, { headers: { cookie: NC_COOKIE } })).text();
    assert.deepEqual(parseCurrencyList(empty), { rows: [], next: null });
  });
  it("networks list", async () => {
    const html = await (await fetch(`${mock.base}${NC.networks}`, { headers: { cookie: NC_COOKIE } })).text();
    assert.deepEqual(parseNetworkList(html).rows.map((x) => [x.pk, x.symbol, x.name]), [[13, "TRX", "Tron"], [12, "BSC", "BNB Smart Chain"], [11, "ETH", "Ethereum"]]);
  });
  it("detail: strong/span fields, None currency id, links; picks the link form among launch/delete/tradeinfo forms", async () => {
    const c = mock.addCurrency({ symbol: "ZZEXA", ucid: 9999001 });
    mock.addLink({ currency: c.pk, network: 12 });
    const html = await (await fetch(`${mock.base}${NC.detail(c.pk)}`, { headers: { cookie: NC_COOKIE } })).text();
    const d = parseCurrencyDetail(html);
    assert.equal(d.symbol, "ZZEXA");
    assert.equal(d.ucid, "9999001");
    assert.equal(d.currencyId, "");
    assert.deepEqual(d.links, [{ network: "BSC - (BNB Smart Chain)", status: "Draft", updatePk: 1 }]);
    assert.equal((html.match(/<form method="post"/g) ?? []).length, 4);
    const f = parseForm(html, ["currency", "network", "decimals"], "link form", NC.linkCreate(c.pk));
    assert.equal(f.values.get("currency"), String(c.pk));
    assert.throws(() => parseForm(html, ["csrfmiddlewaretoken"], "any form"), /form/);
  });
  it("form errors: bootstrap4 invalid-feedback and alert-danger", () => {
    const html = `<form method="post"><div class="alert alert-danger">کلی</div><div class="form-group"><input name="ucid" class="is-invalid form-control"><div class="invalid-feedback">بد</div></div></form>`;
    assert.deepEqual(parseFormErrors(html).sort(), ["(form): کلی", "ucid: بد"].sort());
  });
  it("example manifest validates", () => {
    const raw = parse(readFileSync(new URL("../examples/currencies.example.yaml", import.meta.url), "utf8"));
    assert.deepEqual(parseManifest(raw).errors, []);
  });
});
